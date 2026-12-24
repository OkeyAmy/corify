import express from 'express';
import type { Application, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { StrKey } from '@stellar/stellar-sdk';
import { AuctionEngine } from '../engine/auction.js';
import type {
  AuctionLifecycleEvent,
  AuctionResult,
} from '../engine/auction.js';
import {
  DemoSettlementClient,
  EnvGuardedSettlementClient,
} from '../contracts/settlement.js';
import { DEFAULT_HORIZON_URL, loadDotEnv } from '../lib/config.js';
import { FixtureDataClient, StellarIntelligenceClient } from '../lib/data.js';
import type { MainnetDataClient } from '../lib/data.js';
import type { QuestionType, WantMessage } from '../lib/types.js';
import { maybeSummarizeAuction } from '../lib/llm.js';
import type { ConsumerSummary } from '../lib/llm.js';

export interface AuditedAuctionRun extends AuctionResult {
  completedAt: string;
  consumerSummary?: ConsumerSummary;
}

loadDotEnv();

export function createApp(): Application {
  const app = express();
  app.use(express.json());
  const recentRuns: Array<AuditedAuctionRun> = loadAuditLog(auditLogPath());
  const sseClients = new Set<{ res: Response; requestId?: string }>();

  const broadcastEvent = (event: AuctionLifecycleEvent): void => {
    const frame = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of sseClients) {
      if (client.requestId && client.requestId !== event.requestId) {
        continue;
      }
      client.res.write(frame);
    }
  };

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
    ]);
  });

  app.get('/events', (req: Request, res: Response) => {
    const requestIdParam =
      typeof req.query.requestId === 'string' && req.query.requestId.trim()
        ? req.query.requestId.trim()
        : undefined;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    res.write(': connected\n\n');

    const subscriber = requestIdParam
      ? { res, requestId: requestIdParam }
      : { res };
    sseClients.add(subscriber);
    req.on('close', () => {
      sseClients.delete(subscriber);
    });
  });

  app.get('/auctions/recent', (req: Request, res: Response) => {
    const rawLimit =
      typeof req.query.limit === 'string' ? Number(req.query.limit) : 20;
    const limit = Number.isFinite(rawLimit)
      ? Math.min(100, Math.max(1, Math.trunc(rawLimit)))
      : 20;
    const logPath = auditLogPath();
    const source = logPath ? loadAuditLog(logPath) : recentRuns;
    res.json(source.slice(-limit).reverse());
  });

  app.post('/want', async (req, res, next) => {
    try {
      const want = parseWant(req.body);
      const engine = new AuctionEngine(dataClient(), settlementClient());
      const result = await engine.run(want, {
        onEvent: (event) => {
          broadcastEvent(event);
        },
      });
      const consumerSummary = await maybeSummarizeAuction(result);
      const audited: AuditedAuctionRun = {
        ...result,
        ...(consumerSummary ? { consumerSummary } : {}),
        completedAt: new Date().toISOString(),
      };
      recentRuns.push(audited);
      if (recentRuns.length > 200) {
        recentRuns.splice(0, recentRuns.length - 200);
      }
      appendAuditLog(auditLogPath(), audited);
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
      'questionType must be wallet_activity, token_depth, or holder_momentum'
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
    value === 'holder_momentum'
  );
}

function dataClient(): MainnetDataClient {
  if (process.env.CORIFY_DATA_MODE === 'fixture') {
    return new FixtureDataClient();
  }
  return new StellarIntelligenceClient(
    process.env.STELLAR_HORIZON_URL ?? DEFAULT_HORIZON_URL
  );
}

function settlementClient() {
  if (process.env.CORIFY_SETTLEMENT_MODE === 'offline') {
    return new DemoSettlementClient();
  }
  return new EnvGuardedSettlementClient();
}

function auditLogPath(): string | undefined {
  const configured = (process.env.CORIFY_AUDIT_LOG_PATH ?? '').trim();
  return configured ? resolve(configured) : undefined;
}

export function loadAuditLog(
  filePath: string | undefined
): Array<AuditedAuctionRun> {
  if (!filePath || !existsSync(filePath)) return [];
  const raw = readFileSync(filePath, 'utf8');
  const entries: Array<AuditedAuctionRun> = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      entries.push(JSON.parse(trimmed) as AuditedAuctionRun);
    } catch {
      // Skip malformed partial lines so restarts stay resilient
    }
  }
  return entries;
}

function appendAuditLog(
  filePath: string | undefined,
  entry: AuditedAuctionRun
): void {
  if (!filePath) return;
  mkdirSync(dirname(filePath), { recursive: true });
  appendFileSync(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
}

if (import.meta.url === `file://${String(process.argv[1])}`) {
  const port = Number(process.env.PORT ?? 8787);
  createApp().listen(port, () => {
    process.stdout.write(
      `Corify backend listening on http://localhost:${String(port)}\n`
    );
  });
}
