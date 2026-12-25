import { describe, expect, it, vi } from 'vitest';
import { StellarIntelligenceClient } from '../lib/data.js';

const ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const CONTRACT_ID = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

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

  it('queries Soroban RPC getLedgerEntries and getEvents for SorobanScan', async () => {
    const rpcCalls: Array<{ method: string; params: unknown }> = [];
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          method: string;
          params: unknown;
        };
        rpcCalls.push({ method: body.method, params: body.params });
        if (body.method === 'getLedgerEntries') {
          return response({
            result: {
              entries: [{ key: 'AAAA', xdr: 'BBBB', lastModifiedLedgerSeq: 9 }],
              latestLedger: 20_000,
            },
          });
        }
        if (body.method === 'getEvents') {
          return response({
            result: {
              events: [
                { id: 'ev-1', ledger: 19_500 },
                { id: 'ev-2', ledger: 19_995 },
              ],
              latestLedger: 20_000,
            },
          });
        }
        throw new Error(`unexpected RPC method ${body.method}`);
      }
    );
    const client = new StellarIntelligenceClient(
      'https://horizon.stellar.org',
      fetchMock as typeof fetch,
      'https://soroban-testnet.stellar.org'
    );

    const activity = await client.getContractActivity(CONTRACT_ID);

    expect(activity).toEqual({
      ledgerEntryCount: 1,
      recentEventCount: 2,
      latestEventLedger: 19_995,
      hasInstanceStorage: true,
    });
    expect(rpcCalls.map((c) => c.method)).toEqual([
      'getLedgerEntries',
      'getEvents',
    ]);
  });

  it('validates Soroban contract IDs and Soroban RPC URL for contract_activity', async () => {
    const noRpc = new StellarIntelligenceClient(
      'https://horizon.stellar.org',
      fetch,
      ''
    );
    await expect(noRpc.getContractActivity(CONTRACT_ID)).rejects.toThrow(
      'STELLAR_SOROBAN_RPC_URL'
    );
    await expect(noRpc.getContractActivity(ISSUER)).rejects.toThrow(
      'Soroban C-contract'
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
