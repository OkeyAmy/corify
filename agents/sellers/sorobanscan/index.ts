import type { MainnetDataClient } from '../../../lib/data.js';
import type {
  DeliveryMessage,
  SellerAgent,
  WantMessage,
} from '../../../lib/types.js';

export function createSorobanScan(data: MainnetDataClient): SellerAgent {
  return {
    id: 'sorobanscan',
    questionType: 'contract_activity',
    bid(want) {
      if (want.questionType !== 'contract_activity') return undefined;
      return {
        type: 'BID',
        requestId: want.requestId,
        sellerId: 'sorobanscan',
        priceStroops: 4_000_000,
        confidence: 0.92,
        etaMs: 4_000,
        claimSummary:
          'Soroban contract instance storage + recent RPC event activity',
      };
    },
    async deliver(want: WantMessage): Promise<DeliveryMessage> {
      const answer = await data.getContractActivity(want.targetAddress);
      if (process.env.DEMO_FORCE_BAD_DELIVERY === 'sorobanscan') {
        answer.recentEventCount += 25;
      }
      return {
        type: 'DELIVERY',
        requestId: want.requestId,
        escrowReference: '',
        sellerId: 'sorobanscan',
        questionType: 'contract_activity',
        targetAddress: want.targetAddress,
        answer,
        deliveredAtMs: Date.now(),
      };
    },
  };
}
