import { createDepthScan } from '../agents/sellers/depthscan/index.js';
import { createPulseCheck } from '../agents/sellers/pulsecheck/index.js';
import { createWhaleTrace } from '../agents/sellers/whaletrace/index.js';
import { LedgerVerifier } from '../agents/verifier/ledger.js';
import { scoreBids } from '../agents/buyer/scoring.js';
import type {
  AwardMessage,
  BidMessage,
  DeliveryMessage,
  SellerAgent,
  SettlementClient,
  SettlementReceipt,
  VerificationResultMessage,
  WantMessage,
} from '../lib/types.js';
import type { MainnetDataClient } from '../lib/data.js';

export type AuctionStage =
  | 'WANT'
  | 'BID'
  | 'AWARD'
  | 'ESCROW'
  | 'DELIVERED'
  | 'VERIFY'
  | 'SETTLE';

export interface AuctionLifecycleEventBase {
  stage: AuctionStage;
  requestId: string;
  timestamp: string;
}

export type AuctionLifecycleEvent =
  | (AuctionLifecycleEventBase & { stage: 'WANT'; want: WantMessage })
  | (AuctionLifecycleEventBase & {
      stage: 'BID';
      bid: BidMessage;
      bidCount: number;
    })
  | (AuctionLifecycleEventBase & {
      stage: 'AWARD';
      award: AwardMessage;
      competitionNote: string;
    })
  | (AuctionLifecycleEventBase & {
      stage: 'ESCROW';
      deposit: SettlementReceipt;
    })
  | (AuctionLifecycleEventBase & {
      stage: 'DELIVERED';
      delivery: DeliveryMessage;
    })
  | (AuctionLifecycleEventBase & {
      stage: 'VERIFY';
      verification: VerificationResultMessage;
    })
  | (AuctionLifecycleEventBase & {
      stage: 'SETTLE';
      settlement: SettlementReceipt;
    });

export type AuctionEventListener = (event: AuctionLifecycleEvent) => void;

export interface RunAuctionOptions {
  concurrentRequests?: number;
  onEvent?: AuctionEventListener;
}

export interface AuctionResult {
  want: WantMessage;
  bids: Array<BidMessage>;
  award: AwardMessage;
  deposit: SettlementReceipt;
  delivery: DeliveryMessage;
  verification: VerificationResultMessage;
  settlement: SettlementReceipt;
  competitionNote: string;
}

export class AuctionEngine {
  private readonly sellers: Array<SellerAgent>;
  private readonly ledger: LedgerVerifier;
  private readonly listeners = new Set<AuctionEventListener>();

  constructor(
    data: MainnetDataClient,
    private readonly settlement: SettlementClient,
    sellers: Array<SellerAgent> = [
      createWhaleTrace(data),
      createDepthScan(data),
      createPulseCheck(data),
    ]
  ) {
    this.sellers = sellers;
    this.ledger = new LedgerVerifier(data);
  }

  onEvent(listener: AuctionEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(
    event: AuctionLifecycleEvent,
    runListener?: AuctionEventListener
  ): void {
    for (const listener of this.listeners) {
      listener(event);
    }
    if (runListener) {
      runListener(event);
    }
  }

  async run(
    want: WantMessage,
    concurrentRequestsOrOptions: number | RunAuctionOptions = 0,
    onEvent?: AuctionEventListener
  ): Promise<AuctionResult> {
    const concurrentRequests =
      typeof concurrentRequestsOrOptions === 'number'
        ? concurrentRequestsOrOptions
        : (concurrentRequestsOrOptions.concurrentRequests ?? 0);
    const runListener =
      typeof concurrentRequestsOrOptions === 'number'
        ? onEvent
        : (concurrentRequestsOrOptions.onEvent ?? onEvent);

    this.emit(
      {
        stage: 'WANT',
        requestId: want.requestId,
        timestamp: new Date().toISOString(),
        want,
      },
      runListener
    );

    const matching = this.sellers.filter(
      (seller) => seller.questionType === want.questionType
    );
    const bids: Array<BidMessage> = [];
    for (const seller of matching) {
      const bid = seller.bid(want, concurrentRequests);
      if (bid) {
        bids.push(bid);
        this.emit(
          {
            stage: 'BID',
            requestId: want.requestId,
            timestamp: new Date().toISOString(),
            bid,
            bidCount: bids.length,
          },
          runListener
        );
      }
    }
    const competitionNote =
      matching.length === 1
        ? 'Solo eligible seller for this beat; BID to AWARD flow still ran.'
        : 'Competitive bid window.';
    const award = scoreBids(want, bids);
    this.emit(
      {
        stage: 'AWARD',
        requestId: want.requestId,
        timestamp: new Date().toISOString(),
        award,
        competitionNote,
      },
      runListener
    );
    const winner = matching.find(
      (seller) => seller.id === award.winnerSellerId
    );
    if (!winner)
      throw new Error(
        `Winning seller ${award.winnerSellerId} is not registered`
      );

    const deposit = await this.settlement.deposit(award);
    this.emit(
      {
        stage: 'ESCROW',
        requestId: want.requestId,
        timestamp: new Date().toISOString(),
        deposit,
      },
      runListener
    );
    const delivery = await winner.deliver(want);
    delivery.escrowReference = award.escrowReference;
    this.emit(
      {
        stage: 'DELIVERED',
        requestId: want.requestId,
        timestamp: new Date().toISOString(),
        delivery,
      },
      runListener
    );
    const verification = await this.ledger.verify(delivery);
    this.emit(
      {
        stage: 'VERIFY',
        requestId: want.requestId,
        timestamp: new Date().toISOString(),
        verification,
      },
      runListener
    );
    const settlement = verification.pass
      ? await this.settlement.release(award)
      : await this.settlement.refund(award);
    this.emit(
      {
        stage: 'SETTLE',
        requestId: want.requestId,
        timestamp: new Date().toISOString(),
        settlement,
      },
      runListener
    );

    return {
      want,
      bids,
      award,
      deposit,
      delivery,
      verification,
      settlement,
      competitionNote,
    };
  }
}
