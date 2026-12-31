import type { PrincipalType, PrincipalModel, TCustomConfig } from 'librechat-data-provider';
import type {
  InstitutionImportJobStatus,
  InstitutionInviteSource,
  InstitutionInviteStatus,
  InstitutionMembershipStatus,
} from '~/common';

/* ── Capability types (defined alongside the SystemCapabilities constant) ── */

export type {
  BaseSystemCapability,
  ConfigAssignTarget,
  ConfigSection,
  SystemCapability,
  CapabilityCategory,
} from '~/admin/capabilities';

/* ── Admin API response types ───────────────────────────────────────── */

/** Config document as returned by the admin API (no Mongoose internals). */
export type AdminConfig = {
  _id: string;
  principalType: PrincipalType;
  principalId: string;
  principalModel: PrincipalModel;
  priority: number;
  overrides: Partial<TCustomConfig>;
  isActive: boolean;
  configVersion: number;
  tenantId?: string;
  createdAt?: string;
  updatedAt?: string;
};

export type AdminConfigListResponse = {
  configs: AdminConfig[];
};

export type AdminConfigResponse = {
  config: AdminConfig;
};

export type AdminConfigDeleteResponse = {
  success: boolean;
};

export type AdminUserRecord = {
  id: string;
  accountScope: 'institution' | 'standalone';
  tenantId?: string;
  institutionName: string;
  kind: 'user' | 'invite';
  name: string;
  email: string;
  role: string;
  status: string;
  createdAt?: string;
  updatedAt?: string;
};

/* ── Audit log taxonomy ─────────────────────────────────────────────── */

/**
 * High-level domains an audit entry can belong to. The audit log is a
 * general-purpose, append-only compliance record; new domains (agent runs,
 * tool/MCP calls, config and permission changes, approvals) are added here as
 * the surface grows, without reshaping the record.
 */
export const AUDIT_CATEGORIES = [
  'grant',
  'member',
  'agent_run',
  'tool_call',
  'mcp',
  'config',
  'permission',
  'auth',
  'approval',
  'institution',
  'platform',
] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

/**
 * Single source of truth for the audit-action enum. Actions are namespaced
 * `<category>.<verb>` so the registry stays readable as it grows and every
 * action maps unambiguously to a category. The Mongoose schema enum and the
 * HTTP handler's whitelist both consume this constant so they cannot drift.
 */
export const AUDIT_ACTIONS = [
  'grant.assigned',
  'grant.removed',
  'member.invited',
  'member.credits_granted',
  'member.invite_resent',
  'member.invites_bulk_resent',
  'member.invite_revoked',
  'member.suspended',
  'member.reactivated',
  'member.role_changed',
  'member.removed',
  'member.imported',
  'member.seat_limit_rejected',
  'member.coverage_mismatch',
  'member.migration_hold_ended',
  'member.moved',
  'member.import_started',
  'member.import_completed',
  'member.import_failed',
  'member.exported',
  'institution.created',
  'institution.provisioned',
  'institution.link_needed',
  'institution.updated',
  'institution.suspended',
  'institution.reactivated',
  'institution.closed',
  'institution.seat_limit_changed',
  'institution.seat_limit_rejected',
  'institution.admin_appointed',
  'institution.admin_revoked',
  'institution.usage_policy_changed',
  'institution.kb_upload_url_issued',
  'institution.kb_document_uploaded',
  'institution.kb_document_replaced',
  'institution.kb_document_renamed',
  'institution.kb_document_deleted',
  'institution.kb_document_retried',
  'institution.kb_format_created',
  'institution.kb_format_updated',
  'institution.kb_format_approved',
  'institution.kb_format_redrafted',
  'institution.kb_format_deleted',
  'institution.access_group_created',
  'institution.access_group_updated',
  'institution.access_group_deleted',
  'platform_admin.granted',
  'platform_admin.deactivated',
  'platform_admin.reactivated',
  'config.global_replaced',
  'config.global_patched',
  'config.global_field_reset',
  'config.global_imported',
  'config.global_reset',
  'platform.agent_catalog_synced',
  'platform.usage_package_created',
  'platform.usage_package_updated',
  'platform.usage_package_archived',
  'platform.usage_pricing_updated',
  'platform.cost_settings_updated',
  'platform.provider_spend_entered',
  'platform.usage_package_assigned',
  'platform.usage_package_revoked',
  'platform.model_prices_synced',
  'platform.model_price_override_set',
  'platform.model_price_override_cleared',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Maps each action to its category so writers never pass both. */
export const AUDIT_ACTION_CATEGORY: Record<AuditAction, AuditCategory> = {
  'grant.assigned': 'grant',
  'grant.removed': 'grant',
  'member.invited': 'member',
  'member.credits_granted': 'member',
  'member.invite_resent': 'member',
  'member.invites_bulk_resent': 'member',
  'member.invite_revoked': 'member',
  'member.suspended': 'member',
  'member.reactivated': 'member',
  'member.role_changed': 'member',
  'member.removed': 'member',
  'member.imported': 'member',
  'member.seat_limit_rejected': 'member',
  'member.coverage_mismatch': 'member',
  'member.migration_hold_ended': 'member',
  'member.moved': 'member',
  'member.import_started': 'member',
  'member.import_completed': 'member',
  'member.import_failed': 'member',
  'member.exported': 'member',
  'institution.created': 'institution',
  'institution.provisioned': 'institution',
  'institution.link_needed': 'institution',
  'institution.updated': 'institution',
  'institution.suspended': 'institution',
  'institution.reactivated': 'institution',
  'institution.closed': 'institution',
  'institution.seat_limit_changed': 'institution',
  'institution.seat_limit_rejected': 'institution',
  'institution.admin_appointed': 'institution',
  'institution.admin_revoked': 'institution',
  'institution.usage_policy_changed': 'institution',
  'institution.kb_upload_url_issued': 'institution',
  'institution.kb_document_uploaded': 'institution',
  'institution.kb_document_replaced': 'institution',
  'institution.kb_document_renamed': 'institution',
  'institution.kb_document_deleted': 'institution',
  'institution.kb_document_retried': 'institution',
  'institution.kb_format_created': 'institution',
  'institution.kb_format_updated': 'institution',
  'institution.kb_format_approved': 'institution',
  'institution.kb_format_redrafted': 'institution',
  'institution.kb_format_deleted': 'institution',
  'institution.access_group_created': 'institution',
  'institution.access_group_updated': 'institution',
  'institution.access_group_deleted': 'institution',
  'platform_admin.granted': 'platform',
  'platform_admin.deactivated': 'platform',
  'platform_admin.reactivated': 'platform',
  'config.global_replaced': 'config',
  'config.global_patched': 'config',
  'config.global_field_reset': 'config',
  'config.global_imported': 'config',
  'config.global_reset': 'config',
  'platform.agent_catalog_synced': 'platform',
  'platform.usage_package_created': 'platform',
  'platform.usage_package_updated': 'platform',
  'platform.usage_package_archived': 'platform',
  'platform.usage_pricing_updated': 'platform',
  'platform.cost_settings_updated': 'platform',
  'platform.provider_spend_entered': 'platform',
  'platform.usage_package_assigned': 'platform',
  'platform.usage_package_revoked': 'platform',
  'platform.model_prices_synced': 'platform',
  'platform.model_price_override_set': 'platform',
  'platform.model_price_override_cleared': 'platform',
};

/** Result of the audited operation. Kept first-class instead of being encoded
 * into the action so `allowed` vs `denied` vs `failed` is queryable. */
export const AUDIT_OUTCOMES = ['success', 'failure', 'denied', 'pending'] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

/** Coarse severity for SIEM routing and alerting. */
export const AUDIT_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type AuditSeverity = (typeof AUDIT_SEVERITIES)[number];

/**
 * Who initiated the action. Non-human actors are first-class: a scheduled job,
 * an agent acting autonomously, an internal service, or a webhook are all
 * representable without forcing a `User` id.
 */
export const AUDIT_ACTOR_TYPES = [
  'user',
  'system',
  'agent',
  'service',
  'schedule',
  'webhook',
  'api',
] as const;
export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];

/** Primitive metadata values; event-specific payload is a flat string-keyed map
 * (e.g. `{ capability }` for grants, `{ runId, triggerType }` for agent runs). */
export type AuditMetadataValue = string | number | boolean | null;
export type AuditMetadata = Record<string, AuditMetadataValue>;

/** Denormalized actor identity captured at write time. */
export type AuditActor = {
  type: AuditActorType;
  /** Stable id (user id, service-account id, agent id); absent for anonymous
   * system events. */
  id?: string;
  /** Display name captured at write time so the record stays readable after the
   * underlying principal is renamed or deleted. */
  name: string;
};

/** Generic target of the action — not principal-locked, so it can describe a
 * role, agent, MCP server, config section, etc. */
export type AuditTarget = {
  type: string;
  id?: string;
  name?: string;
};

/** Request context for forensic joins and SIEM correlation. */
export type AuditContext = {
  /** Correlation id (`x-request-id` / `x-correlation-id`). */
  requestId?: string;
  ip?: string;
  userAgent?: string;
  sessionId?: string;
};

/** Per-entry tamper-evidence surfaced to readers. The full chain is verifiable
 * via the verify endpoint. */
export type AuditIntegrity = {
  /** Monotonic per-chain sequence number (1-based). */
  seq: number;
  /** SHA-256 of this entry's canonical content linked to `prevHash`. */
  hash: string;
  /** Hash of the previous entry in the chain (genesis links to a zero hash). */
  prevHash: string;
};

/** SystemGrant document as returned by the admin API. */
export type AdminSystemGrant = {
  id: string;
  principalType: PrincipalType;
  principalId: string;
  capability: string;
  grantedBy?: string;
  grantedAt: string;
  expiresAt?: string;
};

/** Audit log entry as returned by the admin API. */
export type AdminAuditLogEntry = {
  id: string;
  schemaVersion: number;
  category: AuditCategory;
  action: AuditAction;
  outcome: AuditOutcome;
  severity: AuditSeverity;
  actor: AuditActor;
  target: AuditTarget;
  metadata?: AuditMetadata;
  context?: AuditContext;
  /** Absent = platform-operator entry; present = tenant-scoped entry. */
  tenantId?: string;
  integrity: AuditIntegrity;
  /** `createdAt` as an ISO 8601 string. */
  timestamp: string;
};

/** Group as returned by the admin API. */
export type AdminGroup = {
  id: string;
  name: string;
  description: string;
  memberCount: number;
  topMembers: { name: string }[];
  isActive: boolean;
};

/** Member entry as returned by the admin API for group/role membership lists. */
export type AdminMember = {
  userId: string;
  name: string;
  email: string;
  avatarUrl?: string;
  joinedAt?: string;
};

/** Full user info returned by the admin user list endpoint. */
export type AdminUserListItem = {
  id: string;
  name: string;
  username: string;
  email: string;
  avatar: string;
  role: string;
  provider: string;
  createdAt?: string;
  updatedAt?: string;
};

/** Minimal user info returned by user search endpoints. */
export type AdminUserSearchResult = {
  id: string;
  name: string;
  email: string;
  username?: string;
  avatarUrl?: string;
};

export type AdminInstitutionRole = 'USER' | 'INSTITUTION_ADMIN';

export type AdminInstitutionMemberStatus = InstitutionMembershipStatus | 'invited';

export type AdminInstitutionMemberListItem = {
  id: string;
  kind: 'user' | 'invite';
  name: string;
  email: string;
  role: AdminInstitutionRole;
  status: AdminInstitutionMemberStatus;
  provider?: string;
  createdAt?: string;
  updatedAt?: string;
  inviteStatus?: InstitutionInviteStatus;
  inviteSource?: InstitutionInviteSource;
  lastSentAt?: string;
  expiresAt?: string;
};

export type AdminInstitutionSeatSummary = {
  activeMembers: number;
  maxActiveMembers?: number | null;
  pendingInvites: number;
};

export type AdminInstitutionMembersResponse = {
  members: AdminInstitutionMemberListItem[];
  total: number;
  limit: number;
  offset: number;
  summary: AdminInstitutionSeatSummary;
};

export type AdminInstitutionMemberDetail = AdminInstitutionMemberListItem & {
  suspendedAt?: string | null;
  removedAt?: string | null;
  acceptedAt?: string | null;
};

export type AdminInstitutionImportRowResult = {
  rowNumber: number;
  email?: string;
  name?: string;
  requestedRole?: AdminInstitutionRole;
  action: 'invite' | 'update_member' | 'skip' | 'error';
  message: string;
};

export type AdminInstitutionImportJob = {
  id: string;
  tenantId: string;
  idempotencyKey: string;
  status: InstitutionImportJobStatus;
  summary: {
    totalRows: number;
    invitesCreated: number;
    membersUpdated: number;
    skipped: number;
    errors: number;
  };
  results: AdminInstitutionImportRowResult[];
  createdAt?: string;
  updatedAt?: string;
};
