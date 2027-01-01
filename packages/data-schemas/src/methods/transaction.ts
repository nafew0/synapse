import { isBalanceRefillDue } from 'librechat-data-provider';
import type { AnyBulkWriteOperation, HydratedDocument, QueryFilter, Model, Types } from 'mongoose';
import type { TCustomConfig } from 'librechat-data-provider';
import type {
  BalanceReservationRequest,
  BalanceReservationRenewal,
  BalanceReservationTransfer,
  BalanceReservationRelease,
  BalanceReservationResult,
  IBalancePendingRefill,
  IBalanceReservation,
  IBalanceUpdate,
  IBalanceDebit,
  TransactionData,
  RemoteTransaction,
  RemoteCharges,
  IBalance,
} from '~/types';
import type { ITransaction, TransactionService } from '~/schema/transaction';
import { tenantSafeBulkWrite } from '~/utils/tenantBulkWrite';
import { inferProviderKey } from '~/utils/transactions';
import { getTenantId } from '~/config/tenantContext';
import { stampKey } from '~/schema/transaction';
import logger from '~/config/winston';

const cancelRate = 1.15;
const maxReservationAttempts = 10;
/** Every balance read resolves a user to their oldest record, so duplicate records stay inert */
const oldestFirst = { _id: 1 } as const;

/** MongoDB duplicate-key error code, raised when the ledger idempotency index
 * rejects a replayed usage write. */
const DUPLICATE_KEY_ERROR_CODE = 11000;

interface WriteErrorLike {
  index?: number;
  code?: number;
}

type MultiplierParams = {
  model?: string;
  valueKey?: string;
  tokenType?: 'prompt' | 'completion';
  inputTokenCount?: number;
  endpointTokenConfig?: Record<string, Record<string, number>>;
};

type NormalizeModelFn = (model: string, endpoint?: string) => string | undefined;

type CacheMultiplierParams = {
  cacheType?: 'write' | 'read' | 'write1h' | 'write12h';
  model?: string;
  endpointTokenConfig?: Record<string, Record<string, number>>;
  inputTokenCount?: number;
};

/** Fields read/written by the internal token value calculators */
interface InternalTxDoc {
  valueKey?: string;
  tokenType?: 'prompt' | 'completion' | 'credits';
  model?: string;
  endpointTokenConfig?: Record<string, Record<string, number>> | null;
  inputTokenCount?: number;
  rawAmount?: number;
  context?: string;
  rate?: number;
  tokenValue?: number;
  rateDetail?: Record<string, number>;
  inputTokens?: number;
  writeTokens?: number;
  /** Subset of `writeTokens` written to the 1-hour cache */
  write1hTokens?: number;
  /** Subset of `writeTokens` written to the 12-hour cache */
  write12hTokens?: number;
  readTokens?: number;
}

/** Same rate as the usage packages: one credit is one millionth of a dollar. */
const OCR_CREDITS_PER_USD = 1_000_000;

export interface OcrTransactionData {
  user: string | Types.ObjectId;
  tenantId?: string;
  fileId: string;
  pages: number;
  contentHash: string;
  profile: string;
  pricePerPageUsd: number;
  /** What the vision model's calls on this read cost, added to the page price. */
  visionCostUsd?: number;
  now?: Date;
}

/** Input data for creating a transaction */
export interface TxData {
  user: string | Types.ObjectId;
  conversationId?: string;
  messageId?: string;
  model?: string;
  modelKey?: string;
  providerKey?: string;
  providerModelId?: string;
  context?: string;
  usageKind?: string;
  usageUnit?: 'tokens' | 'images' | 'seconds' | 'operations';
  service?: TransactionService;
  billable?: boolean;
  requestKey?: string;
  tokenType?: 'prompt' | 'completion' | 'credits';
  rawAmount?: number;
  valueKey?: string;
  endpointTokenConfig?: Record<string, Record<string, number>> | null;
  inputTokenCount?: number;
  inputTokens?: number;
  writeTokens?: number;
  /** Subset of `writeTokens` written to the 1-hour cache */
  write1hTokens?: number;
  /** Subset of `writeTokens` written to the 12-hour cache */
  write12hTokens?: number;
  readTokens?: number;
  /**
   * Institution tenant this usage belongs to. When provided, it is written
   * explicitly onto the ledger row instead of relying on ambient
   * AsyncLocalStorage context, so usage recorded outside the request scope
   * (workers, event handlers, deferred writes) still attributes correctly
   * (P1-3).
   */
  tenantId?: string;
  requireTenant?: boolean;
  /** `null` when the caller resolved no balance config: the same as none. */
  balance?: Partial<TCustomConfig['balance']> | null;
  transactions?: { enabled?: boolean };
}

/** One group of transactions sharing an idempotency natural key more than
 * once — used to audit for historical duplicates before enabling the unique
 * ledger index (P1-3). */
export interface DuplicateRequestKeyGroup {
  tenantId: string | null;
  requestKey: string;
  tokenType: string;
  valueKey: string | null;
  count: number;
  ids: string[];
}

/** Return value from a successful transaction that also updates the balance */
export interface TransactionResult {
  rate: number;
  user: string;
  balance: number;
  prompt?: number;
  completion?: number;
  credits?: number;
}

export interface ChargeDeps {
  /** How charges are written in a process that may not write them. Undefined where this one does. */
  getRemoteCharges?: () => RemoteCharges | undefined;
}

/** Most debits remembered per balance; about 120 KB. More only fit once earlier ones have expired. */
const MAX_APPLIED_DEBITS = 2_000;

/**
 * The part of a write that remembers a debit. Expired ones are removed from the front, in the same
 * write, and only while the list is still the one that was read: a position says nothing about a
 * list that another debit changed. `prune` is false after such a conflict, so that debits which
 * arrive together do not wait for each other; a later one removes them.
 */
function debitNote(debit: IBalanceDebit, known: IBalanceDebit[], prune: boolean) {
  const now = Date.now();
  const live = known.findIndex(({ until }) => until.getTime() > now);
  const expired = live === -1 ? known.length : live;
  const removing = prune && expired > 0;
  const kept = removing ? known.length - expired + 1 : MAX_APPLIED_DEBITS;
  return {
    guard: {
      'appliedDebits.id': { $ne: debit.id },
      ...(removing && {
        appliedDebits: { $size: known.length },
        'appliedDebits.0.id': known[0].id,
      }),
    },
    update: {
      $push: {
        appliedDebits: { $each: [debit], $slice: -Math.min(kept, MAX_APPLIED_DEBITS) },
      },
    },
  };
}

function initialDebitBalance(balance: TxData['balance']): IBalanceUpdate | undefined {
  if (!balance?.enabled || balance.startBalance == null) {
    return;
  }
  const grantedAt = new Date();
  return {
    tokenCredits: balance.startBalance,
    allotment: balance.startBalance,
    allottedAt: grantedAt,
    lastRefill: grantedAt,
    autoRefillEnabled: balance.autoRefillEnabled ?? false,
    refillAmount: balance.refillAmount,
    refillMode: balance.refillMode ?? 'add',
    refillIntervalValue: balance.refillIntervalValue,
    refillIntervalUnit: balance.refillIntervalUnit,
    refillAnchor: balance.refillAnchor ?? null,
  };
}

/** The guard on `tokenCredits` and the matching update that apply `delta` without going below zero */
function balanceWrite(
  credits: number | null | undefined,
  delta: number,
  setValues: Omit<IBalanceUpdate, 'tokenCredits'> = {},
) {
  if (credits == null) {
    return { guard: null, update: { $set: { ...setValues, tokenCredits: Math.max(0, delta) } } };
  }
  if (credits >= -delta) {
    return {
      guard: { $gte: -delta },
      update: {
        $inc: { tokenCredits: delta },
        /** Some engines reject an empty `$set` */
        ...(Object.keys(setValues).length > 0 && { $set: setValues }),
      },
    };
  }
  return { guard: { $lt: -delta }, update: { $set: { ...setValues, tokenCredits: 0 } } };
}

export function createTransactionMethods(
  mongoose: typeof import('mongoose'),
  txMethods: {
    getMultiplier: (params: MultiplierParams) => number;
    getCacheMultiplier: (params: CacheMultiplierParams) => number | null;
    matchModelName?: NormalizeModelFn;
  },
  { getRemoteCharges }: ChargeDeps = {},
): {
  updateBalance: ({
    user,
    incrementValue,
    setValues,
    balanceConfig,
    debit,
  }: {
    user: string;
    incrementValue: number;
    setValues?: Omit<IBalanceUpdate, 'tokenCredits'>;
    balanceConfig?: TxData['balance'];
    debit?: IBalanceDebit;
  }) => Promise<Pick<IBalance, 'tokenCredits'>>;
  bulkInsertTransactions: (docs: TransactionData[]) => Promise<{ insertedIndexes: number[] }>;
  findBalanceByUser: (
    user: string,
    options?: { includeReservedCredits?: boolean; applyReset?: boolean },
  ) => Promise<IBalance | null>;
  initializeNullBalance: (
    user: string,
    input: { tokenCredits: number; sync?: IBalanceUpdate },
  ) => Promise<IBalance | null>;
  upsertBalanceFields: (
    user: string,
    fields: IBalanceUpdate,
    insertOnly?: IBalanceUpdate,
  ) => Promise<IBalance | null>;
  getTransactions: (filter: QueryFilter<ITransaction>) => Promise<ITransaction[]>;
  deleteTransactions: (
    filter: QueryFilter<ITransaction>,
  ) => Promise<import('mongodb').DeleteResult>;
  deleteBalancesForUser: (userId: string) => Promise<import('mongodb').DeleteResult>;
  deleteBalances: (filter: QueryFilter<IBalance>) => Promise<import('mongodb').DeleteResult>;
  createOcrTransaction: (data: OcrTransactionData) => Promise<void>;
  createTransaction: (_txData: TxData) => Promise<TransactionResult | undefined>;
  reserveBalance: (request: BalanceReservationRequest) => Promise<BalanceReservationResult | null>;
  renewBalanceReservation: (params: BalanceReservationRenewal) => Promise<void>;
  takeBalanceReservation: (params: BalanceReservationTransfer) => Promise<boolean>;
  releaseBalanceReservation: (params: BalanceReservationRelease) => Promise<void>;
  createStructuredTransaction: (_txData: TxData) => Promise<TransactionResult | undefined>;
  reportDuplicateRequestKeys: (
    filter?: QueryFilter<ITransaction>,
  ) => Promise<DuplicateRequestKeyGroup[]>;
} {
  function normalizeUsageMetadata(txData: TxData): Partial<TxData> {
    const rawModel =
      typeof txData.model === 'string' && txData.model.trim() ? txData.model.trim() : undefined;
    const providerKey = inferProviderKey(rawModel, txData.providerKey);
    const providerModelId =
      typeof txData.providerModelId === 'string' && txData.providerModelId.trim()
        ? txData.providerModelId.trim()
        : rawModel;
    const modelCandidate =
      providerKey && rawModel?.startsWith(`${providerKey}/`)
        ? rawModel.slice(providerKey.length + 1)
        : rawModel;
    const modelKey =
      (modelCandidate && txMethods.matchModelName?.(modelCandidate)) ||
      (rawModel && txMethods.matchModelName?.(rawModel)) ||
      modelCandidate ||
      rawModel;
    const usageKind =
      typeof txData.usageKind === 'string' && txData.usageKind.trim()
        ? txData.usageKind.trim()
        : txData.context;
    const usageUnit = txData.usageUnit ?? 'tokens';
    /**
     * The requestKey is the idempotency key for the ledger (P1-3). An explicit
     * key supplied by the caller (e.g. the agents path, which includes a
     * per-call sequence) is trusted as unique-per-event. Otherwise a key is
     * derived ONLY when both conversationId and messageId are present, so it is
     * stable across retries of the same message yet still distinct per message.
     * When messageId is absent the key is intentionally left undefined: a
     * coarser conversation-level key would collapse genuinely distinct usage
     * events and must never gate the unique index.
     */
    const explicitRequestKey =
      typeof txData.requestKey === 'string' && txData.requestKey.trim()
        ? txData.requestKey.trim()
        : undefined;
    const derivedRequestKey =
      txData.conversationId && txData.messageId
        ? [txData.conversationId, txData.messageId, usageKind, providerKey, modelKey]
            .filter(Boolean)
            .join(':')
        : undefined;
    const requestKey = explicitRequestKey ?? derivedRequestKey;

    const isModelRow = txData.tokenType === 'prompt' || txData.tokenType === 'completion';
    const service = txData.service ?? (isModelRow ? 'openrouter' : undefined);

    return {
      providerKey,
      providerModelId,
      modelKey,
      usageKind,
      usageUnit,
      requestKey,
      ...(service ? { service } : {}),
    };
  }

  function calculateTokenValue(txn: InternalTxDoc) {
    const { valueKey, tokenType, model, endpointTokenConfig, inputTokenCount } = txn;
    const multiplier = Math.abs(
      txMethods.getMultiplier({
        valueKey,
        tokenType: tokenType as 'prompt' | 'completion' | undefined,
        model,
        endpointTokenConfig: endpointTokenConfig ?? undefined,
        inputTokenCount,
      }),
    );
    txn.rate = multiplier;
    txn.tokenValue = (txn.rawAmount ?? 0) * multiplier;
    if (txn.context && txn.tokenType === 'completion' && txn.context === 'incomplete') {
      txn.tokenValue = Math.ceil((txn.tokenValue ?? 0) * cancelRate);
      txn.rate = (txn.rate ?? 0) * cancelRate;
    }
  }

  /** Calculate token value for structured tokens */
  function calculateStructuredTokenValue(txn: InternalTxDoc) {
    if (!txn.tokenType) {
      txn.tokenValue = txn.rawAmount;
      return;
    }

    const { model, endpointTokenConfig, inputTokenCount } = txn;
    const etConfig = endpointTokenConfig ?? undefined;

    if (txn.tokenType === 'prompt') {
      const inputMultiplier = txMethods.getMultiplier({
        tokenType: 'prompt',
        model,
        endpointTokenConfig: etConfig,
        inputTokenCount,
      });
      const writeMultiplier =
        txMethods.getCacheMultiplier({
          cacheType: 'write',
          model,
          endpointTokenConfig: etConfig,
          inputTokenCount,
        }) ?? inputMultiplier;
      const readMultiplier =
        txMethods.getCacheMultiplier({
          cacheType: 'read',
          model,
          endpointTokenConfig: etConfig,
          inputTokenCount,
        }) ?? inputMultiplier;

      const inputAbs = Math.abs(txn.inputTokens ?? 0);
      const writeAbs = Math.abs(txn.writeTokens ?? 0);
      const write1hAbs = Math.min(Math.abs(txn.write1hTokens ?? 0), writeAbs);
      const write12hAbs = Math.min(Math.abs(txn.write12hTokens ?? 0), writeAbs - write1hAbs);
      const readAbs = Math.abs(txn.readTokens ?? 0);
      const write1hMultiplier =
        write1hAbs > 0
          ? (txMethods.getCacheMultiplier({
              cacheType: 'write1h',
              model,
              endpointTokenConfig: etConfig,
              inputTokenCount,
            }) ?? writeMultiplier)
          : writeMultiplier;

      /** Missing TTL pricing retains the existing write/input fallback. */
      const write12hMultiplier =
        write12hAbs > 0
          ? (txMethods.getCacheMultiplier({
              cacheType: 'write12h',
              model,
              endpointTokenConfig: etConfig,
              inputTokenCount,
            }) ?? writeMultiplier)
          : writeMultiplier;

      txn.rateDetail = {
        input: inputMultiplier,
        write: writeMultiplier,
        read: readMultiplier,
        ...(write1hAbs > 0 && { write1h: write1hMultiplier }),
        ...(write12hAbs > 0 && { write12h: write12hMultiplier }),
      };

      const totalPromptTokens = inputAbs + writeAbs + readAbs;
      const promptValue =
        inputAbs * Math.abs(inputMultiplier) +
        (writeAbs - write1hAbs - write12hAbs) * Math.abs(writeMultiplier) +
        write1hAbs * Math.abs(write1hMultiplier) +
        write12hAbs * Math.abs(write12hMultiplier) +
        readAbs * Math.abs(readMultiplier);

      txn.rate =
        totalPromptTokens > 0 ? promptValue / totalPromptTokens : Math.abs(inputMultiplier);

      txn.tokenValue = -(
        inputAbs * inputMultiplier +
        (writeAbs - write1hAbs - write12hAbs) * writeMultiplier +
        write1hAbs * write1hMultiplier +
        write12hAbs * write12hMultiplier +
        readAbs * readMultiplier
      );

      txn.rawAmount = -totalPromptTokens;
    } else if (txn.tokenType === 'completion') {
      const multiplier = txMethods.getMultiplier({
        tokenType: txn.tokenType,
        model,
        endpointTokenConfig: etConfig,
        inputTokenCount,
      });
      txn.rate = Math.abs(multiplier);
      txn.tokenValue = -Math.abs(txn.rawAmount ?? 0) * multiplier;
      txn.rawAmount = -Math.abs(txn.rawAmount ?? 0);
    }

    if (txn.context && txn.tokenType === 'completion' && txn.context === 'incomplete') {
      txn.tokenValue = Math.ceil((txn.tokenValue ?? 0) * cancelRate);
      txn.rate = (txn.rate ?? 0) * cancelRate;
      if (txn.rateDetail) {
        txn.rateDetail = Object.fromEntries(
          Object.entries(txn.rateDetail).map(([k, v]) => [k, v * cancelRate]),
        );
      }
    }
  }

  /**
   * Applies `incrementValue` to a user's balance, which never goes below zero.
   *
   * The write is guarded on whether the balance covers the cost, not on the exact value read: it
   * increments while the balance covers it and sets zero while it does not. Concurrent updates
   * therefore all commit, and only one that moves the balance across the cost between the read and
   * the write makes the attempt repeat. Plain operators keep it portable to engines without
   * pipeline updates. Always returns an IBalance or throws after exhausting retries.
   *
   * With a `debit` the same write notes its id and matches only while it is not there, so that
   * a debit whose answer was lost can be sent again until then and is applied once.
   */
  async function updateBalance({
    user,
    incrementValue,
    setValues,
    balanceConfig,
    debit,
  }: {
    user: string;
    incrementValue: number;
    setValues?: Omit<IBalanceUpdate, 'tokenCredits'>;
    balanceConfig?: TxData['balance'];
    debit?: IBalanceDebit;
  }): Promise<Pick<IBalance, 'tokenCredits'>> {
    const remote = getRemoteCharges?.();
    if (remote) return { tokenCredits: await remote.debit(user, -incrementValue) };
    const Balance = mongoose.models.Balance as Model<IBalance>;
    const maxRetries = 10;
    let delay = 50;
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const record = await Balance.findOne({ user })
          .sort(oldestFirst)
          .select(debit ? '+appliedDebits' : '')
          .lean<IBalance & { _id: Types.ObjectId }>();
        if (!record) {
          await upsertBalanceRecord(
            user,
            {},
            initialDebitBalance(balanceConfig) ?? { tokenCredits: 0 },
          );
          continue;
        }

        const known = record.appliedDebits ?? [];
        if (debit && known.some(({ id }) => id === debit.id)) return record;

        const { guard, update } = balanceWrite(record.tokenCredits, incrementValue, setValues);
        const note = debit && debitNote(debit, known, attempt === 1);
        const updated = await Balance.findOneAndUpdate(
          { _id: record._id, tokenCredits: guard, ...note?.guard },
          { ...update, ...note?.update },
          { returnDocument: 'after' },
        ).lean<IBalance & { _id: Types.ObjectId }>();
        if (updated) {
          return updated;
        }
        lastError = new Error(`Concurrency conflict for user ${user} on attempt ${attempt}.`);
      } catch (error) {
        logger.error(`[updateBalance] Error during attempt ${attempt} for user ${user}:`, error);
        lastError = error instanceof Error ? error : new Error(String(error));
      }

      if (attempt < maxRetries) {
        const jitter = Math.random() * delay * 0.5;
        await new Promise((resolve) => setTimeout(resolve, delay + jitter));
        delay = Math.min(delay * 2, 2000);
      }
    }

    logger.error(
      `[updateBalance] Balance change of ${incrementValue} credits was not applied for user ${user} after ${maxRetries} attempts.`,
    );
    throw (
      lastError ??
      new Error(
        `Failed to update balance for user ${user} after maximum retries due to persistent conflicts.`,
      )
    );
  }

  function isDuplicateKeyError(error: unknown): boolean {
    return error instanceof Error && 'code' in error && (error as { code: number }).code === 11000;
  }

  /**
   * Records the ledger transaction of an applied auto-refill, then clears its marker. The
   * transaction id is fixed when the refill is applied, so replaying a marker left by a failed or
   * interrupted attempt records the transaction at most once.
   */
  async function settleAutoRefill(
    balanceId: Types.ObjectId,
    user: Types.ObjectId,
    { transactionId, rawAmount, context }: IBalancePendingRefill,
  ): Promise<boolean> {
    try {
      const Transaction = mongoose.models.Transaction;
      const refill: TxData = {
        user,
        tokenType: 'credits',
        context: context ?? 'autoRefill',
        rawAmount,
      };
      const transaction = new Transaction({
        _id: transactionId,
        ...refill,
        ...normalizeUsageMetadata(refill),
      });
      calculateTokenValue(transaction);
      await transaction.save();
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        logger.error('[Balance.reserve] Failed to record auto-refill transaction', error);
        return false;
      }
    }

    try {
      const Balance = mongoose.models.Balance as Model<IBalance>;
      await Balance.updateOne(
        { _id: balanceId, 'pendingRefill.transactionId': transactionId },
        { $unset: { pendingRefill: 1 } },
      );
      return true;
    } catch (error) {
      logger.error('[Balance.reserve] Failed to clear recorded auto-refill', error);
      return false;
    }
  }

  /**
   * Applies a due auto-refill with a write fenced on every value the refill decision read, and
   * leaves a ledger marker in that same write. Returns false when the fence missed.
   */
  async function applyAutoRefill(
    record: IBalance & { _id: Types.ObjectId },
    now: Date,
  ): Promise<boolean> {
    const Balance = mongoose.models.Balance as Model<IBalance>;
    const reset = record.refillMode === 'reset';
    const credits = reset
      ? record.refillAmount
      : Math.max(0, (record.tokenCredits ?? 0) + record.refillAmount);
    const pendingRefill: IBalancePendingRefill = {
      transactionId: new mongoose.Types.ObjectId(),
      rawAmount: reset ? credits - (record.tokenCredits ?? 0) : record.refillAmount,
      ...(reset ? { context: 'balanceReset' as const } : {}),
    };
    const result = await Balance.updateOne(
      {
        _id: record._id,
        tokenCredits: record.tokenCredits ?? null,
        reservedCredits: record.reservedCredits ?? null,
        lastRefill: record.lastRefill ?? null,
        pendingRefill: null,
        autoRefillEnabled: record.autoRefillEnabled,
        refillAmount: record.refillAmount,
        refillMode: record.refillMode ?? null,
        refillIntervalValue: record.refillIntervalValue ?? null,
        refillIntervalUnit: record.refillIntervalUnit ?? null,
        refillAnchor: record.refillAnchor ?? null,
      },
      {
        $set: {
          tokenCredits: credits,
          lastRefill: now,
          allotment: record.refillAmount,
          allottedAt: now,
          pendingRefill,
        },
      },
    );
    if (result.matchedCount !== 1) {
      return false;
    }
    logger.debug('[Balance.reserve] Auto-refill applied', {
      user: record.user,
      rawAmount: record.refillAmount,
    });
    await settleAutoRefill(record._id, record.user, pendingRefill);
    return true;
  }

  /**
   * Removes reservations and their credits from the running total, one atomic update per
   * reservation sent as a single bulk write, so each is removed only while it is still held at the
   * amount read and the rest proceed when one has changed. With `expiredBy`, a reservation is
   * removed only while it is still expired at that instant, so one renewed after it was read
   * survives.
   */
  async function removeReservations(
    filter: QueryFilter<IBalance>,
    reservations: Array<Pick<IBalanceReservation, 'id' | 'amount'>>,
    expiredBy?: Date,
  ): Promise<void> {
    const Balance = mongoose.models.Balance as Model<IBalance>;
    const expiry = expiredBy ? { expiresAt: { $lte: expiredBy } } : {};
    const removals: AnyBulkWriteOperation<IBalance>[] = reservations.map(({ id, amount }) => ({
      updateOne: {
        filter: { ...filter, reservations: { $elemMatch: { id, amount, ...expiry } } },
        update: { $pull: { reservations: { id } }, $inc: { reservedCredits: -amount } },
      },
    }));
    await tenantSafeBulkWrite(Balance, removals as AnyBulkWriteOperation[], { ordered: false });
  }

  /**
   * Applies `fields` to the user's balance record, creating the record when the user has none.
   * A created record is keyed by the user id, so creators racing on a missing record converge on
   * one document instead of each inserting their own; `insertOnly` applies only on creation.
   */
  async function upsertBalanceRecord(
    user: string,
    fields: IBalanceUpdate,
    insertOnly: IBalanceUpdate = {},
  ): Promise<IBalance | null> {
    const Balance = mongoose.models.Balance as Model<IBalance>;
    const { user: _fieldsUser, ...set } = fields;
    const setOnInsert = Object.fromEntries(
      Object.entries(insertOnly).filter(([key]) => key !== 'user' && !(key in set)),
    );
    const updatesExisting = Object.keys(set).length > 0;

    const existing = updatesExisting
      ? await Balance.findOneAndUpdate(
          { user },
          { $set: set },
          { returnDocument: 'after', sort: oldestFirst },
        ).lean<IBalance>()
      : await Balance.findOne({ user })
          .sort(oldestFirst)
          .lean<IBalance & { _id: Types.ObjectId }>();
    if (existing) {
      return existing;
    }

    const create = () =>
      Balance.findOneAndUpdate(
        { _id: user },
        { ...(updatesExisting ? { $set: set } : {}), $setOnInsert: { ...setOnInsert, user } },
        { upsert: true, returnDocument: 'after' },
      ).lean<IBalance & { _id: Types.ObjectId }>();
    try {
      return await create();
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
      return create();
    }
  }

  /**
   * Admits one request against the credits that in-flight requests have not reserved, and holds
   * its amount until released or expired.
   *
   * Admission is one conditional `$push`/`$inc`: it matches only while `tokenCredits` is at least
   * the value read and `reservedCredits` still leaves room for the amount, so concurrent
   * admissions of a funded balance all commit, and an admission that lost the credits re-reads.
   * A due auto-refill is applied first by its own fenced write, at most once per admission, so a
   * refill interval that is due again the instant it is applied still refills once. Reset mode
   * replaces the allowance whenever due, even before exhaustion, while retaining reservations.
   * Returns null
   * when the user has no balance record and no `initialBalance` was given.
   */
  async function reserveBalance({
    user,
    reservationId,
    amount,
    expiresAt,
    initialBalance,
    refillPolicy,
  }: BalanceReservationRequest): Promise<BalanceReservationResult | null> {
    const remote = getRemoteCharges?.();
    if (remote) return remote.reserve({ user, reservationId, amount, expiresAt });
    const Balance = mongoose.models.Balance as Model<IBalance>;
    let delay = 10;
    let refilled = false;

    for (let attempt = 1; attempt <= maxReservationAttempts; attempt++) {
      const record = await Balance.findOne({ user })
        .sort(oldestFirst)
        .select('+reservations +reservedCredits +pendingRefill')
        .lean<IBalance & { _id: Types.ObjectId }>();
      if (!record) {
        if (!initialBalance) {
          return null;
        }
        await upsertBalanceRecord(user, {}, initialBalance);
        continue;
      }

      if (
        refillPolicy != null &&
        (record.autoRefillEnabled !== refillPolicy.autoRefillEnabled ||
          (refillPolicy.autoRefillEnabled === true &&
            ((record.refillMode ?? 'add') !== (refillPolicy.refillMode ?? 'add') ||
              record.refillAmount !== refillPolicy.refillAmount ||
              record.refillIntervalValue !== refillPolicy.refillIntervalValue ||
              record.refillIntervalUnit !== refillPolicy.refillIntervalUnit ||
              (record.refillAnchor ?? null) !== (refillPolicy.refillAnchor ?? null))))
      ) {
        await upsertBalanceRecord(user, refillPolicy);
        continue;
      }

      const now = new Date();
      const refillSettled =
        record.pendingRefill == null ||
        (await settleAutoRefill(record._id, record.user, record.pendingRefill));

      const expired = (record.reservations ?? []).filter(
        (reservation) => reservation.expiresAt <= now,
      );
      if (expired.length > 0) {
        await removeReservations({ _id: record._id }, expired, now);
        continue;
      }

      const credits = record.tokenCredits ?? 0;
      const balance = credits - (record.reservedCredits ?? 0);
      /** Held by an earlier try whose answer was lost. */
      const earlier = record.reservations?.find(({ id }) => id === reservationId);
      if (earlier) return { reserved: true, balance: balance + earlier.amount };
      if (
        refillSettled &&
        !refilled &&
        (record.refillMode === 'reset' || balance - amount <= 0) &&
        isBalanceRefillDue(record, now)
      ) {
        refilled = await applyAutoRefill(record, now);
        continue;
      }

      const reserved = balance >= amount;
      if (!reserved || !(amount > 0)) {
        return { reserved, balance };
      }

      const held = Math.ceil(amount);
      let result: Awaited<ReturnType<typeof Balance.updateOne>>;
      try {
        result = await Balance.updateOne(
          {
            _id: record._id,
            tokenCredits: { $gte: credits },
            'reservations.id': { $ne: reservationId },
            $or: [
              { reservedCredits: { $lte: credits - amount } },
              { reservedCredits: { $exists: false } },
            ],
          },
          {
            $push: { reservations: { id: reservationId, amount: held, expiresAt } },
            $inc: { reservedCredits: held },
          },
        );
      } catch (error) {
        /** The write may have committed before its acknowledgement was lost; the caller never
         * receives a handle to release it, so remove it here rather than leave it to expire. */
        await removeReservations({ _id: record._id }, [{ id: reservationId, amount: held }]).catch(
          (cleanupError) => {
            logger.error('[Balance.reserve] Failed to remove an unacknowledged reservation', {
              user,
              error: cleanupError,
            });
          },
        );
        throw error;
      }
      if (result.matchedCount === 1) {
        return { reserved, balance };
      }

      if (attempt < maxReservationAttempts) {
        await new Promise((resolve) => setTimeout(resolve, delay + Math.random() * delay));
        delay = Math.min(delay * 2, 500);
      }
    }

    throw new Error(`Balance reservation for user ${user} exceeded its retry bound.`);
  }

  /** Extends an in-flight reservation's expiry; a reservation already released or pruned stays gone. */
  async function renewBalanceReservation({
    user,
    reservationId,
    expiresAt,
  }: BalanceReservationRenewal): Promise<void> {
    const remote = getRemoteCharges?.();
    if (remote) return remote.renew({ user, reservationId, expiresAt });
    const Balance = mongoose.models.Balance as Model<IBalance>;
    await Balance.updateOne(
      { user, 'reservations.id': reservationId },
      { $set: { 'reservations.$[held].expiresAt': expiresAt } },
      { arrayFilters: [{ 'held.id': reservationId }] },
    );
  }

  /**
   * Gives an in-flight reservation to another holder, under a new id and expiry. Resolves to
   * `false` when it was released, pruned or taken over before.
   */
  async function takeBalanceReservation({
    user,
    reservationId,
    nextId,
    expiresAt,
  }: BalanceReservationTransfer): Promise<boolean> {
    const remote = getRemoteCharges?.();
    if (remote) return remote.take({ user, reservationId, nextId, expiresAt });
    const Balance = mongoose.models.Balance as Model<IBalance>;
    const { matchedCount } = await Balance.updateOne(
      { user, 'reservations.id': reservationId },
      { $set: { 'reservations.$[held].id': nextId, 'reservations.$[held].expiresAt': expiresAt } },
      { arrayFilters: [{ 'held.id': reservationId }] },
    );
    if (matchedCount === 1) return true;
    /** Taken by an earlier try whose answer was lost. */
    return (await Balance.exists({ user, 'reservations.id': nextId })) != null;
  }

  /** Releases an in-flight reservation; releasing an unknown or already pruned id is a no-op. */
  async function releaseBalanceReservation({
    user,
    reservationId,
    amount,
  }: BalanceReservationRelease): Promise<void> {
    if (!(amount > 0)) {
      return;
    }
    const remote = getRemoteCharges?.();
    if (remote) return remote.release({ user, reservationId, amount });
    await removeReservations({ user }, [{ id: reservationId, amount: Math.ceil(amount) }]);
  }

  /**
   * The run's key is noted here, because only this process has the run's context. Each row gets
   * its id here as well, so that sending it again records nothing twice.
   */
  async function recordRemotely(
    remote: RemoteCharges,
    user: string,
    docs: RemoteTransaction[],
  ): Promise<void> {
    const stamped = docs.map((doc) => ({
      ...doc,
      _id: String(doc._id ?? new mongoose.Types.ObjectId()),
    }));
    stamped.forEach(stampKey);
    await remote.record(user, stamped);
  }

  /** Writes one computed transaction. */
  async function record(transaction: HydratedDocument<ITransaction>): Promise<void> {
    const remote = getRemoteCharges?.();
    if (!remote) {
      await transaction.save();
      return;
    }
    const { user, _id, ...doc } = transaction.toObject();
    await recordRemotely(remote, String(user), [{ ...doc, _id: String(_id) }]);
  }

  /**
   * Persists a freshly-computed transaction exactly once (P1-3). A replayed
   * usage write carries the same `requestKey` natural key and is rejected by
   * the idempotency index; that replay is treated as a no-op so the balance is
   * never charged twice. `tenantId` rides along on the document (explicit from
   * `TxData` or injected from async context by the isolation plugin's
   * pre-save hook); a keyed usage write with no resolvable tenant is surfaced
   * as a warning rather than silently attributed to the null tenant.
   */
  async function persistTransactionOnce(
    transaction: HydratedDocument<ITransaction>,
    requireTenant = false,
  ): Promise<{ inserted: boolean }> {
    const tenantId = transaction.tenantId ?? getTenantId();
    if (!tenantId && requireTenant) {
      throw new Error(
        '[Transaction] Billable usage requires an explicit or request-scoped tenantId',
      );
    }
    if (tenantId) {
      transaction.tenantId = tenantId;
    }

    const missingFields = tenantId
      ? [
          !transaction.user && 'user',
          !transaction.providerKey && 'providerKey',
          !transaction.modelKey && 'modelKey',
          !transaction.requestKey && 'requestKey',
        ].filter(Boolean)
      : [];
    if (missingFields.length > 0) {
      throw new Error(
        `[Transaction] Billable tenant usage is missing required metadata: ${missingFields.join(', ')}`,
      );
    }

    try {
      await record(transaction);
      return { inserted: true };
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        logger.debug('[Transaction] duplicate usage write ignored (idempotent replay)', {
          requestKey: transaction.requestKey,
        });
        return { inserted: false };
      }
      throw error;
    }
  }

  /** Balance snapshot returned for an idempotent replay, where no charge is
   * applied because the original write already settled it. */
  async function unchargedResult(transaction: ITransaction): Promise<TransactionResult> {
    const userId = transaction.user.toString();
    const current = await findBalanceByUser(userId);
    return {
      rate: transaction.rate as number,
      user: userId,
      balance: current?.tokenCredits ?? 0,
      [transaction.tokenType as string]: 0,
    } as TransactionResult;
  }

  /**
   * Creates a transaction and updates the balance.
   */
  async function createTransaction(_txData: TxData): Promise<TransactionResult | undefined> {
    const { balance, transactions, requireTenant, ...txData } = _txData;
    if (txData.rawAmount != null && isNaN(txData.rawAmount)) {
      return;
    }

    if (transactions?.enabled === false && !(txData.tenantId ?? getTenantId())) {
      return;
    }

    const Transaction = mongoose.models.Transaction;
    const transaction = new Transaction({ ...txData, ...normalizeUsageMetadata(txData) });
    transaction.endpointTokenConfig = txData.endpointTokenConfig;
    transaction.inputTokenCount = txData.inputTokenCount;
    calculateTokenValue(transaction);

    const { inserted } = await persistTransactionOnce(transaction, requireTenant);
    if (!balance?.enabled) {
      return;
    }
    if (!inserted) {
      return await unchargedResult(transaction);
    }

    const incrementValue = transaction.tokenValue as number;
    const balanceResponse = await updateBalance({
      user: transaction.user as string,
      incrementValue,
      balanceConfig: transaction.tokenType === 'credits' ? undefined : balance,
    });

    return {
      rate: transaction.rate as number,
      user: transaction.user.toString() as string,
      balance: balanceResponse.tokenCredits,
      [transaction.tokenType as string]: incrementValue,
    } as TransactionResult;
  }

  /**
   * Creates a structured transaction and updates the balance.
   */
  async function createStructuredTransaction(
    _txData: TxData,
  ): Promise<TransactionResult | undefined> {
    const { balance, transactions, requireTenant, ...txData } = _txData;
    if (transactions?.enabled === false && !(txData.tenantId ?? getTenantId())) {
      return;
    }

    const Transaction = mongoose.models.Transaction;
    const transaction = new Transaction({ ...txData, ...normalizeUsageMetadata(txData) });
    transaction.endpointTokenConfig = txData.endpointTokenConfig;
    transaction.inputTokenCount = txData.inputTokenCount;
    transaction.write1hTokens = txData.write1hTokens;
    transaction.write12hTokens = txData.write12hTokens;

    calculateStructuredTokenValue(transaction);

    const { inserted } = await persistTransactionOnce(transaction, requireTenant);

    if (!balance?.enabled) {
      return;
    }
    if (!inserted) {
      return await unchargedResult(transaction);
    }

    const incrementValue = transaction.tokenValue as number;

    const balanceResponse = await updateBalance({
      user: transaction.user as string,
      incrementValue,
      balanceConfig: transaction.tokenType === 'credits' ? undefined : balance,
    });

    return {
      rate: transaction.rate as number,
      user: transaction.user.toString() as string,
      balance: balanceResponse.tokenCredits,
      [transaction.tokenType as string]: incrementValue,
    } as TransactionResult;
  }

  /**
   * Queries and retrieves transactions based on a given filter.
   */
  async function getTransactions(filter: QueryFilter<ITransaction>): Promise<ITransaction[]> {
    try {
      const Transaction = mongoose.models.Transaction;
      return await Transaction.find(filter).lean<ITransaction[]>();
    } catch (error) {
      logger.error('Error querying transactions:', error);
      throw error;
    }
  }

  /**
   * Reports keyed transactions that already share an idempotency natural key
   * more than once (P1-3). Run this before building the unique ledger index on
   * an existing deployment: a non-empty result means historical duplicates
   * must be reconciled first, or the unique index build will fail.
   */
  async function reportDuplicateRequestKeys(
    filter: QueryFilter<ITransaction> = {},
  ): Promise<DuplicateRequestKeyGroup[]> {
    const Transaction = mongoose.models.Transaction;
    const groups = await Transaction.aggregate([
      { $match: { ...filter, requestKey: { $type: 'string' } } },
      {
        $group: {
          _id: {
            tenantId: '$tenantId',
            requestKey: '$requestKey',
            tokenType: '$tokenType',
            valueKey: '$valueKey',
          },
          count: { $sum: 1 },
          ids: { $push: '$_id' },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $sort: { count: -1 } },
    ]);

    return groups.map((group) => ({
      tenantId: group._id.tenantId ?? null,
      requestKey: group._id.requestKey,
      tokenType: group._id.tokenType,
      valueKey: group._id.valueKey ?? null,
      count: group.count,
      ids: group.ids.map((id: Types.ObjectId) => id.toString()),
    }));
  }

  /**
   * Retrieves a user's balance record. With `includeReservedCredits`, `reservedCredits` is the
   * total of the reservations that have not expired, so a reservation left by a crashed request
   * stops counting at its expiry even before a reservation write prunes it. A due reset is
   * applied before returning the reading; inactive periods do not accumulate allowances.
   */
  async function findBalanceByUser(
    user: string,
    options?: { includeReservedCredits?: boolean; applyReset?: boolean },
  ): Promise<IBalance | null> {
    const Balance = mongoose.models.Balance as Model<IBalance>;
    const read = () =>
      Balance.findOne({ user })
        .sort(oldestFirst)
        .select(options?.includeReservedCredits ? '+reservations +pendingRefill' : '+pendingRefill')
        .lean<IBalance & { _id: Types.ObjectId }>();
    let record = await read();
    if (!record) {
      return null;
    }
    if (
      options?.applyReset !== false &&
      record.refillMode === 'reset' &&
      (record.pendingRefill != null || isBalanceRefillDue(record, new Date()))
    ) {
      // Reuse the fenced admission path without holding any credits for a balance read.
      await reserveBalance({ user, reservationId: '', amount: 0, expiresAt: new Date() });
      record = await read();
      if (!record) {
        return null;
      }
    }
    const now = new Date();
    const { reservations, reservedCredits: _held, pendingRefill: _pending, ...balance } = record;
    if (!options?.includeReservedCredits) {
      return balance as IBalance;
    }
    const reservedCredits = (reservations ?? []).reduce(
      (sum, reservation) => (reservation.expiresAt > now ? sum + reservation.amount : sum),
      0,
    );
    return { ...balance, reservedCredits } as IBalance;
  }

  /** Upserts balance fields for a user; `insertOnly` fields apply only when the record is created. */
  async function upsertBalanceFields(
    user: string,
    fields: IBalanceUpdate,
    insertOnly?: IBalanceUpdate,
  ): Promise<IBalance | null> {
    const record = await upsertBalanceRecord(user, fields, insertOnly);
    if (record?.refillMode === 'reset' && isBalanceRefillDue(record, new Date())) {
      return findBalanceByUser(user);
    }
    return record;
  }

  /** Deletes transactions matching a filter. */
  async function deleteTransactions(
    filter: QueryFilter<ITransaction>,
  ): Promise<import('mongodb').DeleteResult> {
    const Transaction = mongoose.models.Transaction;
    return Transaction.deleteMany(filter);
  }

  async function deleteBalancesForUser(userId: string) {
    return deleteBalances({ user: new mongoose.Types.ObjectId(userId) });
  }

  /** Deletes balance records matching a filter. */
  async function deleteBalances(
    filter: QueryFilter<IBalance>,
  ): Promise<import('mongodb').DeleteResult> {
    const Balance = mongoose.models.Balance as Model<IBalance>;
    return Balance.deleteMany(filter);
  }

  /**
   * Inserts usage documents idempotently. Duplicate `requestKey` writes are
   * replays of usage already recorded, so they are dropped while every other
   * document in the batch still lands. The returned indexes tell the caller
   * which documents were genuinely recorded, so a balance is only ever charged
   * for those.
   */
  async function bulkInsertTransactions(
    docs: TransactionData[],
  ): Promise<{ insertedIndexes: number[] }> {
    if (!docs.length) {
      return { insertedIndexes: [] };
    }
    const allIndexes = docs.map((_, index) => index);
    try {
      const remote = getRemoteCharges?.();
      if (remote) {
        const [{ user }] = docs;
        if (docs.some((doc) => doc.user !== user)) {
          throw new Error('The transactions of one charge must name one user');
        }
        await recordRemotely(remote, user, docs);
        return { insertedIndexes: allIndexes };
      }
      const Transaction = mongoose.models.Transaction;
      const options = docs.every(({ _id }) => _id)
        ? { ordered: false, throwOnValidationError: true }
        : { ordered: false };
      await Transaction.insertMany(docs, options);
      return { insertedIndexes: allIndexes };
    } catch (error) {
      const writeErrors = (
        error as { writeErrors?: Array<{ index?: number; code?: number; err?: WriteErrorLike }> }
      )?.writeErrors;
      if (!Array.isArray(writeErrors) || writeErrors.length === 0) {
        logger.error('[bulkInsertTransactions] Error inserting transaction docs:', error);
        throw error;
      }

      const failedIndexes = new Set<number>();
      let hasNonDuplicateFailure = false;
      for (const writeError of writeErrors) {
        const index = writeError?.index ?? writeError?.err?.index;
        if (typeof index === 'number') {
          failedIndexes.add(index);
        }
        const code = writeError?.code ?? writeError?.err?.code;
        if (code !== DUPLICATE_KEY_ERROR_CODE) {
          hasNonDuplicateFailure = true;
        }
      }

      if (hasNonDuplicateFailure) {
        logger.error('[bulkInsertTransactions] Error inserting transaction docs:', error);
        throw error;
      }

      logger.debug('[bulkInsertTransactions] duplicate usage writes ignored (idempotent replay)', {
        duplicates: failedIndexes.size,
        total: docs.length,
      });
      return { insertedIndexes: allIndexes.filter((index) => !failedIndexes.has(index)) };
    }
  }

  /**
   * Records a paid document read. Not a token row: `tokenType: 'credits'` keeps it out of the token
   * aggregates, and the balance is left alone. The day in the key lets a read after the cache expires
   * charge again, while a retry of the same read does not.
   */
  async function createOcrTransaction({
    user,
    tenantId,
    fileId,
    pages,
    contentHash,
    profile,
    pricePerPageUsd,
    visionCostUsd = 0,
    now = new Date(),
  }: OcrTransactionData): Promise<void> {
    const costUsd = pages * pricePerPageUsd + visionCostUsd;
    const modelKey = `unstructured/parse-${profile}`;
    const day = now.toISOString().slice(0, 10);
    try {
      await mongoose.models.Transaction.create({
        user,
        tenantId,
        fileId,
        pages,
        costUsd,
        ...(visionCostUsd > 0 ? { visionCostUsd } : {}),
        tokenType: 'credits',
        tokenValue: -Math.round(costUsd * OCR_CREDITS_PER_USD),
        context: 'ocr',
        usageKind: 'ocr',
        usageUnit: 'operations',
        model: modelKey,
        modelKey,
        providerKey: 'unstructured',
        service: 'unstructured',
        billable: true,
        requestKey: `ocr:${user}:${contentHash}:${day}`,
      });
    } catch (error) {
      if ((error as { code?: number }).code !== DUPLICATE_KEY_ERROR_CODE) {
        throw error;
      }
    }
  }

  /** Null also matches legacy missing credit; a miss must never upsert or restore spent credit. */
  async function initializeNullBalance(
    user: string,
    { tokenCredits, sync }: { tokenCredits: number; sync?: IBalanceUpdate },
  ): Promise<IBalance | null> {
    const Balance = mongoose.models.Balance as Model<IBalance>;
    return Balance.findOneAndUpdate(
      { user, tokenCredits: null },
      { $set: { tokenCredits, ...(sync && Object.keys(sync).length > 0 ? sync : {}) } },
      { returnDocument: 'after', sort: oldestFirst },
    ).lean<IBalance & { _id: Types.ObjectId }>();
  }

  return {
    createOcrTransaction,
    initializeNullBalance,
    updateBalance,
    bulkInsertTransactions,
    findBalanceByUser,
    upsertBalanceFields,
    getTransactions,
    deleteTransactions,
    deleteBalancesForUser,
    deleteBalances,
    createTransaction,
    reserveBalance,
    renewBalanceReservation,
    takeBalanceReservation,
    releaseBalanceReservation,
    createStructuredTransaction,
    reportDuplicateRequestKeys,
  };
}

export type TransactionMethods = ReturnType<typeof createTransactionMethods>;
