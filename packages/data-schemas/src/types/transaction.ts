import type { TransactionService } from '~/schema/transaction';

export interface TransactionData {
  /** Given by a writer that may repeat the insert. The same row is recorded once. */
  _id?: string;
  user: string;
  tenantId?: string;
  conversationId?: string;
  tokenType: 'prompt' | 'completion' | 'credits';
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
  valueKey?: string;
  rate?: number;
  rawAmount?: number;
  tokenValue?: number;
  inputTokens?: number;
  writeTokens?: number;
  write1hTokens?: number;
  write12hTokens?: number;
  readTokens?: number;
  messageId?: string;
  inputTokenCount?: number;
  rateDetail?: Record<string, number>;
  /** USD the provider reported for the call; see `costSource`. */
  costUsd?: number;
  costSource?: 'provider';
  /** The API key whose run spent the tokens. */
  keyId?: string;
}
