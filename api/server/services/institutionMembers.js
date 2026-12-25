const crypto = require('crypto');
const mongoose = require('mongoose');
const { checkEmailConfig, math } = require('@librechat/api');
const { SystemRoles } = require('librechat-data-provider');
const {
  getRandomValues,
  getTransactionSupport,
  hashToken,
  logger,
  runAsSystem,
  tenantStorage,
  InstitutionInviteStatuses,
  InstitutionInviteSources,
  InstitutionInviteAccountScopes,
  InstitutionMembershipStatuses,
  InstitutionImportJobStatuses,
  INSTITUTION_ADMIN_ROLE,
} = require('@librechat/data-schemas');
const db = require('~/models');
const models = require('~/db/models');
const { sendEmail } = require('~/server/utils');
const { isPlatformAdminEmail } = require('./platformAdmin');
const { resolveMemberRole, toStoredUserRole, isPlatformRole } = require('./accountRoles');
const { appointInstitutionAdmin, revokeInstitutionAdmin } = require('./tenancy');
const { syncTenantMemberSafely } = require('./tenantAgentAccess');

const DEFAULT_INVITE_EXPIRY = 1000 * 60 * 60 * 24 * 7;

/**
 * Read per call rather than captured at module load: a constant would freeze the
 * value before a test or a reconfigured process could change it, which is also
 * why `SESSION_EXPIRY` and `REFRESH_TOKEN_EXPIRY` are read this way.
 */
function getInviteExpiryMs() {
  return math(process.env.INVITE_EXPIRY, DEFAULT_INVITE_EXPIRY);
}
const MAX_IMPORT_ROWS = 1000;
const ALLOWED_MEMBER_ROLES = new Set([SystemRoles.USER, INSTITUTION_ADMIN_ROLE]);
let transactionSupportCache = null;
let standaloneWarningLogged = false;

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
  }
}

function normalizeEmail(email) {
  return String(email || '')
    .trim()
    .toLowerCase();
}

/** The usage package an invite gives its member: an active member package, or none (the default applies). */
async function resolveInvitePackage(usagePackageKey) {
  const key = String(usagePackageKey || '')
    .trim()
    .toLowerCase();
  if (!key) {
    return null;
  }
  const pkg = await runAsSystem(() => models.UsagePackage.findOne({ key }).lean().exec());
  if (!pkg || !pkg.active || !pkg.scopes?.includes('member')) {
    throw new HttpError(400, 'Choose an active member usage package');
  }
  return pkg.key;
}

const usernameAllowedCharactersRegex =
  /^[a-zA-Z0-9_.@#$%&*()\p{Script=Latin}\p{Script=Common}\p{Script=Cyrillic}\p{Script=Devanagari}\p{Script=Han}\p{Script=Arabic}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u;
const usernameInjectionRegex = /('|--|\$ne|\$gt|\$lt|\$or|\{|\}|\*|;|<|>|\/|=)/i;

function normalizeUsername(username) {
  const value = String(username || '').trim();
  if (!value) return null;
  if (
    value.length < 2 ||
    value.length > 80 ||
    !usernameAllowedCharactersRegex.test(value) ||
    usernameInjectionRegex.test(value)
  ) {
    throw new HttpError(400, 'Invalid username');
  }
  return value.toLowerCase();
}

function normalizeRole(role) {
  const normalizedRole = String(role ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
  return normalizedRole === INSTITUTION_ADMIN_ROLE || normalizedRole === 'INSTITUTION_ADMIN'
    ? INSTITUTION_ADMIN_ROLE
    : toStoredUserRole(normalizedRole || SystemRoles.USER);
}

function toObjectId(value) {
  if (!value) {
    return null;
  }
  return typeof value === 'string' ? new mongoose.Types.ObjectId(value) : value;
}

function activeMembershipFilter() {
  return {
    $or: [
      { membershipStatus: InstitutionMembershipStatuses.ACTIVE },
      { membershipStatus: { $exists: false } },
      { membershipStatus: null },
    ],
  };
}

function visibleMembershipFilter() {
  return {
    $or: [
      { membershipStatus: InstitutionMembershipStatuses.ACTIVE },
      { membershipStatus: InstitutionMembershipStatuses.SUSPENDED },
      { membershipStatus: { $exists: false } },
      { membershipStatus: null },
    ],
  };
}

function formatDate(value) {
  return value ? new Date(value).toISOString() : undefined;
}

function actorFromUser(user) {
  return {
    type: 'user',
    id: user?.id ?? user?._id?.toString(),
    name: user?.name || user?.email || 'Unknown user',
  };
}

async function recordMemberAudit({
  tenantId,
  action,
  actor,
  target,
  metadata,
  context,
  outcome,
  severity,
}) {
  try {
    await db.recordAuditEntry({
      tenantId,
      action,
      actor,
      target,
      metadata,
      context,
      ...(outcome ? { outcome } : null),
      ...(severity ? { severity } : null),
    });
  } catch (error) {
    logger.error('[institutionMembers] failed to record audit entry', { action, tenantId, error });
  }
}

async function getInstitutionOrThrow(tenantId) {
  const institution = await runAsSystem(() =>
    models.Institution.findOne({ tenantId }).lean().exec(),
  );
  if (!institution) {
    throw new HttpError(404, 'Institution not found');
  }
  return institution;
}

async function ensureSeatStats(tenantId) {
  const institution = await getInstitutionOrThrow(tenantId);
  if (typeof institution?.stats?.activeMembers === 'number') {
    return institution;
  }

  const activeMembers = await tenantStorage.run({ tenantId }, async () =>
    models.User.countDocuments({ tenantId, ...activeMembershipFilter() }),
  );

  return await runAsSystem(() =>
    models.Institution.findOneAndUpdate(
      { tenantId },
      { $set: { 'stats.activeMembers': activeMembers } },
      { returnDocument: 'after' },
    )
      .lean()
      .exec(),
  );
}

async function getSeatSummary(tenantId) {
  const institution = await ensureSeatStats(tenantId);
  const pendingInvites = await runAsSystem(() =>
    models.InstitutionInvite.countDocuments({
      tenantId,
      status: InstitutionInviteStatuses.PENDING,
    }),
  );

  return {
    activeMembers: institution?.stats?.activeMembers ?? 0,
    maxActiveMembers: institution?.limits?.maxActiveMembers ?? null,
    pendingInvites,
  };
}

/**
 * Refuses to hand out more invitations than there are seats to accept them.
 *
 * A pending invitation is a claim on a seat: the invitee will occupy one the
 * moment they register. Counting only active members would let an admin issue
 * invitations that are guaranteed to fail at the very last step, after the
 * invitee has already filled in the registration form.
 */
async function assertSeatsAvailable(tenantId, additionalSeats = 1) {
  const { activeMembers, maxActiveMembers, pendingInvites } = await getSeatSummary(tenantId);
  if (maxActiveMembers == null) {
    return { activeMembers, maxActiveMembers, pendingInvites, remaining: Infinity };
  }

  const claimed = activeMembers + pendingInvites;
  const remaining = Math.max(maxActiveMembers - claimed, 0);
  if (additionalSeats > remaining) {
    throw new HttpError(
      409,
      remaining === 0
        ? `Seat limit reached (${claimed} of ${maxActiveMembers} seats used, including pending invitations). Raise the seat limit or remove a member before inviting anyone else.`
        : `Only ${remaining} seat${remaining === 1 ? '' : 's'} remain (${claimed} of ${maxActiveMembers} used, including pending invitations), but ${additionalSeats} were requested.`,
    );
  }

  return { activeMembers, maxActiveMembers, pendingInvites, remaining };
}

async function assertSeatLimitChangeAllowed(tenantId, nextMaxActiveMembers) {
  if (nextMaxActiveMembers == null) {
    return;
  }

  const institution = await ensureSeatStats(tenantId);
  const activeMembers = institution?.stats?.activeMembers ?? 0;
  if (nextMaxActiveMembers < activeMembers) {
    throw new HttpError(
      409,
      `Seat limit cannot be lowered below the current active-member count (${activeMembers})`,
    );
  }
}

async function withInstitutionUserTransaction(tenantId, userId, mutator, standaloneMutator) {
  const supportsTransactions = await getTransactionSupport(mongoose, transactionSupportCache);
  transactionSupportCache = supportsTransactions;

  if (!supportsTransactions) {
    if (!standaloneWarningLogged) {
      logger.warn(
        '[institutionMembers] MongoDB transactions are unavailable; using atomic seat-counter operations with compensation',
      );
      standaloneWarningLogged = true;
    }
    return await tenantStorage.run({ tenantId }, standaloneMutator);
  }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await tenantStorage.run({ tenantId }, async () => {
        const institution = await models.Institution.findOne({ tenantId }).session(session);
        if (!institution) {
          throw new HttpError(404, 'Institution not found');
        }

        const user = await models.User.findOne({ _id: userId, tenantId }).session(session);
        if (!user) {
          throw new HttpError(404, 'Member not found');
        }

        return await mutator({ institution, user, session });
      });
    });
    return result;
  } finally {
    await session.endSession();
  }
}

async function reserveActiveSeat(tenantId) {
  await ensureSeatStats(tenantId);
  const institution = await runAsSystem(() =>
    models.Institution.findOneAndUpdate(
      {
        tenantId,
        $or: [
          { 'limits.maxActiveMembers': { $exists: false } },
          { 'limits.maxActiveMembers': null },
          {
            $expr: {
              $lt: [{ $ifNull: ['$stats.activeMembers', 0] }, '$limits.maxActiveMembers'],
            },
          },
        ],
      },
      { $inc: { 'stats.activeMembers': 1 } },
      { returnDocument: 'after' },
    )
      .lean()
      .exec(),
  );

  if (institution) {
    return institution;
  }
  await getInstitutionOrThrow(tenantId);
  throw new HttpError(409, 'Seat limit reached');
}

async function releaseActiveSeat(tenantId) {
  const institution = await runAsSystem(() =>
    models.Institution.findOneAndUpdate(
      {
        tenantId,
        'stats.activeMembers': { $gt: 0 },
      },
      { $inc: { 'stats.activeMembers': -1 } },
      { returnDocument: 'after' },
    )
      .lean()
      .exec(),
  );

  if (!institution) {
    throw new Error(`Unable to release an active seat for institution "${tenantId}"`);
  }
  return institution;
}

async function activateMemberWithoutTransaction(tenantId, userId) {
  const user = await models.User.findOne({ _id: userId, tenantId }).lean().exec();
  if (!user) {
    throw new HttpError(404, 'Member not found');
  }
  if (isActiveStatus(user.membershipStatus)) {
    return user;
  }

  await reserveActiveSeat(tenantId);
  try {
    const activated = await models.User.findOneAndUpdate(
      {
        _id: userId,
        tenantId,
        membershipStatus: user.membershipStatus,
      },
      {
        $set: {
          membershipStatus: InstitutionMembershipStatuses.ACTIVE,
          suspendedAt: null,
          suspendedBy: null,
          removedAt: null,
          removedBy: null,
        },
      },
      { returnDocument: 'after' },
    )
      .lean()
      .exec();

    if (activated) {
      return activated;
    }

    await releaseActiveSeat(tenantId);
    const current = await models.User.findOne({ _id: userId, tenantId }).lean().exec();
    if (current && isActiveStatus(current.membershipStatus)) {
      return current;
    }
    throw new HttpError(409, 'Member state changed; please try again');
  } catch (error) {
    if (
      !(error instanceof HttpError && error.message === 'Member state changed; please try again')
    ) {
      try {
        await releaseActiveSeat(tenantId);
      } catch (compensationError) {
        logger.error(
          '[institutionMembers] failed to release a reserved seat after activation error',
          {
            tenantId,
            userId,
            compensationError,
          },
        );
      }
    }
    throw error;
  }
}

async function suspendMemberWithoutTransaction(tenantId, userId, actorId) {
  const suspendedAt = new Date();
  const user = await models.User.findOneAndUpdate(
    {
      _id: userId,
      tenantId,
      ...activeMembershipFilter(),
    },
    {
      $set: {
        membershipStatus: InstitutionMembershipStatuses.SUSPENDED,
        suspendedAt,
        suspendedBy: toObjectId(actorId),
      },
    },
    { returnDocument: 'before' },
  )
    .lean()
    .exec();

  if (!user) {
    const current = await models.User.findOne({ _id: userId, tenantId }).lean().exec();
    if (!current) {
      throw new HttpError(404, 'Member not found');
    }
    if (current.membershipStatus === InstitutionMembershipStatuses.REMOVED) {
      throw new HttpError(409, 'Removed members cannot be suspended');
    }
    return current;
  }

  try {
    await releaseActiveSeat(tenantId);
  } catch (error) {
    await models.User.updateOne(
      {
        _id: userId,
        tenantId,
        membershipStatus: InstitutionMembershipStatuses.SUSPENDED,
        suspendedAt,
      },
      {
        $set: { membershipStatus: InstitutionMembershipStatuses.ACTIVE },
        $unset: { suspendedAt: 1, suspendedBy: 1 },
      },
    ).exec();
    throw error;
  }

  return await models.User.findOne({ _id: userId, tenantId }).lean().exec();
}

async function deleteUserAccountData(user) {
  const userId = user._id.toString();
  const deleteTasks = [
    models.Action.deleteMany({ user: user._id }).exec(),
    models.Agent.deleteMany({ author: user._id }).exec(),
    models.AgentApiKey.deleteMany({ user: user._id }).exec(),
    models.Balance.deleteMany({ user: user._id }).exec(),
    models.ConversationTag.deleteMany({ user: user._id }).exec(),
    models.Conversation.deleteMany({ user: user._id }).exec(),
    models.Message.deleteMany({ user: user._id }).exec(),
    models.File.deleteMany({ user: user._id }).exec(),
    models.Key.deleteMany({ userId }).exec(),
    models.MemoryEntry.deleteMany({ userId }).exec(),
    models.PluginAuth.deleteMany({ userId }).exec(),
    models.Prompt.deleteMany({ author: user._id }).exec(),
    models.PromptGroup.deleteMany({ author: user._id }).exec(),
    models.Preset.deleteMany({ user: user._id }).exec(),
    models.Session.deleteMany({ user: user._id }).exec(),
    models.SharedLink.deleteMany({ user: user._id }).exec(),
    models.ToolCall.deleteMany({ user: user._id }).exec(),
    models.Token.deleteMany({ userId }).exec(),
    models.Transaction.deleteMany({ user: user._id }).exec(),
    models.AclEntry.deleteMany({ principalId: user._id }).exec(),
    models.InstitutionInvite.deleteMany({
      $or: [{ email: user.email }, { acceptedUserId: user._id }],
    }).exec(),
    runAsSystem(() => db.deleteUserById(userId)),
  ];

  await Promise.all(deleteTasks);
  await models.Group.updateMany({ memberIds: user._id }, { $pull: { memberIds: user._id } }).exec();
}

async function removeMemberWithoutTransaction(tenantId, userId, _actorId) {
  const user = await models.User.findOne({ _id: userId, tenantId }).lean().exec();
  if (!user) {
    throw new HttpError(404, 'Member not found');
  }
  if (isPlatformRole(user.role)) {
    throw new HttpError(403, 'Platform admins cannot be removed from tenant flows');
  }
  const wasActive = isActiveStatus(user.membershipStatus);
  await deleteUserAccountData(user);
  if (wasActive) {
    await releaseActiveSeat(tenantId);
  }
  return { ...user, membershipStatus: InstitutionMembershipStatuses.REMOVED };
}

async function findStandaloneUser(userId) {
  const user = await runAsSystem(() => models.User.findById(userId).lean().exec());
  if (!user) {
    return null;
  }
  if (!user.tenantId || user.tenantId === '') {
    return user;
  }
  const institution = await runAsSystem(() =>
    models.Institution.findOne({ tenantId: user.tenantId }).select('_id').lean().exec(),
  );
  return institution ? null : user;
}

async function suspendStandaloneMember({ userId, actor, context }) {
  const user = await findStandaloneUser(userId);
  if (!user) {
    throw new HttpError(404, 'Standalone user not found');
  }
  if (isPlatformRole(user.role)) {
    throw new HttpError(403, 'Platform admins cannot be suspended');
  }
  if (user.membershipStatus === InstitutionMembershipStatuses.REMOVED) {
    throw new HttpError(409, 'Removed users cannot be suspended');
  }
  if (user.membershipStatus !== InstitutionMembershipStatuses.SUSPENDED) {
    await runAsSystem(() =>
      db.updateUser(userId, {
        membershipStatus: InstitutionMembershipStatuses.SUSPENDED,
        suspendedAt: new Date(),
        suspendedBy: toObjectId(actor?.id ?? actor?._id),
      }),
    );
  }
  const result = await runAsSystem(() => models.User.findById(userId).lean().exec());
  await recordMemberAudit({
    tenantId: undefined,
    action: 'member.suspended',
    actor: actorFromUser(actor),
    target: { type: 'user', id: userId, name: user.email },
    context,
  });
  return result;
}

async function reactivateStandaloneMember({ userId, actor, context }) {
  const user = await findStandaloneUser(userId);
  if (!user) {
    throw new HttpError(404, 'Standalone user not found');
  }
  if (isPlatformRole(user.role)) {
    throw new HttpError(403, 'Platform admins cannot be reactivated');
  }
  if (user.membershipStatus === InstitutionMembershipStatuses.REMOVED) {
    throw new HttpError(409, 'Removed users cannot be reactivated');
  }
  if (user.membershipStatus === InstitutionMembershipStatuses.SUSPENDED) {
    await runAsSystem(() =>
      db.updateUser(userId, {
        membershipStatus: InstitutionMembershipStatuses.ACTIVE,
        suspendedAt: null,
        suspendedBy: null,
      }),
    );
  }
  const result = await runAsSystem(() => models.User.findById(userId).lean().exec());
  await recordMemberAudit({
    tenantId: undefined,
    action: 'member.reactivated',
    actor: actorFromUser(actor),
    target: { type: 'user', id: userId, name: user.email },
    context,
  });
  return result;
}

async function removeStandaloneMember({ userId, actor, context }) {
  const user = await findStandaloneUser(userId);
  if (!user) {
    throw new HttpError(404, 'Standalone user not found');
  }
  if (isPlatformRole(user.role)) {
    throw new HttpError(403, 'Platform admins cannot be removed');
  }
  await deleteUserAccountData(user);
  await recordMemberAudit({
    tenantId: undefined,
    action: 'member.removed',
    actor: actorFromUser(actor),
    target: { type: 'user', id: userId, name: user.email },
    context,
  });
  return { ...user, membershipStatus: InstitutionMembershipStatuses.REMOVED };
}

function isActiveStatus(status) {
  return status == null || status === InstitutionMembershipStatuses.ACTIVE;
}

function mapRequestedRole(role, { tenantId, accountScope } = {}) {
  return resolveMemberRole({ role, tenantId, accountScope });
}

function mapUserMember(user) {
  const accountScope = user.accountScope || (user.tenantId ? 'institution' : 'standalone');
  return {
    id: user._id.toString(),
    kind: 'user',
    tenantId: user.tenantId,
    name: user.name ?? '',
    username: user.username ?? null,
    email: user.email ?? '',
    emailVerified: user.emailVerified === true,
    accountScope,
    role: mapRequestedRole(user.role, { tenantId: user.tenantId, accountScope }),
    status: user.membershipStatus ?? InstitutionMembershipStatuses.ACTIVE,
    provider: user.provider ?? 'local',
    createdAt: formatDate(user.createdAt),
    updatedAt: formatDate(user.updatedAt),
    suspendedAt: formatDate(user.suspendedAt) ?? null,
    removedAt: formatDate(user.removedAt) ?? null,
  };
}

function mapInviteMember(invite) {
  const accountScope = invite.accountScope || (invite.tenantId ? 'institution' : 'standalone');
  return {
    id: invite._id.toString(),
    kind: 'invite',
    tenantId: invite.tenantId,
    name: invite.name ?? '',
    username: invite.requestedUsername ?? null,
    email: invite.email ?? '',
    accountScope,
    role: mapRequestedRole(invite.requestedRole, {
      tenantId: invite.tenantId,
      accountScope,
    }),
    status: isInviteLapsed(invite) ? InstitutionInviteStatuses.EXPIRED : 'invited',
    inviteStatus: invite.status,
    inviteSource: invite.source,
    createdAt: formatDate(invite.createdAt),
    updatedAt: formatDate(invite.updatedAt),
    lastSentAt: formatDate(invite.lastSentAt),
    expiresAt: formatDate(invite.expiresAt),
    acceptedAt: formatDate(invite.acceptedAt) ?? null,
  };
}

function sortMembersDesc(a, b) {
  return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function platformUserStatusFilter(status) {
  if (status === InstitutionMembershipStatuses.ACTIVE) {
    return activeMembershipFilter();
  }
  if (status && status !== 'invited' && status !== InstitutionInviteStatuses.EXPIRED) {
    return { membershipStatus: status };
  }
  return {};
}

/**
 * Whether an invitation can no longer be accepted. Decided by `expiresAt`, not the
 * stored status alone: `EXPIRED` is only written when an invitee opens a dead link,
 * so one that simply timed out unnoticed still reads as PENDING.
 */
function isInviteLapsed(invite, now = new Date()) {
  if (invite.status === InstitutionInviteStatuses.EXPIRED) {
    return true;
  }
  return (
    invite.status === InstitutionInviteStatuses.PENDING &&
    invite.expiresAt != null &&
    new Date(invite.expiresAt).getTime() < now.getTime()
  );
}

/** The invitation clause for a roster status filter, or `null` when no invitation can match. */
function platformInviteStatusFilter(status, now = new Date()) {
  if (status === InstitutionInviteStatuses.EXPIRED) {
    return buildInviteAudienceFilter(InviteAudiences.EXPIRED, now);
  }
  if (status === 'invited') {
    return buildInviteAudienceFilter(InviteAudiences.PENDING, now);
  }
  if (!status) {
    return buildInviteAudienceFilter(InviteAudiences.ALL, now);
  }
  return null;
}

async function ensureNoCrossTenantConflict(email, tenantId) {
  const existing = await runAsSystem(() =>
    models.User.findOne({ email }).select('_id tenantId membershipStatus').lean().exec(),
  );
  if (existing && existing.tenantId && existing.tenantId !== tenantId) {
    throw new HttpError(409, 'This email already belongs to a different institution');
  }
  return existing;
}

const INSTITUTION_NAME_TTL_MS = 60 * 1000;
const institutionNameCache = new Map();

/** Bulk resends mail one invitation per member, so the institution is read once
 *  per burst rather than once per message. */
async function getInstitutionName(tenantId) {
  if (!tenantId) {
    return '';
  }

  const cached = institutionNameCache.get(tenantId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.name;
  }

  const institution = await runAsSystem(() =>
    models.Institution.findOne({ tenantId }).select('name').lean().exec(),
  );
  const name = String(institution?.name || '').trim();
  institutionNameCache.set(tenantId, { name, expiresAt: Date.now() + INSTITUTION_NAME_TTL_MS });
  return name;
}

const DEFAULT_ORG_WEBSITE_URL = 'https://bdren.net.bd';

/** Set ORG_WEBSITE_URL to an empty value to drop the links entirely. */
function resolveOrgWebsite() {
  const configured = process.env.ORG_WEBSITE_URL;
  const raw = (configured === undefined ? DEFAULT_ORG_WEBSITE_URL : configured).trim();
  if (!raw) {
    return { orgUrl: '', orgLabel: '' };
  }

  try {
    const url = new URL(raw);
    return { orgUrl: url.href.replace(/\/$/, ''), orgLabel: url.host.replace(/^www\./, '') };
  } catch {
    logger.warn('[institutionMembers] ORG_WEBSITE_URL is not a valid URL; omitting from email', {
      configured: raw,
    });
    return { orgUrl: '', orgLabel: '' };
  }
}

function formatInviteExpiry(expiresAt) {
  if (!expiresAt) {
    return '';
  }

  const date = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  /** Invitations are read from anywhere, so a bare date is ambiguous by a day
   *  either way and the host's own zone is the wrong answer for everyone not
   *  sitting next to it. The deadline states a time and names the zone it is
   *  stated in. UTC is the default because it disadvantages no reader;
   *  INVITE_EMAIL_TIMEZONE pins a local zone when a deployment prefers one, and
   *  the label follows whatever is chosen. */
  const options = {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  };
  const locale = process.env.INVITE_EMAIL_LOCALE || undefined;

  try {
    return new Intl.DateTimeFormat(locale, {
      ...options,
      timeZone: process.env.INVITE_EMAIL_TIMEZONE || 'UTC',
    }).format(date);
  } catch {
    logger.warn('[institutionMembers] invalid INVITE_EMAIL_LOCALE or TIMEZONE; using en-GB UTC', {
      locale,
      timeZone: process.env.INVITE_EMAIL_TIMEZONE,
    });
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(date);
  }
}

const DEFAULT_SUPPORT_EMAIL = 'info@bdren.net.bd';

async function sendInstitutionInviteEmail({ email, token, appName, name, tenantId, expiresAt }) {
  /** DOMAIN_CLIENT is where a browser reaches the app, which in local dev is the
   *  Vite server, not the API. */
  const appUrl = (process.env.DOMAIN_CLIENT || '').replace(/\/+$/, '');
  const inviteLink = `${appUrl}/register?token=${encodeURIComponent(token)}`;

  if (!checkEmailConfig()) {
    return { inviteLink };
  }

  const institutionName = await getInstitutionName(tenantId);

  try {
    await sendEmail({
      email,
      subject: institutionName
        ? `${institutionName} has invited you to ${appName}`
        : `You're invited to join ${appName}`,
      payload: {
        appName,
        appUrl,
        inviteLink,
        email,
        institutionName,
        expiresOn: formatInviteExpiry(expiresAt),
        supportEmail: process.env.SUPPORT_EMAIL || DEFAULT_SUPPORT_EMAIL,
        ...resolveOrgWebsite(),
        year: new Date().getFullYear(),
        name: String(name || '').trim(),
      },
      template: 'inviteUser.handlebars',
    });
  } catch (error) {
    logger.error('[institutionMembers] failed to send invitation email; returning invite link', {
      email,
      error,
    });
    return { inviteLink };
  }

  return { inviteLink: null };
}

async function createInstitutionInvite({
  tenantId,
  email,
  name,
  requestedRole,
  usagePackageKey,
  invitedBy,
  source = InstitutionInviteSources.MANUAL,
  context,
}) {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) {
    throw new HttpError(400, 'Email is required');
  }

  const role = normalizeRole(requestedRole);
  if (!ALLOWED_MEMBER_ROLES.has(role)) {
    throw new HttpError(400, 'Invalid institution role');
  }

  const packageKey = await resolveInvitePackage(usagePackageKey);

  if (await isPlatformAdminEmail(normalizedEmail)) {
    throw new HttpError(409, 'This email address cannot be invited');
  }

  await assertSeatsAvailable(tenantId, 1);

  const existingUser = await ensureNoCrossTenantConflict(normalizedEmail, tenantId);
  if (
    existingUser &&
    existingUser.tenantId === tenantId &&
    isActiveStatus(existingUser.membershipStatus)
  ) {
    throw new HttpError(409, 'An active member with this email already exists');
  }

  const existingInvite = await runAsSystem(() =>
    models.InstitutionInvite.findOne({
      tenantId,
      email: normalizedEmail,
      status: InstitutionInviteStatuses.PENDING,
    })
      .lean()
      .exec(),
  );
  if (existingInvite) {
    throw new HttpError(409, 'A pending invitation already exists for this email');
  }

  const rawToken = await getRandomValues(32);
  const tokenHash = await hashToken(rawToken);
  const appName = process.env.APP_TITLE || 'LibreChat';
  const invite = await runAsSystem(() =>
    models.InstitutionInvite.create({
      tenantId,
      email: normalizedEmail,
      name: String(name || '').trim(),
      requestedRole: role,
      usagePackageKey: packageKey,
      status: InstitutionInviteStatuses.PENDING,
      tokenHash,
      invitedBy: toObjectId(invitedBy?.id ?? invitedBy?._id ?? invitedBy),
      lastSentAt: new Date(),
      expiresAt: new Date(Date.now() + getInviteExpiryMs()),
      source,
    }),
  );

  const emailResult = await sendInstitutionInviteEmail({
    email: normalizedEmail,
    token: rawToken,
    appName,
    name: invite.name,
    tenantId,
    expiresAt: invite.expiresAt,
  });

  await recordMemberAudit({
    tenantId,
    action: 'member.invited',
    actor: actorFromUser(invitedBy),
    target: { type: 'institution_invite', id: invite._id, name: normalizedEmail },
    metadata: { role, source },
    context,
  });

  return { invite, ...emailResult };
}

/** Invites a person outside any institution. Without a package, they get the individuals' trial package. */
async function createStandaloneInvite({ email, username, usagePackageKey, invitedBy, context }) {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) throw new HttpError(400, 'Email is required');
  const requestedUsername = normalizeUsername(username);
  if (await isPlatformAdminEmail(normalizedEmail))
    throw new HttpError(409, 'This email address cannot be invited');
  const existingUser = await runAsSystem(() =>
    models.User.findOne({ email: normalizedEmail }).select('_id tenantId').lean().exec(),
  );
  if (existingUser) throw new HttpError(409, 'This email is already attached to an account');
  const existingInvite = await runAsSystem(() =>
    models.InstitutionInvite.findOne({
      accountScope: InstitutionInviteAccountScopes.STANDALONE,
      email: normalizedEmail,
      status: InstitutionInviteStatuses.PENDING,
    })
      .lean()
      .exec(),
  );
  if (existingInvite)
    throw new HttpError(409, 'A pending invitation already exists for this email');
  const packageKey = await resolveInvitePackage(usagePackageKey);
  const rawToken = await getRandomValues(32);
  const tokenHash = await hashToken(rawToken);
  const name = requestedUsername || normalizedEmail.split('@')[0];
  const invite = await runAsSystem(() =>
    models.InstitutionInvite.create({
      accountScope: InstitutionInviteAccountScopes.STANDALONE,
      tenantId: null,
      email: normalizedEmail,
      name,
      requestedUsername,
      requestedRole: SystemRoles.USER,
      usagePackageKey: packageKey,
      status: InstitutionInviteStatuses.PENDING,
      tokenHash,
      invitedBy: toObjectId(invitedBy?.id ?? invitedBy?._id ?? invitedBy),
      lastSentAt: new Date(),
      expiresAt: new Date(Date.now() + getInviteExpiryMs()),
      source: InstitutionInviteSources.MANUAL,
    }),
  );
  const emailResult = await sendInstitutionInviteEmail({
    email: normalizedEmail,
    token: rawToken,
    appName: process.env.APP_TITLE || 'LibreChat',
    name: invite.name,
    expiresAt: invite.expiresAt,
  });
  await recordMemberAudit({
    tenantId: undefined,
    action: 'member.invited',
    actor: actorFromUser(invitedBy),
    target: { type: 'standalone_invite', id: invite._id, name: normalizedEmail },
    metadata: {
      accountScope: InstitutionInviteAccountScopes.STANDALONE,
      usagePackageKey: packageKey,
    },
    context,
  });
  return { invite, ...emailResult };
}

const RESENDABLE_STATUSES = [InstitutionInviteStatuses.PENDING, InstitutionInviteStatuses.EXPIRED];

/**
 * The audiences a bulk resend can target.
 *
 * `EXPIRED` and `PENDING` here partition the resendable set — an invitation is
 * lapsed or it is not — so no invitation can be reached by both, and none can
 * fall between them. A single "all" resend therefore never needs to
 * de-duplicate, and can never mail the same person twice.
 *
 * Lapsed-ness is computed from `expiresAt` rather than the stored status,
 * because `EXPIRED` is only ever written when an invitee clicks a dead link;
 * an invitation that simply timed out unnoticed still reads as PENDING.
 *
 * The partition holds at any instant, but the audiences are not stable across
 * operations: resending an expired invitation gives it a fresh window, which
 * moves it into `pending`. Resending one audience and then the other would
 * otherwise mail those recipients twice — the cooldown is what prevents it.
 */
const InviteAudiences = {
  EXPIRED: 'expired',
  PENDING: 'pending',
  ALL: 'all',
};

function buildInviteAudienceFilter(audience, now = new Date()) {
  if (audience === InviteAudiences.EXPIRED) {
    return {
      $or: [
        { status: InstitutionInviteStatuses.EXPIRED },
        { status: InstitutionInviteStatuses.PENDING, expiresAt: { $lt: now } },
      ],
    };
  }
  if (audience === InviteAudiences.PENDING) {
    return { status: InstitutionInviteStatuses.PENDING, expiresAt: { $gte: now } };
  }
  return { status: { $in: RESENDABLE_STATUSES } };
}

/** Scopes a resend to one institution, or to the standalone accounts. */
function buildInviteScopeFilter({ tenantId, accountScope }) {
  if (accountScope === 'standalone') {
    return { accountScope: InstitutionInviteAccountScopes.STANDALONE };
  }
  return tenantId ? { tenantId } : { tenantId: { $exists: true, $ne: null } };
}

/**
 * Issues a fresh token for one invitation and mails it.
 *
 * Shared by the single-invite paths and the bulk resend so all three rotate the
 * token, reset the window, and record the audit entry identically. Rotation
 * invalidates any link already sent for this invitation.
 */
async function reissueInvite(invite, { actor, context, tenantId, standalone }) {
  const rawToken = await getRandomValues(32);
  invite.tokenHash = await hashToken(rawToken);
  invite.status = InstitutionInviteStatuses.PENDING;
  invite.lastSentAt = new Date();
  invite.expiresAt = new Date(Date.now() + getInviteExpiryMs());
  await invite.save();

  const emailResult = await sendInstitutionInviteEmail({
    email: invite.email,
    token: rawToken,
    appName: process.env.APP_TITLE || 'LibreChat',
    name: invite.name,
    tenantId: standalone ? null : tenantId,
    expiresAt: invite.expiresAt,
  });

  await recordMemberAudit({
    tenantId,
    action: 'member.invite_resent',
    actor: actorFromUser(actor),
    target: {
      type: standalone ? 'standalone_invite' : 'institution_invite',
      id: invite._id,
      name: invite.email,
    },
    context,
  });

  return { invite, ...emailResult };
}

async function resendInstitutionInvite({ tenantId, inviteId, actor, context }) {
  const invite = await runAsSystem(() =>
    models.InstitutionInvite.findOne({
      _id: inviteId,
      tenantId,
      status: { $in: RESENDABLE_STATUSES },
    }).exec(),
  );
  if (!invite) {
    throw new HttpError(404, 'Pending or expired invitation not found');
  }
  return reissueInvite(invite, { actor, context, tenantId, standalone: false });
}

async function resendStandaloneInvite({ inviteId, actor, context }) {
  const invite = await runAsSystem(() =>
    models.InstitutionInvite.findOne({
      _id: inviteId,
      accountScope: InstitutionInviteAccountScopes.STANDALONE,
      status: { $in: RESENDABLE_STATUSES },
    }).exec(),
  );
  if (!invite) {
    throw new HttpError(404, 'Pending or expired invitation not found');
  }
  return reissueInvite(invite, { actor, context, tenantId: undefined, standalone: true });
}

const INVITE_RESEND_COOLDOWN_MS = 1000 * 60 * 5;
const MAX_INVITE_RESEND_BATCH = 250;
const INVITE_RESEND_CONCURRENCY = 5;

/**
 * How many invitations each audience would reach, in one round trip.
 *
 * The dialog labels all three options with live counts, so three sequential
 * counts would be three round trips for one screen.
 */
async function countResendableInvites({ tenantId, accountScope }) {
  const now = new Date();
  const scope = buildInviteScopeFilter({ tenantId, accountScope });
  const [result] = await runAsSystem(() =>
    models.InstitutionInvite.aggregate([
      { $match: { ...scope, status: { $in: RESENDABLE_STATUSES } } },
      {
        $group: {
          _id: null,
          all: { $sum: 1 },
          expired: {
            $sum: {
              $cond: [
                {
                  $or: [
                    { $eq: ['$status', InstitutionInviteStatuses.EXPIRED] },
                    { $lt: ['$expiresAt', now] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          all: 1,
          expired: 1,
          /** Derived rather than counted, so the two halves always sum to `all`. */
          pending: { $subtract: ['$all', '$expired'] },
        },
      },
    ]).exec(),
  );

  return result ?? { all: 0, expired: 0, pending: 0 };
}

/** Runs `task` over `items`, at most `limit` in flight. */
async function mapWithConcurrency(items, limit, task) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await task(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Reissues every invitation in one audience.
 *
 * Per-invitation failures are captured rather than thrown: one unreachable
 * address must not abandon the rest of the batch half-sent, with no record of
 * which half. The caller gets a row per invitation saying what happened.
 *
 * Capped rather than unbounded — unlike a roster export, this sends email to
 * real people, so the size of the blast stays a deliberate choice.
 */
async function resendPendingInvites({
  tenantId,
  accountScope,
  audience = InviteAudiences.ALL,
  actor,
  context,
}) {
  const now = new Date();
  const filter = {
    ...buildInviteScopeFilter({ tenantId, accountScope }),
    ...buildInviteAudienceFilter(audience, now),
  };

  const invites = await runAsSystem(() =>
    models.InstitutionInvite.find(filter)
      .sort({ lastSentAt: 1 })
      .limit(MAX_INVITE_RESEND_BATCH + 1)
      .exec(),
  );

  if (invites.length > MAX_INVITE_RESEND_BATCH) {
    throw new HttpError(
      400,
      `This would resend more than ${MAX_INVITE_RESEND_BATCH} invitations at once. Narrow the selection and try again.`,
    );
  }
  if (invites.length === 0) {
    return { summary: { total: 0, sent: 0, linkOnly: 0, skipped: 0, failed: 0 }, results: [] };
  }

  const cooldownBefore = new Date(now.getTime() - INVITE_RESEND_COOLDOWN_MS);
  const standalone = accountScope === 'standalone';

  const results = await mapWithConcurrency(invites, INVITE_RESEND_CONCURRENCY, async (invite) => {
    const row = { inviteId: invite._id.toString(), email: invite.email };

    if (invite.lastSentAt && invite.lastSentAt > cooldownBefore) {
      return { ...row, outcome: 'skipped_cooldown' };
    }

    try {
      const { inviteLink } = await reissueInvite(invite, {
        actor,
        context,
        tenantId: standalone ? undefined : invite.tenantId,
        standalone,
      });
      return inviteLink
        ? { ...row, outcome: 'link_only', inviteLink }
        : { ...row, outcome: 'sent' };
    } catch (error) {
      logger.error('[institutionMembers] failed to resend invitation', {
        email: invite.email,
        error,
      });
      return { ...row, outcome: 'failed', error: error.message };
    }
  });

  const summary = results.reduce(
    (totals, row) => {
      totals.total += 1;
      if (row.outcome === 'sent') {
        totals.sent += 1;
      } else if (row.outcome === 'link_only') {
        totals.linkOnly += 1;
      } else if (row.outcome === 'skipped_cooldown') {
        totals.skipped += 1;
      } else {
        totals.failed += 1;
      }
      return totals;
    },
    { total: 0, sent: 0, linkOnly: 0, skipped: 0, failed: 0 },
  );

  await recordMemberAudit({
    tenantId,
    action: 'member.invites_bulk_resent',
    actor: actorFromUser(actor),
    target: {
      type: 'institution',
      id: tenantId ?? accountScope ?? 'all',
      name: tenantId ?? accountScope ?? 'all institutions',
    },
    metadata: { audience, ...summary },
    context,
  });

  return { summary, results };
}

async function revokeStandaloneInvite({ inviteId, actor, context }) {
  const invite = await runAsSystem(() =>
    models.InstitutionInvite.findOneAndUpdate(
      {
        _id: inviteId,
        accountScope: InstitutionInviteAccountScopes.STANDALONE,
        status: InstitutionInviteStatuses.PENDING,
      },
      {
        $set: {
          status: InstitutionInviteStatuses.REVOKED,
          revokedAt: new Date(),
          revokedBy: toObjectId(actor?.id ?? actor?._id),
        },
      },
      { returnDocument: 'after' },
    )
      .lean()
      .exec(),
  );
  if (!invite) throw new HttpError(404, 'Pending invitation not found');
  await recordMemberAudit({
    tenantId: undefined,
    action: 'member.invite_revoked',
    actor: actorFromUser(actor),
    target: { type: 'standalone_invite', id: invite._id, name: invite.email },
    context,
  });
  return invite;
}

async function revokeInstitutionInvite({ tenantId, inviteId, actor, context }) {
  const invite = await runAsSystem(() =>
    models.InstitutionInvite.findOneAndUpdate(
      {
        _id: inviteId,
        tenantId,
        status: InstitutionInviteStatuses.PENDING,
      },
      {
        $set: {
          status: InstitutionInviteStatuses.REVOKED,
          revokedAt: new Date(),
          revokedBy: toObjectId(actor?.id ?? actor?._id),
        },
      },
      { returnDocument: 'after' },
    )
      .lean()
      .exec(),
  );

  if (!invite) {
    throw new HttpError(404, 'Pending invitation not found');
  }

  await recordMemberAudit({
    tenantId,
    action: 'member.invite_revoked',
    actor: actorFromUser(actor),
    target: { type: 'institution_invite', id: invite._id, name: invite.email },
    context,
  });

  return invite;
}

/**
 * The membership test shared by the paginated list and the roster export, so a
 * filtered export can never disagree with the page the admin is looking at.
 * `resolveMemberRole` is hoisted out of the per-member call rather than resolved
 * once per row.
 */
function buildMemberPredicate({ tenantId, query, status, role }) {
  const normalizedQuery = String(query || '')
    .trim()
    .toLowerCase();
  const requestedRole = role
    ? resolveMemberRole({ role, tenantId, accountScope: 'institution' })
    : undefined;

  return (member) => {
    if (status && member.status !== status) {
      return false;
    }
    if (requestedRole && member.role !== requestedRole) {
      return false;
    }
    if (!normalizedQuery) {
      return true;
    }
    return (
      member.name.toLowerCase().includes(normalizedQuery) ||
      member.email.toLowerCase().includes(normalizedQuery)
    );
  };
}

const MEMBER_USER_FIELDS =
  '_id tenantId name username email emailVerified role provider membershipStatus createdAt updatedAt suspendedAt removedAt';
const MEMBER_INVITE_FIELDS =
  '_id tenantId name requestedUsername email requestedRole status source createdAt updatedAt lastSentAt expiresAt acceptedAt';

async function listInstitutionMembers({ tenantId, limit = 25, offset = 0, query, status, role }) {
  const matchesFilters = buildMemberPredicate({ tenantId, query, status, role });

  const [users, invites, summary] = await Promise.all([
    tenantStorage.run({ tenantId }, async () =>
      models.User.find({ tenantId, ...visibleMembershipFilter() })
        .select(MEMBER_USER_FIELDS)
        .lean()
        .exec(),
    ),
    runAsSystem(() =>
      models.InstitutionInvite.find({
        tenantId,
        status: {
          $in: [InstitutionInviteStatuses.PENDING, InstitutionInviteStatuses.EXPIRED],
        },
      })
        .select(MEMBER_INVITE_FIELDS)
        .lean()
        .exec(),
    ),
    getSeatSummary(tenantId),
  ]);

  const members = [...users.map(mapUserMember), ...invites.map(mapInviteMember)]
    .filter(matchesFilters)
    .sort(sortMembersDesc);

  return {
    members: members.slice(offset, offset + limit),
    total: members.length,
    limit,
    offset,
    summary,
  };
}

/**
 * A roster export ships names and email addresses out of the system, so it is
 * recorded like any other member action rather than passing silently.
 */
async function recordMemberExportAudit({ tenantId, actor, filters, rowCount }) {
  await recordMemberAudit({
    tenantId,
    action: 'member.exported',
    actor: actorFromUser(actor),
    target: { type: 'institution', id: tenantId, name: tenantId },
    metadata: { rowCount, ...filters },
  });
}

const MEMBER_STREAM_BATCH_SIZE = 500;

/**
 * Streams every member matching the filters — registered users and pending
 * invitations alike — through `onMember`, newest first within each group.
 *
 * Deliberately unpaginated: this backs the roster export, where a truncated file
 * is worse than a slow one. Cursors keep the database read flat regardless of how
 * large the institution is, and `isCancelled` closes them when the client hangs up
 * rather than reading a roster nobody is waiting for.
 *
 * Rows are projected through the same mappers and the same predicate the paginated
 * list uses, so an export can never report a different status or a different
 * membership than the page it was launched from.
 */
async function streamInstitutionMembers(
  { tenantId, query, status, role },
  onMember,
  { isCancelled } = {},
) {
  const matchesFilters = buildMemberPredicate({ tenantId, query, status, role });
  const cancelled = typeof isCancelled === 'function' ? isCancelled : () => false;
  let count = 0;

  const drain = async (cursor, mapMember) => {
    try {
      for await (const doc of cursor) {
        if (cancelled()) {
          break;
        }
        const member = mapMember(doc);
        if (!matchesFilters(member)) {
          continue;
        }
        count += 1;
        await onMember(member);
      }
    } finally {
      await cursor.close();
    }
  };

  await tenantStorage.run({ tenantId }, () =>
    drain(
      models.User.find({ tenantId, ...visibleMembershipFilter() })
        .select(MEMBER_USER_FIELDS)
        .sort({ createdAt: -1 })
        .lean()
        .cursor({ batchSize: MEMBER_STREAM_BATCH_SIZE }),
      mapUserMember,
    ),
  );

  if (cancelled()) {
    return { count };
  }

  await runAsSystem(() =>
    drain(
      models.InstitutionInvite.find({
        tenantId,
        status: {
          $in: [InstitutionInviteStatuses.PENDING, InstitutionInviteStatuses.EXPIRED],
        },
      })
        .select(MEMBER_INVITE_FIELDS)
        .sort({ createdAt: -1 })
        .lean()
        .cursor({ batchSize: MEMBER_STREAM_BATCH_SIZE }),
      mapInviteMember,
    ),
  );

  return { count };
}

/**
 * Resolves the timezone each member's dates should be reported in.
 *
 * A platform-wide export spans institutions that may sit in different zones, so
 * one timezone for the whole file would misreport rows for every institution but
 * one. Loaded as a single read rather than per row.
 */
async function getInstitutionTimezones(tenantId) {
  const institutions = await runAsSystem(() =>
    models.Institution.find(tenantId ? { tenantId } : {})
      .select('tenantId timezone')
      .lean()
      .exec(),
  );
  const timezones = {};
  for (const institution of institutions) {
    if (institution.tenantId && institution.timezone) {
      timezones[institution.tenantId] = institution.timezone;
    }
  }
  return timezones;
}

/**
 * The Mongo-level filters behind the platform members list, shared with the
 * roster export so a superadmin's file describes exactly the rows their current
 * view describes.
 */
async function buildPlatformMemberFilters({ tenantId, accountScope, query, status, role }) {
  const normalizedQuery = String(query || '').trim();
  const searchFilter = normalizedQuery
    ? {
        $or: [
          { name: { $regex: escapeRegex(normalizedQuery), $options: 'i' } },
          { email: { $regex: escapeRegex(normalizedQuery), $options: 'i' } },
        ],
      }
    : {};
  const statusFilter = platformUserStatusFilter(status);
  const inviteStatus = platformInviteStatusFilter(status);
  const invitesOnly =
    status === 'invited' || status === InstitutionInviteStatuses.EXPIRED ? [{ _id: null }] : [];

  if (accountScope === 'standalone') {
    const configuredAdmins = String(process.env.PLATFORM_SUPERADMIN_EMAILS || '')
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean);
    const adminRecords = models.PlatformAdmin
      ? await runAsSystem(() =>
          models.PlatformAdmin.find({ active: true }).select('email').lean().exec(),
        )
      : [];
    const adminEmails = [
      ...new Set([
        ...configuredAdmins,
        ...adminRecords.map((admin) => admin.email).filter(Boolean),
      ]),
    ];
    const institutionTenantIds = await runAsSystem(() =>
      models.Institution.distinct('tenantId').exec(),
    );
    const tenantlessFilter = {
      $or: [
        { tenantId: { $exists: false } },
        { tenantId: null },
        { tenantId: '' },
        ...(institutionTenantIds.length > 0 ? [{ tenantId: { $nin: institutionTenantIds } }] : []),
      ],
    };

    return {
      userFilter: {
        $and: [
          tenantlessFilter,
          { email: { $nin: adminEmails } },
          visibleMembershipFilter(),
          searchFilter,
          statusFilter,
          ...invitesOnly,
        ],
      },
      inviteFilter: {
        $and: [
          { accountScope: InstitutionInviteAccountScopes.STANDALONE },
          inviteStatus ?? { _id: null },
          searchFilter,
        ],
      },
      standalone: true,
    };
  }

  const tenantFilter = tenantId ? { tenantId } : { tenantId: { $exists: true, $ne: null } };
  const storedRole = role ? normalizeRole(role) : undefined;

  return {
    userFilter: {
      $and: [
        tenantFilter,
        visibleMembershipFilter(),
        searchFilter,
        statusFilter,
        ...invitesOnly,
        ...(storedRole ? [{ role: storedRole }] : []),
      ],
    },
    inviteFilter: {
      $and: [
        tenantFilter,
        inviteStatus ?? { _id: null },
        searchFilter,
        ...(storedRole ? [{ requestedRole: storedRole }] : []),
      ],
    },
    standalone: false,
  };
}

/**
 * The platform-wide counterpart to `streamInstitutionMembers`: every member a
 * superadmin can see, across every institution or scoped to one, plus the
 * standalone accounts that belong to none.
 */
async function streamPlatformMembers(
  { tenantId, accountScope = 'institution', query, status, role },
  onMember,
  { isCancelled } = {},
) {
  const cancelled = typeof isCancelled === 'function' ? isCancelled : () => false;
  const [{ userFilter, inviteFilter, standalone }, institutions] = await Promise.all([
    buildPlatformMemberFilters({ tenantId, accountScope, query, status, role }),
    runAsSystem(() =>
      models.Institution.find(tenantId ? { tenantId } : {})
        .select('tenantId name')
        .lean()
        .exec(),
    ),
  ]);

  const institutionNames = new Map(
    institutions.map((institution) => [institution.tenantId, institution.name]),
  );
  const decorate = (member) =>
    standalone
      ? { ...member, tenantId: undefined, institutionName: 'Others', accountScope: 'standalone' }
      : { ...member, institutionName: institutionNames.get(member.tenantId) ?? member.tenantId };

  let count = 0;
  const drain = async (cursor, mapMember) => {
    try {
      for await (const doc of cursor) {
        if (cancelled()) {
          break;
        }
        count += 1;
        await onMember(decorate(mapMember(doc)));
      }
    } finally {
      await cursor.close();
    }
  };

  await runAsSystem(async () => {
    await drain(
      models.User.find(userFilter)
        .select(MEMBER_USER_FIELDS)
        .sort({ createdAt: -1 })
        .lean()
        .cursor({ batchSize: MEMBER_STREAM_BATCH_SIZE }),
      mapUserMember,
    );
    if (cancelled()) {
      return;
    }
    await drain(
      models.InstitutionInvite.find(inviteFilter)
        .select(MEMBER_INVITE_FIELDS)
        .sort({ createdAt: -1 })
        .lean()
        .cursor({ batchSize: MEMBER_STREAM_BATCH_SIZE }),
      mapInviteMember,
    );
  });

  return { count };
}

async function listPlatformInstitutionMembers({
  tenantId,
  accountScope = 'institution',
  limit = 25,
  offset = 0,
  query,
  status,
  role,
}) {
  if (accountScope === 'standalone') {
    const normalizedQuery = String(query || '').trim();
    const searchFilter = normalizedQuery
      ? {
          $or: [
            { name: { $regex: escapeRegex(normalizedQuery), $options: 'i' } },
            { email: { $regex: escapeRegex(normalizedQuery), $options: 'i' } },
          ],
        }
      : {};
    const configuredAdmins = String(process.env.PLATFORM_SUPERADMIN_EMAILS || '')
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean);
    const adminRecords = models.PlatformAdmin
      ? await runAsSystem(() =>
          models.PlatformAdmin.find({ active: true }).select('email').lean().exec(),
        )
      : [];
    const adminEmails = [
      ...new Set([
        ...configuredAdmins,
        ...adminRecords.map((admin) => admin.email).filter(Boolean),
      ]),
    ];
    // Older accounts may have been created before institution records existed and
    // can retain a legacy tenantId. Treat those accounts as standalone when the
    // referenced institution no longer exists. This keeps the Others view useful
    // for pre-existing users without treating users belonging to a live
    // institution as standalone.
    const institutionTenantIds = await runAsSystem(() =>
      models.Institution.distinct('tenantId').exec(),
    );
    const tenantlessFilter = {
      $or: [
        { tenantId: { $exists: false } },
        { tenantId: null },
        { tenantId: '' },
        ...(institutionTenantIds.length > 0 ? [{ tenantId: { $nin: institutionTenantIds } }] : []),
      ],
    };
    const statusFilter = platformUserStatusFilter(status);
    const userFilter = {
      $and: [
        tenantlessFilter,
        { email: { $nin: adminEmails } },
        visibleMembershipFilter(),
        searchFilter,
        statusFilter,
        ...(status === 'invited' || status === InstitutionInviteStatuses.EXPIRED
          ? [{ _id: null }]
          : []),
      ],
    };
    const inviteFilter = {
      $and: [
        { accountScope: InstitutionInviteAccountScopes.STANDALONE },
        platformInviteStatusFilter(status) ?? { _id: null },
        searchFilter,
      ],
    };
    const fetchLimit = offset + limit;
    const [users, invites, userTotal, inviteTotal] = await runAsSystem(() =>
      Promise.all([
        models.User.find(userFilter)
          .select(
            '_id name username email emailVerified role provider membershipStatus createdAt updatedAt suspendedAt removedAt',
          )
          .sort({ createdAt: -1 })
          .limit(fetchLimit)
          .lean()
          .exec(),
        models.InstitutionInvite.find(inviteFilter)
          .select(
            '_id name requestedUsername email requestedRole status source accountScope createdAt updatedAt lastSentAt expiresAt acceptedAt',
          )
          .sort({ createdAt: -1 })
          .limit(fetchLimit)
          .lean()
          .exec(),
        models.User.countDocuments(userFilter),
        models.InstitutionInvite.countDocuments(inviteFilter),
      ]),
    );
    const members = [
      ...users.map((user) => ({
        ...mapUserMember(user),
        tenantId: undefined,
        institutionName: 'Others',
        accountScope: 'standalone',
      })),
      ...invites.map((invite) => ({
        ...mapInviteMember(invite),
        tenantId: undefined,
        institutionName: 'Others',
        accountScope: 'standalone',
      })),
    ]
      .sort(sortMembersDesc)
      .slice(offset, offset + limit);
    return {
      members,
      total: userTotal + inviteTotal,
      limit,
      offset,
      summary: {
        activeMembers: userTotal,
        maxActiveMembers: null,
        pendingInvites: inviteTotal,
        institutions: 0,
      },
    };
  }
  const normalizedQuery = String(query || '').trim();
  const searchFilter = normalizedQuery
    ? {
        $or: [
          { name: { $regex: escapeRegex(normalizedQuery), $options: 'i' } },
          { email: { $regex: escapeRegex(normalizedQuery), $options: 'i' } },
        ],
      }
    : {};
  const tenantFilter = tenantId ? { tenantId } : { tenantId: { $exists: true, $ne: null } };
  const storedRole = role ? normalizeRole(role) : undefined;
  const statusFilter = platformUserStatusFilter(status);
  const userFilter = {
    $and: [
      tenantFilter,
      visibleMembershipFilter(),
      searchFilter,
      statusFilter,
      ...(status === 'invited' || status === InstitutionInviteStatuses.EXPIRED
        ? [{ _id: null }]
        : []),
      ...(storedRole ? [{ role: storedRole }] : []),
    ],
  };
  const inviteStatus = platformInviteStatusFilter(status);
  const inviteFilter = {
    $and: [
      tenantFilter,
      inviteStatus ?? { _id: null },
      searchFilter,
      ...(storedRole ? [{ requestedRole: storedRole }] : []),
    ],
  };
  const fetchLimit = offset + limit;

  const [users, invites, userTotal, inviteTotal, activeMembers, pendingInvites, institutions] =
    await runAsSystem(() =>
      Promise.all([
        models.User.find(userFilter)
          .select(
            '_id tenantId accountScope name email emailVerified role provider membershipStatus createdAt updatedAt suspendedAt removedAt',
          )
          .sort({ createdAt: -1 })
          .limit(fetchLimit)
          .lean()
          .exec(),
        models.InstitutionInvite.find(inviteFilter)
          .select(
            '_id tenantId name email requestedRole status source createdAt updatedAt lastSentAt expiresAt acceptedAt',
          )
          .sort({ createdAt: -1 })
          .limit(fetchLimit)
          .lean()
          .exec(),
        models.User.countDocuments(userFilter),
        models.InstitutionInvite.countDocuments(inviteFilter),
        models.User.countDocuments({
          ...tenantFilter,
          ...activeMembershipFilter(),
        }),
        models.InstitutionInvite.countDocuments({
          ...tenantFilter,
          status: InstitutionInviteStatuses.PENDING,
        }),
        models.Institution.find(tenantId ? { tenantId } : {})
          .select('tenantId name')
          .lean()
          .exec(),
      ]),
    );

  const institutionNames = new Map(
    institutions.map((institution) => [institution.tenantId, institution.name]),
  );
  const members = [...users.map(mapUserMember), ...invites.map(mapInviteMember)]
    .sort(sortMembersDesc)
    .slice(offset, offset + limit)
    .map((member) => ({
      ...member,
      institutionName: institutionNames.get(member.tenantId) ?? member.tenantId,
    }));

  return {
    members,
    total: userTotal + inviteTotal,
    limit,
    offset,
    summary: {
      activeMembers,
      maxActiveMembers: null,
      pendingInvites,
      institutions: institutions.length,
    },
  };
}

async function searchInstitutionMembers({ tenantId, query, limit = 20 }) {
  const result = await listInstitutionMembers({ tenantId, query, limit, offset: 0 });
  return result.members.slice(0, limit);
}

async function getInstitutionMemberDetail({ tenantId, id, kind }) {
  if (kind === 'invite') {
    const invite = await runAsSystem(() =>
      models.InstitutionInvite.findOne({ _id: id, tenantId }).lean().exec(),
    );
    if (!invite) {
      throw new HttpError(404, 'Invitation not found');
    }
    return mapInviteMember(invite);
  }

  const user = await tenantStorage.run({ tenantId }, async () =>
    models.User.findOne({ _id: id, tenantId }).lean().exec(),
  );
  if (!user) {
    throw new HttpError(404, 'Member not found');
  }
  return mapUserMember(user);
}

/**
 * Membership changes wait while a member move re-scopes the person: the move reads their status
 * when it switches them, and a change in between would count a seat twice or not at all.
 */
async function assertNotMoving(userId) {
  const id = toObjectId(userId);
  const [user, running] = await Promise.all([
    runAsSystem(() => models.User.findById(id).select('movingUntil').lean().exec()),
    runAsSystem(() => models.MemberMove.exists({ userId: id, status: 'running' }).exec()),
  ]);
  const fenced = user?.movingUntil != null && new Date(user.movingUntil) > new Date();
  if (fenced || running) {
    throw new HttpError(409, 'This member is being moved between institutions. Try again shortly.');
  }
}

async function setInstitutionRole({ tenantId, userId, role, actor, context }) {
  await assertNotMoving(userId);
  const nextRole = normalizeRole(role);
  if (!ALLOWED_MEMBER_ROLES.has(nextRole)) {
    throw new HttpError(400, 'Invalid institution role');
  }

  let user;
  if (nextRole === INSTITUTION_ADMIN_ROLE) {
    user = await appointInstitutionAdmin({ tenantId, userId });
  } else {
    user = await revokeInstitutionAdmin({ tenantId, userId });
  }

  if (!user) {
    throw new HttpError(404, 'Member not found');
  }

  await recordMemberAudit({
    tenantId,
    action: 'member.role_changed',
    actor: actorFromUser(actor),
    target: { type: 'user', id: userId, name: user.email },
    metadata: { role: nextRole },
    context,
  });

  return user;
}

async function reactivateInstitutionMember({ tenantId, userId, actor, context }) {
  await assertNotMoving(userId);
  const result = await withInstitutionUserTransaction(
    tenantId,
    userId,
    async ({ institution, user }) => {
      if (isActiveStatus(user.membershipStatus)) {
        return user;
      }

      const maxActiveMembers = institution?.limits?.maxActiveMembers;
      const activeMembers = institution?.stats?.activeMembers ?? 0;
      if (maxActiveMembers != null && activeMembers >= maxActiveMembers) {
        throw new HttpError(409, 'Seat limit reached');
      }

      institution.stats = institution.stats || {};
      institution.stats.activeMembers = activeMembers + 1;
      user.membershipStatus = InstitutionMembershipStatuses.ACTIVE;
      user.suspendedAt = null;
      user.suspendedBy = null;
      user.removedAt = null;
      user.removedBy = null;

      await institution.save();
      await user.save();
      return user.toObject();
    },
    () => activateMemberWithoutTransaction(tenantId, userId),
  );
  await syncTenantMemberSafely({ tenantId, userId });

  await recordMemberAudit({
    tenantId,
    action: 'member.reactivated',
    actor: actorFromUser(actor),
    target: { type: 'user', id: userId, name: result.email },
    context,
  });

  return result;
}

async function suspendInstitutionMember({ tenantId, userId, actor, context }) {
  await assertNotMoving(userId);
  const actorId = actor?.id ?? actor?._id;
  const result = await withInstitutionUserTransaction(
    tenantId,
    userId,
    async ({ institution, user }) => {
      if (user.membershipStatus === InstitutionMembershipStatuses.REMOVED) {
        throw new HttpError(409, 'Removed members cannot be suspended');
      }

      if (!isActiveStatus(user.membershipStatus)) {
        return user;
      }

      const activeMembers = institution?.stats?.activeMembers ?? 0;
      institution.stats = institution.stats || {};
      institution.stats.activeMembers = Math.max(activeMembers - 1, 0);
      user.membershipStatus = InstitutionMembershipStatuses.SUSPENDED;
      user.suspendedAt = new Date();
      user.suspendedBy = toObjectId(actorId);
      await institution.save();
      await user.save();
      return user.toObject();
    },
    () => suspendMemberWithoutTransaction(tenantId, userId, actorId),
  );
  await syncTenantMemberSafely({ tenantId, userId });

  await recordMemberAudit({
    tenantId,
    action: 'member.suspended',
    actor: actorFromUser(actor),
    target: { type: 'user', id: userId, name: result.email },
    context,
  });

  return result;
}

/**
 * In an institution linked to bdren.ai, membership follows coverage and the person keeps their
 * account and data: removal is a leave (they become an individual; what they shared stays, owned by
 * the institution). Unlinked institutions keep the old behaviour and delete the account.
 */
async function leaveLinkedInstitution(tenantId, userId) {
  const user = await models.User.findOne({ _id: userId, tenantId }).lean().exec();
  if (!user) {
    throw new HttpError(404, 'Member not found');
  }
  if (isPlatformRole(user.role)) {
    throw new HttpError(403, 'Platform admins cannot be removed from tenant flows');
  }
  const { bdrenMover } = require('~/server/services/bdrenMover');
  const outcome = await bdrenMover.move({
    userId: String(userId),
    from: tenantId,
    to: null,
    reason: 'member_removed',
  });
  if (outcome.status !== 'moved') {
    throw new HttpError(
      409,
      `Member could not be removed now (${outcome.reason ?? outcome.status})`,
    );
  }
  return { ...user, membershipStatus: InstitutionMembershipStatuses.REMOVED };
}

async function removeInstitutionMember({ tenantId, userId, actor, context }) {
  const actorId = actor?.id ?? actor?._id;
  const institution = await getInstitutionOrThrow(tenantId);
  const linked = typeof institution.bdrenOrganizationId === 'string';
  const result = linked
    ? await leaveLinkedInstitution(tenantId, userId)
    : await removeMemberWithoutTransaction(tenantId, userId, actorId);
  if (!linked) {
    await syncTenantMemberSafely({ tenantId, userId, previous: result });
  }

  await recordMemberAudit({
    tenantId,
    action: 'member.removed',
    actor: actorFromUser(actor),
    target: { type: 'user', id: userId, name: result.email },
    metadata: { accountKept: linked },
    context,
  });

  return result;
}

/**
 * Resolves an invitation from its token alone, for prefilling the registration
 * form. The token is the shared secret that was mailed to the invitee, so
 * returning the address it was sent to discloses nothing they do not have.
 * Only pending invitations resolve; nothing else is exposed.
 */
async function resolveInstitutionInviteByToken(encodedToken) {
  const token = decodeURIComponent(String(encodedToken ?? ''));
  if (!token) {
    return null;
  }

  const tokenHash = await hashToken(token);
  const invite = await runAsSystem(() => models.InstitutionInvite.findOne({ tokenHash }).exec());

  if (!invite) {
    return null;
  }

  if (
    invite.status === InstitutionInviteStatuses.PENDING &&
    invite.expiresAt &&
    invite.expiresAt.getTime() < Date.now()
  ) {
    invite.status = InstitutionInviteStatuses.EXPIRED;
    await invite.save();
  }

  return {
    email: invite.email,
    name: invite.name || '',
    ...(invite.requestedUsername ? { username: invite.requestedUsername } : null),
    status: invite.status,
  };
}

async function findInstitutionInviteByToken(encodedToken, email) {
  const token = decodeURIComponent(encodedToken);
  const tokenHash = await hashToken(token);
  const normalizedEmail = normalizeEmail(email);

  const invite = await runAsSystem(() =>
    models.InstitutionInvite.findOne({
      tokenHash,
      email: normalizedEmail,
    }).exec(),
  );

  if (!invite) {
    return null;
  }

  if (
    invite.status === InstitutionInviteStatuses.PENDING &&
    invite.expiresAt &&
    invite.expiresAt.getTime() < Date.now()
  ) {
    invite.status = InstitutionInviteStatuses.EXPIRED;
    await invite.save();
  }

  return invite;
}

async function findPendingInviteByToken(encodedToken, email) {
  const invite = await findInstitutionInviteByToken(encodedToken, email);
  return invite?.status === InstitutionInviteStatuses.PENDING ? invite : null;
}

async function completeInviteAcceptance({ inviteId, userId }) {
  const invite = await runAsSystem(() =>
    models.InstitutionInvite.findOneAndUpdate(
      {
        _id: inviteId,
        status: InstitutionInviteStatuses.PENDING,
      },
      {
        $set: {
          status: InstitutionInviteStatuses.ACCEPTED,
          acceptedAt: new Date(),
          acceptedUserId: toObjectId(userId),
        },
      },
      { returnDocument: 'after' },
    )
      .lean()
      .exec(),
  );
  if (invite?.usagePackageKey) {
    try {
      await assignInvitePackage({ invite, userId });
    } catch (error) {
      logger.error('[institutionMembers] invite usage package assignment failed', {
        inviteId,
        userId,
        error,
      });
    }
  }
  return invite;
}

/**
 * Gives an accepted invite's member the package it was sent with. A package archived since the invite
 * is skipped, so the member falls back to their default (the institution's, or the trial).
 */
async function assignInvitePackage({ invite, userId }) {
  const pkg = await runAsSystem(() =>
    models.UsagePackage.findOne({ key: invite.usagePackageKey, active: true }).lean().exec(),
  );
  if (!pkg) {
    logger.warn('[institutionMembers] invite package is no longer active; the default applies', {
      inviteId: invite._id,
      usagePackageKey: invite.usagePackageKey,
    });
    return;
  }
  await runAsSystem(() =>
    models.User.updateOne(
      { _id: toObjectId(userId), 'usagePackage.packageKey': { $exists: false } },
      {
        $set: {
          usagePackage: {
            packageKey: pkg.key,
            assignedAt: new Date(),
            assignedBy: invite.invitedBy ?? null,
            expiresAt: null,
          },
        },
      },
    ),
  );
}

/**
 * Activates a newly provisioned or returning member. Also runs for members who
 * are already active, so it repairs a missed tenant-audience enrollment.
 */
async function activateProvisionedMember({ userId, tenantId }) {
  const member = await withInstitutionUserTransaction(
    tenantId,
    userId,
    async ({ institution, user }) => {
      if (isActiveStatus(user.membershipStatus)) {
        return user.toObject();
      }

      const maxActiveMembers = institution?.limits?.maxActiveMembers;
      const activeMembers = institution?.stats?.activeMembers ?? 0;
      if (maxActiveMembers != null && activeMembers >= maxActiveMembers) {
        throw new HttpError(409, 'Seat limit reached');
      }

      institution.stats = institution.stats || {};
      institution.stats.activeMembers = activeMembers + 1;
      user.membershipStatus = InstitutionMembershipStatuses.ACTIVE;
      user.suspendedAt = null;
      user.suspendedBy = null;
      user.removedAt = null;
      user.removedBy = null;

      await institution.save();
      await user.save();
      return user.toObject();
    },
    () => activateMemberWithoutTransaction(tenantId, userId),
  );
  await syncTenantMemberSafely({ tenantId, userId });
  return member;
}

function parseCsvLine(line) {
  const cells = [];
  let current = '';
  let inQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = line[index + 1];
    if (char === '"') {
      if (inQuotes && next === '"') {
        current += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (char === ',' && !inQuotes) {
      cells.push(current);
      current = '';
      continue;
    }
    current += char;
  }

  cells.push(current);
  return cells.map((value) => value.trim());
}

function parseCsv(text) {
  const lines = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((line) => line.trim().length > 0);

  if (lines.length === 0) {
    throw new HttpError(400, 'CSV content is empty');
  }

  const header = parseCsvLine(lines[0].replace(/^\uFEFF/, '')).map((column) =>
    column.trim().toLowerCase(),
  );
  const emailIndex = header.indexOf('email');
  const nameIndex = header.indexOf('name');
  const roleIndex = header.indexOf('role');

  if (emailIndex === -1) {
    throw new HttpError(400, 'CSV must include an email column');
  }

  return lines.slice(1).map((line, index) => {
    const row = parseCsvLine(line);
    return {
      rowNumber: index + 2,
      email: row[emailIndex] ?? '',
      name: row[nameIndex] ?? '',
      role: row[roleIndex] ?? SystemRoles.USER,
    };
  });
}

async function analyzeImportRows({ tenantId, csvText }) {
  const rows = parseCsv(csvText);
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new HttpError(400, `CSV import is limited to ${MAX_IMPORT_ROWS} rows`);
  }

  const results = [];
  const seenEmails = new Set();

  for (const row of rows) {
    const normalizedEmail = normalizeEmail(row.email);
    const requestedRole = normalizeRole(row.role);
    const normalizedRequestedRole = String(row.role ?? '')
      .trim()
      .toUpperCase()
      .replace(/\s+/g, '_');

    if (normalizedRequestedRole && !ALLOWED_MEMBER_ROLES.has(normalizedRequestedRole)) {
      results.push({
        rowNumber: row.rowNumber,
        email: normalizedEmail,
        name: row.name,
        requestedRole,
        action: 'error',
        message: `Unknown role: ${row.role}`,
      });
      continue;
    }

    if (!normalizedEmail) {
      results.push({
        rowNumber: row.rowNumber,
        name: row.name,
        action: 'error',
        message: 'Email is required',
      });
      continue;
    }

    if (!/^\S+@\S+\.\S+$/.test(normalizedEmail)) {
      results.push({
        rowNumber: row.rowNumber,
        email: normalizedEmail,
        name: row.name,
        requestedRole,
        action: 'error',
        message: 'Invalid email address',
      });
      continue;
    }

    if (seenEmails.has(normalizedEmail)) {
      results.push({
        rowNumber: row.rowNumber,
        email: normalizedEmail,
        name: row.name,
        requestedRole,
        action: 'error',
        message: 'Duplicate email in CSV',
      });
      continue;
    }
    seenEmails.add(normalizedEmail);

    const [existingUser, pendingInvite] = await Promise.all([
      runAsSystem(() =>
        models.User.findOne({ email: normalizedEmail })
          .select('_id tenantId membershipStatus email role')
          .lean()
          .exec(),
      ),
      runAsSystem(() =>
        models.InstitutionInvite.findOne({
          tenantId,
          email: normalizedEmail,
          status: InstitutionInviteStatuses.PENDING,
        })
          .select('_id')
          .lean()
          .exec(),
      ),
    ]);

    if (pendingInvite) {
      results.push({
        rowNumber: row.rowNumber,
        email: normalizedEmail,
        name: row.name,
        requestedRole,
        action: 'error',
        message: 'A pending invitation already exists',
      });
      continue;
    }

    if (existingUser && existingUser.tenantId && existingUser.tenantId !== tenantId) {
      results.push({
        rowNumber: row.rowNumber,
        email: normalizedEmail,
        name: row.name,
        requestedRole,
        action: 'error',
        message: 'Email already belongs to another institution',
      });
      continue;
    }

    if (existingUser && existingUser.tenantId === tenantId) {
      results.push({
        rowNumber: row.rowNumber,
        email: normalizedEmail,
        name: row.name,
        requestedRole,
        action: 'update_member',
        message: 'Existing institution member will be updated',
      });
      continue;
    }

    results.push({
      rowNumber: row.rowNumber,
      email: normalizedEmail,
      name: row.name,
      requestedRole,
      action: 'invite',
      message: 'A new invitation will be created',
    });
  }

  return results;
}

function summarizeImportResults(results) {
  return results.reduce(
    (summary, row) => {
      summary.totalRows += 1;
      if (row.action === 'invite') {
        summary.invitesCreated += 1;
      } else if (row.action === 'update_member') {
        summary.membersUpdated += 1;
      } else if (row.action === 'skip') {
        summary.skipped += 1;
      } else if (row.action === 'error') {
        summary.errors += 1;
      }
      return summary;
    },
    { totalRows: 0, invitesCreated: 0, membersUpdated: 0, skipped: 0, errors: 0 },
  );
}

async function dryRunInstitutionImport({ tenantId, csvText }) {
  const results = await analyzeImportRows({ tenantId, csvText });
  const summary = summarizeImportResults(results);
  const { activeMembers, maxActiveMembers, pendingInvites } = await getSeatSummary(tenantId);
  const remaining =
    maxActiveMembers == null
      ? null
      : Math.max(maxActiveMembers - (activeMembers + pendingInvites), 0);

  return {
    results,
    summary,
    seats: {
      activeMembers,
      maxActiveMembers,
      pendingInvites,
      remaining,
      requested: summary.invitesCreated,
      overBy: remaining == null ? 0 : Math.max(summary.invitesCreated - remaining, 0),
    },
  };
}

async function createInstitutionImportJob({ tenantId, csvText, actor, context }) {
  const idempotencyKey = crypto.createHash('sha256').update(`${tenantId}:${csvText}`).digest('hex');

  const existingJob = await runAsSystem(() =>
    models.InstitutionImportJob.findOne({ tenantId, idempotencyKey }).lean().exec(),
  );
  if (existingJob) {
    return existingJob;
  }

  const dryRun = await dryRunInstitutionImport({ tenantId, csvText });
  await assertSeatsAvailable(tenantId, dryRun.summary.invitesCreated);

  const createdJob = await runAsSystem(() =>
    models.InstitutionImportJob.create({
      tenantId,
      idempotencyKey,
      initiatedBy: toObjectId(actor?.id ?? actor?._id),
      status: InstitutionImportJobStatuses.PENDING,
      summary: dryRun.summary,
      results: dryRun.results,
    }),
  );

  await recordMemberAudit({
    tenantId,
    action: 'member.import_started',
    outcome: 'pending',
    actor: actorFromUser(actor),
    target: { type: 'institution_import_job', id: createdJob._id, name: idempotencyKey },
    metadata: { totalRows: dryRun.summary.totalRows },
    context,
  });

  const finalResults = [];
  try {
    for (const row of dryRun.results) {
      if (row.action === 'invite') {
        try {
          await createInstitutionInvite({
            tenantId,
            email: row.email,
            name: row.name,
            requestedRole: row.requestedRole,
            invitedBy: actor,
            source: InstitutionInviteSources.CSV_IMPORT,
            context,
          });
          finalResults.push(row);
        } catch (error) {
          finalResults.push({
            ...row,
            action: 'error',
            message: error?.message || 'Failed to create invitation',
          });
        }
        continue;
      }

      if (row.action === 'update_member') {
        const member = await runAsSystem(() =>
          models.User.findOne({ email: row.email, tenantId }).select('_id').lean().exec(),
        );
        if (!member) {
          finalResults.push({
            ...row,
            action: 'error',
            message: 'Member no longer exists',
          });
          continue;
        }

        try {
          await tenantStorage.run({ tenantId }, async () => {
            await models.User.findOneAndUpdate(
              { _id: member._id, tenantId },
              {
                $set: {
                  ...(row.name ? { name: row.name } : null),
                },
              },
              { returnDocument: 'after' },
            ).exec();
          });
          if (normalizeRole(row.requestedRole) === INSTITUTION_ADMIN_ROLE) {
            await appointInstitutionAdmin({ tenantId, userId: member._id.toString() });
          } else {
            await revokeInstitutionAdmin({ tenantId, userId: member._id.toString() });
          }
          finalResults.push(row);
        } catch (error) {
          finalResults.push({
            ...row,
            action: 'error',
            message: error?.message || 'Failed to update member',
          });
        }
        continue;
      }

      finalResults.push(row);
    }
  } catch (error) {
    const failedJob = await runAsSystem(() =>
      models.InstitutionImportJob.findOneAndUpdate(
        { _id: createdJob._id },
        {
          $set: {
            status: InstitutionImportJobStatuses.FAILED,
            summary: summarizeImportResults(finalResults),
            results: finalResults,
          },
        },
        { returnDocument: 'after' },
      )
        .lean()
        .exec(),
    );

    await recordMemberAudit({
      tenantId,
      action: 'member.import_failed',
      outcome: 'failure',
      severity: 'warning',
      actor: actorFromUser(actor),
      target: { type: 'institution_import_job', id: createdJob._id, name: idempotencyKey },
      metadata: { reason: error?.message || 'Import processing failed' },
      context,
    });

    logger.error('[institutionMembers] import job failed', { tenantId, error });
    return failedJob;
  }

  const finalSummary = summarizeImportResults(finalResults);
  const job = await runAsSystem(() =>
    models.InstitutionImportJob.findOneAndUpdate(
      { _id: createdJob._id },
      {
        $set: {
          status: InstitutionImportJobStatuses.COMPLETED,
          summary: finalSummary,
          results: finalResults,
        },
      },
      { returnDocument: 'after' },
    )
      .lean()
      .exec(),
  );

  await recordMemberAudit({
    tenantId,
    action: 'member.import_completed',
    actor: actorFromUser(actor),
    target: { type: 'institution_import_job', id: job._id, name: idempotencyKey },
    metadata: {
      totalRows: finalSummary.totalRows,
      invitesCreated: finalSummary.invitesCreated,
      membersUpdated: finalSummary.membersUpdated,
      errors: finalSummary.errors,
    },
    context,
  });

  return job;
}

async function getInstitutionImportJob({ tenantId, jobId }) {
  const job = await runAsSystem(() =>
    models.InstitutionImportJob.findOne({ _id: jobId, tenantId }).lean().exec(),
  );
  if (!job) {
    throw new HttpError(404, 'Import job not found');
  }
  return job;
}

module.exports = {
  HttpError,
  visibleMembershipFilter,
  assertSeatLimitChangeAllowed,
  assertSeatsAvailable,
  completeInviteAcceptance,
  createInstitutionImportJob,
  createInstitutionInvite,
  createStandaloneInvite,
  dryRunInstitutionImport,
  findInstitutionInviteByToken,
  findPendingInviteByToken,
  getInstitutionImportJob,
  getInstitutionMemberDetail,
  getSeatSummary,
  buildInviteAudienceFilter,
  countResendableInvites,
  listInstitutionMembers,
  listPlatformInstitutionMembers,
  resendPendingInvites,
  InviteAudiences,
  getInstitutionTimezones,
  recordMemberExportAudit,
  streamInstitutionMembers,
  streamPlatformMembers,
  removeInstitutionMember,
  removeStandaloneMember,
  resolveInstitutionInviteByToken,
  reactivateInstitutionMember,
  resendInstitutionInvite,
  resendStandaloneInvite,
  revokeInstitutionInvite,
  revokeStandaloneInvite,
  searchInstitutionMembers,
  setInstitutionRole,
  suspendInstitutionMember,
  suspendStandaloneMember,
  reactivateStandaloneMember,
  activateProvisionedMember,
  InstitutionMembershipStatuses,
  INSTITUTION_ADMIN_ROLE,
  InstitutionInviteStatuses,
};
