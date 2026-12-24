import { describe, expect, it } from 'vitest';
import {
  formatMarketMessage,
  parseBidMessage,
  parseMarketMessage,
  sellerForQuestionType,
} from '../lib/market/protocol.js';
import type { BidMessage, WantMessage } from '../lib/types.js';

const STELLAR_ACCOUNT =
  'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

describe('Corify market protocol', () => {
  it('round-trips typed JSON messages over agent threads', () => {
    const want: WantMessage = {
      type: 'WANT',
      requestId: 'req-1',
      targetAddress: STELLAR_ACCOUNT,
      questionType: 'wallet_activity',
      budgetStroops: 6_000_000,
    };

    expect(parseMarketMessage(formatMarketMessage(want))).toEqual(want);
  });

  it('parses seller bids without accepting mismatched verbs', () => {
    const bid: BidMessage = {
      type: 'BID',
      requestId: 'req-1',
      sellerId: 'whaletrace',
      priceStroops: 2_000_000,
      confidence: 0.9,
      etaMs: 3_000,
      claimSummary: 'XLM balance + 24h payment count + largest tx in window',
    };

    expect(parseBidMessage(formatMarketMessage(bid))).toEqual(bid);
    expect(parseMarketMessage(`WANT ${JSON.stringify(bid)}`)).toBeNull();
  });

  it('maps each question type to one specialist seller', () => {
    expect(sellerForQuestionType('wallet_activity')).toBe('whaletrace');
    expect(sellerForQuestionType('token_depth')).toBe('depthscan');
    expect(sellerForQuestionType('holder_momentum')).toBe('pulsecheck');
    expect(sellerForQuestionType('contract_activity')).toBe('sorobanscan');
  });
});
