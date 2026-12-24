import express from 'express';
import type { Application } from 'express';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { StrKey } from '@stellar/stellar-sdk';
import { AuctionEngine } from '../engine/auction.js';
import {
  DemoSettlementClient,
  EnvGuardedSettlementClient,
} from '../contracts/settlement.js';
import {
  DEFAULT_HORIZON_URL,
  DEFAULT_SOROBAN_TESTNET_RPC_URL,
  loadDotEnv,
} from '../lib/config.js';
import { FixtureDataClient, StellarIntelligenceClient } from '../lib/data.js';
import type { MainnetDataClient } from '../lib/data.js';
import type { QuestionType, WantMessage } from '../lib/types.js';
import { maybeSummarizeAuction } from '../lib/llm.js';

loadDotEnv();

export function createApp(): Application {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'corify',
      network: 'stellar',
      dataMode: process.env.CORIFY_DATA_MODE ?? 'live',
      settlementMode: process.env.CORIFY_SETTLEMENT_MODE ?? 'live',
    });
  });

  app.get('/catalog', (_req, res) => {
    res.json([
      {
        sellerId: 'whaletrace',
        questionType: 'wallet_activity',
        basePriceStroops: 2_000_000,
        asset: 'USDC',
        confidence: 0.9,
      },
      {
        sellerId: 'depthscan',
        questionType: 'token_depth',
        basePriceStroops: 5_000_000,
        asset: 'USDC',
        confidence: 0.95,
      },
      {
        sellerId: 'pulsecheck',
        questionType: 'holder_momentum',
        basePriceStroops: 3_000_000,
        maxPriceStroops: 6_000_000,
        asset: 'USDC',
        confidence: 0.7,
      },
      {
        sellerId: 'sorobanscan',
        questionType: 'contract_activity',
        basePriceStroops: 4_000_000,
        asset: 'USDC',
        confidence: 0.92,
      },
    ]);
  });

  app.post('/want', async (req, res, next) => {
    try {
      const want = parseWant(req.body);
      const engine = new AuctionEngine(dataClient(), settlementClient());
      const result = await engine.run(want);
      const consumerSummary = await maybeSummarizeAuction(result);
      res.json(consumerSummary ? { ...result, consumerSummary } : result);
    } catch (error) {
      next(error);
    }
  });

  app.use(
    express.static(resolve(process.cwd(), 'frontend'), { extensions: ['html'] })
  );

  app.use(
    (
      error: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      res.status(400).json({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  );

  return app;
}

export function parseWant(body: unknown): WantMessage {
  const input = body as Partial<WantMessage>;
  if (
    typeof input.targetAddress !== 'string' ||
    !isValidStellarTarget(input.targetAddress)
  ) {
    throw new Error(
      'targetAddress must be a Stellar G-address, C-contract, XLM, or CODE:ISSUER asset'
    );
  }
  if (!isQuestionType(input.questionType)) {
    throw new Error(
      'questionType must be wallet_activity, token_depth, holder_momentum, or contract_activity'
    );
  }
  if (
    input.questionType === 'contract_activity' &&
    !StrKey.isValidContract(input.targetAddress.trim())
  ) {
    throw new Error(
      'contract_activity targetAddress must be a valid Soroban C-contract address'
    );
  }
  const budgetStroops = Number(input.budgetStroops);
  if (!Number.isInteger(budgetStroops) || budgetStroops <= 0) {
    throw new Error('budgetStroops must be a positive integer');
  }
  return {
    type: 'WANT',
    requestId:
      typeof input.requestId === 'string' ? input.requestId : randomUUID(),
    targetAddress: input.targetAddress.trim(),
    questionType: input.questionType,
    budgetStroops,
  };
}

export function isValidStellarTarget(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.toUpperCase() === 'XLM' || trimmed === 'native') return true;
  if (
    StrKey.isValidEd25519PublicKey(trimmed) ||
    StrKey.isValidContract(trimmed)
  ) {
    return true;
  }
  const parts = trimmed.split(':');
  if (parts.length === 2) {
    const [code, issuer] = parts;
    return (
      Boolean(code && code.length >= 1 && code.length <= 12) &&
      Boolean(issuer && StrKey.isValidEd25519PublicKey(issuer))
    );
  }
  return false;
}

function isQuestionType(value: unknown): value is QuestionType {
  return (
    value === 'wallet_activity' ||
    value === 'token_depth' ||
    value === 'holder_momentum' ||
    value === 'contract_activity'
  );
}

function dataClient(): MainnetDataClient {
  if (process.env.CORIFY_DATA_MODE === 'fixture') {
    return new FixtureDataClient();
  }
  return new StellarIntelligenceClient(
    process.env.STELLAR_HORIZON_URL ?? DEFAULT_HORIZON_URL,
    fetch,
    process.env.STELLAR_SOROBAN_RPC_URL ?? DEFAULT_SOROBAN_TESTNET_RPC_URL
  );
}

function settlementClient() {
  if (process.env.CORIFY_SETTLEMENT_MODE === 'offline') {
    return new DemoSettlementClient();
  }
  return new EnvGuardedSettlementClient();
}

if (import.meta.url === `file://${String(process.argv[1])}`) {
  const port = Number(process.env.PORT ?? 8787);
  createApp().listen(port, () => {
    process.stdout.write(
      `Corify backend listening on http://localhost:${String(port)}\n`
    );
  });
}
