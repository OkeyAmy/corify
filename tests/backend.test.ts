import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp, loadAuditLog, parseWant } from '../backend/server.js';
import type { AuctionLifecycleEvent } from '../engine/auction.js';

const STELLAR_ACCOUNT =
  'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

describe('Corify backend', () => {
  it('exposes health and catalog endpoints', async () => {
    const app = createApp();

    const health = await request(app).get('/health').expect(200);
    const catalog = await request(app).get('/catalog').expect(200);

    expect(health.body.service).toBe('corify');
    expect(health.body.network).toBe('stellar');
    expect(
      catalog.body.map((entry: { sellerId: string }) => entry.sellerId)
    ).toEqual(['whaletrace', 'depthscan', 'pulsecheck']);
  });

  it('serves the consumer frontend', async () => {
    const res = await request(createApp()).get('/').expect(200);
    expect(res.text).toContain('Open research desk');
    expect(res.text).toContain('id="market"');
  });

  it('runs a full WANT through the backend in fixture/offline test mode', async () => {
    vi.stubEnv('CORIFY_DATA_MODE', 'fixture');
    vi.stubEnv('CORIFY_SETTLEMENT_MODE', 'offline');
    vi.stubEnv('LLM_PROVIDER', '');

    const res = await request(createApp())
      .post('/want')
      .send({
        targetAddress: STELLAR_ACCOUNT,
        questionType: 'wallet_activity',
        budgetStroops: 6_000_000,
      })
      .expect(200);

    expect(res.body.award.winnerSellerId).toBe('whaletrace');
    expect(res.body.verification.action).toBe('release');
    expect(res.body.settlement.explorerUrl).toContain(
      'stellar.expert/explorer/testnet/tx/'
    );
    vi.unstubAllEnvs();
  });

  it('validates WANT payloads before running agents', () => {
    expect(() =>
      parseWant({
        targetAddress: 'not-a-stellar-key',
        questionType: 'wallet_activity',
        budgetStroops: 1,
      })
    ).toThrow('targetAddress');
    expect(() =>
      parseWant({
        targetAddress: STELLAR_ACCOUNT,
        questionType: 'bad',
        budgetStroops: 1,
      })
    ).toThrow('questionType');
  });
});

describe('Corify audit log and SSE stream', () => {
  it('persists completed auctions to JSONL across app instances and serves GET /auctions/recent', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'corify-audit-'));
    const auditFile = join(tempDir, 'nested', 'auctions.jsonl');
    vi.stubEnv('CORIFY_DATA_MODE', 'fixture');
    vi.stubEnv('CORIFY_SETTLEMENT_MODE', 'offline');
    vi.stubEnv('CORIFY_AUDIT_LOG_PATH', auditFile);
    vi.stubEnv('LLM_PROVIDER', '');

    try {
      const app1 = createApp();
      await request(app1)
        .post('/want')
        .send({
          requestId: 'audit-1',
          targetAddress: STELLAR_ACCOUNT,
          questionType: 'wallet_activity',
          budgetStroops: 6_000_000,
        })
        .expect(200);

      appendFileSync(auditFile, '{corrupt-trailing-line\n', 'utf8');

      const app2 = createApp();
      await request(app2)
        .post('/want')
        .send({
          requestId: 'audit-2',
          targetAddress: STELLAR_ACCOUNT,
          questionType: 'wallet_activity',
          budgetStroops: 6_000_000,
        })
        .expect(200);

      const recent = await request(app2).get('/auctions/recent').expect(200);
      expect(recent.body).toHaveLength(2);
      expect(recent.body[0].want.requestId).toBe('audit-2');
      expect(recent.body[1].want.requestId).toBe('audit-1');
      expect(typeof recent.body[0].completedAt).toBe('string');

      const limited = await request(app2)
        .get('/auctions/recent?limit=1')
        .expect(200);
      expect(limited.body).toHaveLength(1);
      expect(limited.body[0].want.requestId).toBe('audit-2');

      const lines = readFileSync(auditFile, 'utf8').trim().split(/\r?\n/);
      expect(lines).toHaveLength(3);
      expect(loadAuditLog(auditFile)).toHaveLength(2);
    } finally {
      vi.unstubAllEnvs();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('Corify SSE GET /events', () => {
  it('streams live WANT..SETTLE stage transitions over Server-Sent Events', async () => {
    vi.stubEnv('CORIFY_DATA_MODE', 'fixture');
    vi.stubEnv('CORIFY_SETTLEMENT_MODE', 'offline');
    vi.stubEnv('CORIFY_AUDIT_LOG_PATH', '');
    vi.stubEnv('LLM_PROVIDER', '');

    const app = createApp();
    const server = http.createServer(app);
    await new Promise<void>((resolveListen) => {
      server.listen(0, '127.0.0.1', () => resolveListen());
    });
    const { port } = server.address() as AddressInfo;

    try {
      const received: Array<AuctionLifecycleEvent> = [];
      await new Promise<void>((resolveDone, rejectDone) => {
        const sseReq = http.get(
          `http://127.0.0.1:${String(port)}/events?requestId=sse-live-1`,
          (sseRes) => {
            expect(sseRes.headers['content-type']).toContain(
              'text/event-stream'
            );
            let buffer = '';
            sseRes.setEncoding('utf8');
            sseRes.on('data', (chunk: string) => {
              buffer += chunk;
              const frames = buffer.split('\n\n');
              buffer = frames.pop() ?? '';
              for (const frame of frames) {
                if (frame.startsWith(': connected')) {
                  void request(app)
                    .post('/want')
                    .send({
                      requestId: 'sse-live-1',
                      targetAddress: STELLAR_ACCOUNT,
                      questionType: 'wallet_activity',
                      budgetStroops: 6_000_000,
                    })
                    .catch(rejectDone);
                } else if (frame.startsWith('data: ')) {
                  const parsed = JSON.parse(
                    frame.slice('data: '.length)
                  ) as AuctionLifecycleEvent;
                  received.push(parsed);
                  if (parsed.stage === 'SETTLE') {
                    sseReq.destroy();
                    resolveDone();
                  }
                }
              }
            });
          }
        );
        sseReq.on('error', (err) => {
          if (received.some((e) => e.stage === 'SETTLE')) return;
          rejectDone(err);
        });
      });

      expect(received.map((e) => e.stage)).toEqual([
        'WANT',
        'BID',
        'AWARD',
        'ESCROW',
        'DELIVERED',
        'VERIFY',
        'SETTLE',
      ]);
    } finally {
      vi.unstubAllEnvs();
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      });
    }
  });
});
