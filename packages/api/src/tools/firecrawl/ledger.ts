import { randomUUID } from 'crypto';
import type { FirecrawlCreditsReporter } from './client';
import type { ServiceMeter } from '~/bdren/meter';
import type { FirecrawlCall } from './budget';
import {
  recordServiceCharge,
  firecrawlScrapeCredits,
  firecrawlSearchCredits,
} from '~/usage/charges';
import { CREDITS_PER_USD } from '~/usage/packages';
import { SERVICE_REFUSAL } from '~/bdren/meter';

/** Who a Firecrawl call is billed to in the ledger, and at what price. */
export interface FirecrawlLedger {
  user: string;
  tenantId?: string;
  conversationId?: string;
  messageId?: string;
  pricePerCreditUsd: number;
  /** The allowance meter: a call it cannot cover is refused, and each charged call draws from it. */
  meter?: ServiceMeter | null;
}

const usageKindFor = (call: FirecrawlCall): 'web_search' | 'web_scrape' =>
  call === 'search' ? 'web_search' : 'web_scrape';

/**
 * Writes one ledger row and draws from the allowance for each call that returned a document.
 * `callId` must be unique per charged call: it is the row's idempotency key.
 */
export function reporterFor(
  ledger: FirecrawlLedger | undefined,
  call: FirecrawlCall,
  callId: string = randomUUID(),
): FirecrawlCreditsReporter | undefined {
  if (!ledger) {
    return undefined;
  }
  return async (credits) => {
    const requestKey = ['firecrawl', ledger.user, ledger.conversationId, ledger.messageId, callId]
      .filter(Boolean)
      .join(':');
    await recordServiceCharge({
      service: 'firecrawl',
      usageKind: usageKindFor(call),
      usageUnit: 'operations',
      units: credits,
      unitPriceUsd: ledger.pricePerCreditUsd,
      user: ledger.user,
      tenantId: ledger.tenantId,
      conversationId: ledger.conversationId,
      messageId: ledger.messageId,
      requestKey,
    });
    await ledger.meter?.charge(
      requestKey,
      Math.round(credits * ledger.pricePerCreditUsd * CREDITS_PER_USD),
      usageKindFor(call),
    );
  };
}

/**
 * The refusal a call gets when the allowance cannot cover its worst-case price, or `undefined`.
 * `searchLimit` is the number of results a search asks for.
 */
export async function refusalFor(
  ledger: FirecrawlLedger | undefined,
  call: FirecrawlCall,
  searchLimit = 5,
): Promise<string | undefined> {
  if (!ledger?.meter) {
    return undefined;
  }
  const units = call === 'search' ? firecrawlSearchCredits(searchLimit) : firecrawlScrapeCredits();
  const affordable = await ledger.meter.canAfford(
    Math.round(units * ledger.pricePerCreditUsd * CREDITS_PER_USD),
  );
  return affordable ? undefined : SERVICE_REFUSAL;
}
