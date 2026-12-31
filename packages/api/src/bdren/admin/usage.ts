import mongoose from 'mongoose';
import { logger, runAsSystem } from '@librechat/data-schemas';
import type { IUser, IUsageDaily } from '@librechat/data-schemas';
import type { Model, Types } from 'mongoose';
import type { Response } from 'express';
import type { AdminRequest } from './types';
import { CREDITS_PER_USD } from '~/usage/packages';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 93;
const MAX_ROWS = 20000;

const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / 86_400_000;

interface Row {
  _id: { day: string; user: Types.ObjectId | null; service: string; taskType: string | null };
  requests: number;
  units: number;
  credits: number;
}

type LeanUser = Pick<IUser, 'openidId' | 'name' | 'email'> & { _id: Types.ObjectId };

/** Inclusive `start`..`end` days, resolved by the report in the institution's timezone. */
export interface UsageQuery {
  tenantId: string;
  start: string;
  end: string;
}

/** `end` is exclusive: midnight after the last day, in `timezone`. */
export interface UsageRange {
  start: Date;
  end: Date;
  timezone: string;
}

interface TokenTotals {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Chat turns, as synapse-admin counts requests. */
  eventCount: number;
  lastUsedAt?: Date | string | null;
}

export interface ModelUsageRow extends TokenTotals {
  /** The label members see in the chat UI; absent only when no label index was given. */
  displayName?: string;
  modelKey: string;
  memberCount: number;
}

export interface MemberUsageRow extends TokenTotals {
  userId: string;
  name: string;
  email?: string;
}

/** synapse-admin's institution-admin usage tables (`listUsageByModel` / `listUsageByMember`). */
export interface UsageReportDeps {
  byModel: (
    query: UsageQuery,
  ) => Promise<{ range: UsageRange; models: ModelUsageRow[]; total: number }>;
  byMember: (
    query: UsageQuery,
  ) => Promise<{ range: UsageRange; members: MemberUsageRow[]; total: number }>;
}

/** The requested days, or null (after a 400) when they are malformed or over 93 days. */
function readDays(req: AdminRequest, res: Response): { start: string; end: string } | null {
  const start = String(req.query.start ?? '');
  const end = String(req.query.end ?? '');
  const span = dayNumber(end) - dayNumber(start);
  if (DAY.test(start) && DAY.test(end) && Number.isFinite(span) && span >= 0 && span < MAX_DAYS) {
    return { start, end };
  }
  res
    .status(400)
    .json({ error: `start and end must be YYYY-MM-DD, at most ${MAX_DAYS} days apart` });
  return null;
}

const isoOrNull = (value: Date | string | null | undefined): string | null =>
  value ? new Date(value).toISOString() : null;

/** `from`/`to` are the exact instants counted; `to` is exclusive. */
const period = (days: { start: string; end: string }, range: UsageRange) => ({
  ...days,
  timezone: range.timezone,
  from: range.start.toISOString(),
  to: range.end.toISOString(),
});

const tokens = (row: TokenTotals) => ({
  tokens: row.totalTokens,
  promptTokens: row.promptTokens,
  completionTokens: row.completionTokens,
  requests: row.eventCount,
});

function fail(res: Response, error: unknown, what: string): void {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    res.status(status).json({ error: (error as Error).message });
    return;
  }
  logger.error(`[bdren/admin] ${what} failed`, error);
  res.status(500).json({ error: `Failed to load ${what}` });
}

/**
 * Per member per day per service/task: requests, units and credits used (the allowance's unit, not
 * BdREN's provider cost). The tenant is `req.bdren.tenantId`; the range is capped at 93 days.
 * `models` and `members` are the token tables synapse-admin shows the institution admin.
 */
export interface UsageHandlers {
  daily: (req: AdminRequest, res: Response) => Promise<void>;
  models: (req: AdminRequest, res: Response) => Promise<void>;
  members: (req: AdminRequest, res: Response) => Promise<void>;
}

export function createUsageHandlers(report: UsageReportDeps): UsageHandlers {
  async function daily(req: AdminRequest, res: Response): Promise<void> {
    const { tenantId } = req.bdren!;
    const days = readDays(req, res);
    if (!days) {
      return;
    }
    const { start, end } = days;
    const rows = await runAsSystem(() =>
      (mongoose.models.UsageDaily as Model<IUsageDaily>).aggregate<Row>([
        { $match: { tenantId, day: { $gte: start, $lte: end }, billable: true } },
        {
          $group: {
            _id: { day: '$day', user: '$user', service: '$service', taskType: '$taskType' },
            requests: { $sum: '$requests' },
            units: { $sum: '$units' },
            credits: { $sum: { $multiply: ['$costUsd', CREDITS_PER_USD] } },
          },
        },
        { $sort: { '_id.day': 1, '_id.user': 1, '_id.service': 1 } },
        { $limit: MAX_ROWS + 1 },
      ]),
    );
    const truncated = rows.length > MAX_ROWS;
    const shown = rows.slice(0, MAX_ROWS);
    const userIds = [
      ...new Set(
        shown.map((r) => r._id.user?.toString()).filter((id): id is string => Boolean(id)),
      ),
    ];
    const users = userIds.length
      ? await runAsSystem(() =>
          (mongoose.models.User as Model<IUser>)
            .find({ tenantId, _id: { $in: userIds } })
            .select('openidId name email')
            .lean<LeanUser[]>()
            .exec(),
        )
      : [];
    const byId = new Map(users.map((u) => [u._id.toString(), u]));
    res.json({
      start,
      end,
      truncated,
      rows: shown.map((r) => {
        const user = r._id.user ? byId.get(r._id.user.toString()) : undefined;
        return {
          day: r._id.day,
          member: user
            ? {
                userId: String(user._id),
                subject: user.openidId ?? null,
                name: user.name,
                email: user.email,
              }
            : null,
          service: r._id.service,
          taskType: r._id.taskType ?? null,
          requests: r.requests,
          units: r.units,
          credits: Math.round(r.credits),
        };
      }),
    });
  }

  async function models(req: AdminRequest, res: Response): Promise<void> {
    const days = readDays(req, res);
    if (!days) {
      return;
    }
    try {
      const {
        range,
        models: rows,
        total,
      } = await report.byModel({
        tenantId: req.bdren!.tenantId,
        ...days,
      });
      const sum = rows.reduce((acc, row) => acc + row.totalTokens, 0);
      res.json({
        ...period(days, range),
        total: sum,
        truncated: total > rows.length,
        models: rows
          .map((row) => ({
            name: row.displayName ?? row.modelKey,
            ...tokens(row),
            members: row.memberCount,
            share: sum > 0 ? row.totalTokens / sum : 0,
            lastUsedAt: isoOrNull(row.lastUsedAt),
          }))
          .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name)),
      });
    } catch (error) {
      fail(res, error, 'model usage');
    }
  }

  async function members(req: AdminRequest, res: Response): Promise<void> {
    const days = readDays(req, res);
    if (!days) {
      return;
    }
    const { tenantId } = req.bdren!;
    try {
      const { range, members: rows, total } = await report.byMember({ tenantId, ...days });
      const users = rows.length
        ? await runAsSystem(() =>
            (mongoose.models.User as Model<IUser>)
              .find({ tenantId, _id: { $in: rows.map((row) => row.userId) } })
              .select('openidId')
              .lean<Pick<LeanUser, '_id' | 'openidId'>[]>()
              .exec(),
          )
        : [];
      const subjects = new Map(users.map((u) => [u._id.toString(), u.openidId ?? null]));
      res.json({
        ...period(days, range),
        truncated: total > rows.length,
        members: rows.map((row) => ({
          subject: subjects.get(row.userId) ?? null,
          name: row.name,
          email: row.email ?? null,
          ...tokens(row),
          lastUsedAt: isoOrNull(row.lastUsedAt),
        })),
      });
    } catch (error) {
      fail(res, error, 'member usage');
    }
  }

  return { daily, models, members };
}
