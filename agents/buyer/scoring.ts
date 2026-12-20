import { Keypair } from '@stellar/stellar-sdk';
import type {
  AwardMessage,
  BidMessage,
  ScoringEntry,
  WantMessage,
} from '../../lib/types.js';

export function scoreBids(
  want: WantMessage,
  bids: Array<BidMessage>
): AwardMessage {
  const eligible = bids.filter((bid) => bid.priceStroops <= want.budgetStroops);
  if (eligible.length === 0) {
    throw new Error(`No bids fit budget ${String(want.budgetStroops)}`);
  }

  const scoring: Array<ScoringEntry> = eligible
    .map((bid) => ({
      sellerId: bid.sellerId,
      confidence: bid.confidence,
      priceStroops: bid.priceStroops,
      score: bid.confidence / bid.priceStroops,
    }))
    .sort((a, b) => b.score - a.score || a.priceStroops - b.priceStroops);

  const winner = scoring[0];
  if (!winner) throw new Error('No winner after scoring');

  return {
    type: 'AWARD',
    requestId: want.requestId,
    winnerSellerId: winner.sellerId,
    priceStroops: winner.priceStroops,
    scoring,
    escrowReference: Keypair.random().publicKey(),
  };
}
