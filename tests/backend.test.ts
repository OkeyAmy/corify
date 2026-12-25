import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp, parseWant } from '../backend/server.js';

const STELLAR_ACCOUNT =
  'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const SOROBAN_CONTRACT =
  'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

describe('Corify backend', () => {
  it('exposes health and catalog endpoints', async () => {
    const app = createApp();

    const health = await request(app).get('/health').expect(200);
    const catalog = await request(app).get('/catalog').expect(200);

    expect(health.body.service).toBe('corify');
    expect(health.body.network).toBe('stellar');
    expect(
      catalog.body.map((entry: { sellerId: string }) => entry.sellerId)
    ).toEqual(['whaletrace', 'depthscan', 'pulsecheck', 'sorobanscan']);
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
    expect(() =>
      parseWant({
        targetAddress: STELLAR_ACCOUNT,
        questionType: 'contract_activity',
        budgetStroops: 6_000_000,
      })
    ).toThrow('Soroban C-contract');
    expect(
      parseWant({
        targetAddress: SOROBAN_CONTRACT,
        questionType: 'contract_activity',
        budgetStroops: 6_000_000,
      }).questionType
    ).toBe('contract_activity');
  });
});
