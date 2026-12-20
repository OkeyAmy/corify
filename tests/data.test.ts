import { describe, expect, it, vi } from 'vitest';
import { StellarIntelligenceClient } from '../lib/data.js';

const ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

describe('StellarIntelligenceClient', () => {
  it('queries Horizon order_book and trade_aggregations for DepthScan', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/order_book')) {
        return response({
          bids: [{ price: '0.9990', amount: '1200.5' }],
          asks: [{ price: '1.0010', amount: '800.5' }],
        });
      }
      if (url.includes('/trade_aggregations')) {
        return response({
          _embedded: {
            records: [{ counter_volume: '2500.25' }, { counter_volume: '500' }],
          },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const client = new StellarIntelligenceClient(
      'https://horizon.stellar.org',
      fetchMock as typeof fetch
    );

    const depth = await client.getTokenDepth(`USDC:${ISSUER}`);

    expect(depth).toEqual({ price: 1, volume24h: 3000.25, liquidity: 2001 });
    expect(fetchMock.mock.calls.length).toBe(2);
  });

  it('queries Horizon accounts and payments for WhaleTrace', async () => {
    const nowIso = new Date().toISOString();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(`/accounts/${ISSUER}`)) {
        return response({
          balances: [{ asset_type: 'native', balance: '42.5000000' }],
        });
      }
      if (url.includes(`/accounts/${ISSUER}/payments`)) {
        return response({
          _embedded: {
            records: [
              { created_at: nowIso, amount: '12.0000000' },
              { created_at: nowIso, amount: '3.5000000' },
            ],
          },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const client = new StellarIntelligenceClient(
      'https://horizon.stellar.org',
      fetchMock as typeof fetch
    );

    const activity = await client.getWalletActivity(ISSUER);

    expect(activity).toEqual({
      balanceStroops: 425_000_000,
      txCount24h: 2,
      largestTxStroops: 120_000_000,
    });
  });

  it('requires a Horizon URL for live reads', async () => {
    const client = new StellarIntelligenceClient('');

    await expect(client.getWalletActivity(ISSUER)).rejects.toThrow(
      'STELLAR_HORIZON_URL'
    );
  });
});

function response(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as Response;
}
