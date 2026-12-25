import { describe, expect, it, vi } from 'vitest';
import { scoreBids } from '../agents/buyer/scoring.js';
import { pulseCheckPrice } from '../agents/sellers/pulsecheck/index.js';
import { LedgerVerifier } from '../agents/verifier/ledger.js';
import { DemoSettlementClient } from '../contracts/settlement.js';
import { AuctionEngine } from '../engine/auction.js';
import { FixtureDataClient } from '../lib/data.js';
import type { DeliveryMessage, WantMessage } from '../lib/types.js';

const STELLAR_ACCOUNT =
  'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const SOROBAN_CONTRACT =
  'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const USDC_ASSET = `USDC:${STELLAR_ACCOUNT}`;

const walletWant: WantMessage = {
  type: 'WANT',
  requestId: 'req-1',
  targetAddress: STELLAR_ACCOUNT,
  questionType: 'wallet_activity',
  budgetStroops: 6_000_000,
};

describe('Corify Stellar auction', () => {
  it('routes wallet_activity to WhaleTrace and settles with a Ledger release', async () => {
    const engine = new AuctionEngine(
      new FixtureDataClient(),
      new DemoSettlementClient()
    );

    const result = await engine.run(walletWant);

    expect(result.bids).toHaveLength(1);
    expect(result.bids[0]?.sellerId).toBe('whaletrace');
    expect(result.award.winnerSellerId).toBe('whaletrace');
    expect(result.award.scoring[0]).toMatchObject({
      sellerId: 'whaletrace',
      confidence: 0.9,
      priceStroops: 2_000_000,
    });
    expect(result.award.scoring[0]?.score).toBeCloseTo(0.00000045);
    expect(result.verification.pass).toBe(true);
    expect(result.settlement.action).toBe('release');
    expect(result.settlement.explorerUrl).toContain(
      'stellar.expert/explorer/testnet/tx/'
    );
    expect(result.deposit.paymentUrl).toContain('web+stellar:pay?');
    expect(result.competitionNote).toContain('Solo eligible seller');
  });

  it('forces a real Ledger failure by corrupting WhaleTrace delivery', async () => {
    vi.stubEnv('DEMO_FORCE_BAD_DELIVERY', 'whaletrace');
    const engine = new AuctionEngine(
      new FixtureDataClient(),
      new DemoSettlementClient()
    );

    const result = await engine.run(walletWant);

    expect(result.verification.pass).toBe(false);
    expect(result.verification.action).toBe('refund');
    expect(result.verification.checked).toEqual({
      field: 'balanceStroops',
      delivered: 412_010_000_000,
      reChecked: 412_000_000_000,
      toleranceExceeded: true,
    });
    expect(result.settlement.action).toBe('refund');
    vi.unstubAllEnvs();
  });

  it('filters over-budget bids and publishes confidence over price arithmetic', () => {
    const award = scoreBids({ ...walletWant, budgetStroops: 3_000_000 }, [
      {
        type: 'BID',
        requestId: 'req-1',
        sellerId: 'whaletrace',
        priceStroops: 2_000_000,
        confidence: 0.9,
        etaMs: 3_000,
        claimSummary: 'wallet',
      },
      {
        type: 'BID',
        requestId: 'req-1',
        sellerId: 'depthscan',
        priceStroops: 5_000_000,
        confidence: 0.95,
        etaMs: 8_000,
        claimSummary: 'depth',
      },
    ]);

    expect(award.winnerSellerId).toBe('whaletrace');
    expect(award.scoring).toHaveLength(1);
    expect(award.scoring[0]?.score).toBe(0.9 / 2_000_000);
  });

  it('caps PulseCheck surge pricing at 6,000,000 stroops', () => {
    expect(pulseCheckPrice(0)).toBe(3_000_000);
    expect(pulseCheckPrice(1)).toBe(3_600_000);
    expect(pulseCheckPrice(10)).toBe(6_000_000);
  });

  it('routes contract_activity to SorobanScan and settles with a Ledger release', async () => {
    const engine = new AuctionEngine(
      new FixtureDataClient(),
      new DemoSettlementClient()
    );
    const contractWant: WantMessage = {
      type: 'WANT',
      requestId: 'req-contract-1',
      targetAddress: SOROBAN_CONTRACT,
      questionType: 'contract_activity',
      budgetStroops: 6_000_000,
    };

    const result = await engine.run(contractWant);

    expect(result.bids).toHaveLength(1);
    expect(result.bids[0]?.sellerId).toBe('sorobanscan');
    expect(result.award.winnerSellerId).toBe('sorobanscan');
    expect(result.award.priceStroops).toBe(4_000_000);
    expect(result.delivery.answer).toEqual({
      ledgerEntryCount: 1,
      recentEventCount: 18,
      latestEventLedger: 540_120,
      hasInstanceStorage: true,
    });
    expect(result.verification.pass).toBe(true);
    expect(result.settlement.action).toBe('release');
  });

  it('refunds escrow when SorobanScan delivers falsified contract_activity metrics', async () => {
    vi.stubEnv('DEMO_FORCE_BAD_DELIVERY', 'sorobanscan');
    const engine = new AuctionEngine(
      new FixtureDataClient(),
      new DemoSettlementClient()
    );

    const result = await engine.run({
      type: 'WANT',
      requestId: 'req-contract-bad',
      targetAddress: SOROBAN_CONTRACT,
      questionType: 'contract_activity',
      budgetStroops: 6_000_000,
    });

    expect(result.verification.pass).toBe(false);
    expect(result.verification.action).toBe('refund');
    expect(result.verification.checked.field).toBe('recentEventCount');
    expect(result.settlement.action).toBe('refund');
    vi.unstubAllEnvs();
  });
});

describe('Ledger verifier tolerances', () => {
  it('allows DepthScan price drift within 2 percent', async () => {
    const delivered = new FixtureDataClient(undefined, {
      price: 100,
      volume24h: 1,
      liquidity: 1,
    });
    const checked = new FixtureDataClient(undefined, {
      price: 101.99,
      volume24h: 1,
      liquidity: 1,
    });
    const delivery: DeliveryMessage = {
      type: 'DELIVERY',
      requestId: 'req-depth',
      escrowReference: STELLAR_ACCOUNT,
      sellerId: 'depthscan',
      questionType: 'token_depth',
      targetAddress: USDC_ASSET,
      answer: await delivered.getTokenDepth(USDC_ASSET),
      deliveredAtMs: 1,
    };

    const result = await new LedgerVerifier(checked).verify(delivery);

    expect(result.pass).toBe(true);
    expect(result.action).toBe('release');
  });

  it('flags contract_activity ledgerEntryCount mismatch immediately', async () => {
    const checked = new FixtureDataClient(undefined, undefined, undefined, {
      ledgerEntryCount: 0,
      recentEventCount: 18,
      latestEventLedger: 540_120,
      hasInstanceStorage: false,
    });
    const delivery: DeliveryMessage = {
      type: 'DELIVERY',
      requestId: 'req-contract-ledger',
      escrowReference: STELLAR_ACCOUNT,
      sellerId: 'sorobanscan',
      questionType: 'contract_activity',
      targetAddress: SOROBAN_CONTRACT,
      answer: {
        ledgerEntryCount: 1,
        recentEventCount: 18,
        latestEventLedger: 540_120,
        hasInstanceStorage: true,
      },
      deliveredAtMs: 1,
    };

    const result = await new LedgerVerifier(checked).verify(delivery);

    expect(result.pass).toBe(false);
    expect(result.checked.field).toBe('ledgerEntryCount');
    expect(result.action).toBe('refund');
  });
});
