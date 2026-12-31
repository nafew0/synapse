import type { ServerRequest } from '~/types';
import { isBooleanOrStringTrue } from '~/files/retention';

type TemporaryTurnRequest = Partial<Pick<ServerRequest, 'body' | 'resolvedConversation'>>;

/**
 * Whether a turn runs in a temporary chat, whose messages must never change saved memories.
 * The stored conversation counts too, so a request that omits the flag stays temporary; older
 * rows carry only a deadline.
 */
export function isTemporaryTurn(req?: TemporaryTurnRequest | null): boolean {
  if (isBooleanOrStringTrue(req?.body?.isTemporary)) {
    return true;
  }
  const conversation = req?.resolvedConversation;
  if (conversation?.isTemporary != null) {
    return conversation.isTemporary;
  }
  return conversation?.expiredAt != null;
}
