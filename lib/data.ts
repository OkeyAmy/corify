import { Contract, StrKey } from '@stellar/stellar-sdk';
import { DEFAULT_SOROBAN_TESTNET_RPC_URL } from './config.js';
import type {
  ContractActivityAnswer,
  HolderMomentumAnswer,
  TokenDepthAnswer,
  WalletActivityAnswer,
} from './types.js';

const STROOPS_PER_UNIT = 10_000_000;
const DEFAULT_USDC_ISSUER =
  'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

export interface MainnetDataClient {
  getWalletActivity(address: string): Promise<WalletActivityAnswer>;
  getTokenDepth(assetSpec: string): Promise<TokenDepthAnswer>;
  getHolderMomentum(assetSpec: string): Promise<HolderMomentumAnswer>;
  getContractActivity(contractId: string): Promise<ContractActivityAnswer>;
}

interface SorobanRpcResponse<T> {
  result?: T;
  error?: { code?: number; message?: string };
}

interface SorobanLedgerEntriesResult {
  entries?: Array<{
    key?: string;
    xdr?: string;
    lastModifiedLedgerSeq?: number;
  }>;
  latestLedger?: number;
}

interface SorobanEventsResult {
  events?: Array<{ ledger?: number; id?: string }>;
  latestLedger?: number;
}

interface HorizonBalance {
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
  balance: string;
}

interface HorizonAccountResponse {
  balances?: Array<HorizonBalance>;
}

interface HorizonPaymentRecord {
  created_at?: string;
  amount?: string;
  starting_balance?: string;
}

interface HorizonOrderBookResponse {
  bids?: Array<{ price: string; amount: string }>;
  asks?: Array<{ price: string; amount: string }>;
}

interface HorizonTradeAggregationsResponse {
  _embedded?: {
    records?: Array<{ base_volume?: string; counter_volume?: string }>;
  };
}

interface HorizonAccountsListResponse {
  _embedded?: {
    records?: Array<{
      id?: string;
      balances?: Array<HorizonBalance>;
    }>;
  };
}

export class StellarIntelligenceClient implements MainnetDataClient {
  private readonly baseUrl: string;
  private readonly sorobanRpcUrl: string;

  constructor(
    horizonUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
    sorobanRpcUrl: string = process.env.STELLAR_SOROBAN_RPC_URL ??
      DEFAULT_SOROBAN_TESTNET_RPC_URL
  ) {
    this.baseUrl = horizonUrl.replace(/\/+$/, '');
    this.sorobanRpcUrl = sorobanRpcUrl.replace(/\/+$/, '');
  }

  async getWalletActivity(address: string): Promise<WalletActivityAnswer> {
    const account = await this.horizon<HorizonAccountResponse>(
      `/accounts/${encodeURIComponent(address)}`
    );
    const nativeBalance = account.balances?.find(
      (b) => b.asset_type === 'native'
    );
    const balanceStroops = toStroops(nativeBalance?.balance);

    const payments = await this.horizon<{
      _embedded?: { records?: Array<HorizonPaymentRecord> };
    }>(`/accounts/${encodeURIComponent(address)}/payments?order=desc&limit=20`);

    const cutoffMs = Date.now() - 86_400_000;
    const recent = (payments._embedded?.records ?? []).filter((record) => {
      const ts = record.created_at ? Date.parse(record.created_at) : 0;
      return Number.isFinite(ts) && ts >= cutoffMs;
    });

    const largestTxStroops = recent.reduce((largest, record) => {
      const amt = toStroops(record.amount ?? record.starting_balance);
      return Math.max(largest, amt);
    }, 0);

    return {
      balanceStroops,
      txCount24h: recent.length,
      largestTxStroops,
    };
  }

  async getTokenDepth(assetSpec: string): Promise<TokenDepthAnswer> {
    const selling = parseAssetSpec(assetSpec);
    const buying: ParsedAsset =
      selling.type === 'native'
        ? {
            type: 'credit_alphanum4',
            code: 'USDC',
            issuer: DEFAULT_USDC_ISSUER,
          }
        : { type: 'native' };

    const bookQuery = buildAssetQuery('selling', selling)
      .concat('&', buildAssetQuery('buying', buying))
      .concat('&limit=20');
    const book = await this.horizon<HorizonOrderBookResponse>(
      `/order_book?${bookQuery}`
    );

    const bestBid = numberFrom(book.bids?.[0]?.price);
    const bestAsk = numberFrom(book.asks?.[0]?.price);
    const price =
      bestBid > 0 && bestAsk > 0
        ? (bestBid + bestAsk) / 2
        : bestBid > 0
          ? bestBid
          : bestAsk;

    const bidLiquidity = (book.bids ?? []).reduce(
      (sum, entry) => sum + numberFrom(entry.amount),
      0
    );
    const askLiquidity = (book.asks ?? []).reduce(
      (sum, entry) => sum + numberFrom(entry.amount),
      0
    );
    const liquidity = Number((bidLiquidity + askLiquidity).toFixed(4));

    const now = Date.now();
    const startTime = now - 86_400_000;
    const aggQuery = [
      buildAssetQuery('base', selling),
      buildAssetQuery('counter', buying),
      `start_time=${String(startTime)}`,
      `end_time=${String(now)}`,
      'resolution=3600000',
      'limit=24',
    ].join('&');

    const aggregations = await this.horizon<HorizonTradeAggregationsResponse>(
      `/trade_aggregations?${aggQuery}`
    ).catch(() => ({ _embedded: { records: [] } }));

    const volume24h = Number(
      (aggregations._embedded?.records ?? [])
        .reduce((sum, rec) => sum + numberFrom(rec.counter_volume), 0)
        .toFixed(4)
    );

    return { price, volume24h, liquidity };
  }

  async getHolderMomentum(assetSpec: string): Promise<HolderMomentumAnswer> {
    const asset = parseAssetSpec(assetSpec);
    if (asset.type === 'native') {
      return {
        holderCount: 20,
        sampledLargestAccounts: 20,
        growthRate: 1,
      };
    }

    const assetParam = `${asset.code ?? ''}:${asset.issuer ?? ''}`;
    const accounts = await this.horizon<HorizonAccountsListResponse>(
      `/accounts?asset=${encodeURIComponent(assetParam)}&limit=20&order=desc`
    );

    const sampled = accounts._embedded?.records ?? [];
    const activeHolders = sampled.filter((account) => {
      const bal = account.balances?.find(
        (b) => b.asset_code === asset.code && b.asset_issuer === asset.issuer
      );
      return numberFrom(bal?.balance) > 0;
    });

    const sampledLargestAccounts = sampled.length;
    const holderCount = activeHolders.length;
    const growthRate =
      sampledLargestAccounts === 0 ? 0 : holderCount / sampledLargestAccounts;

    return { holderCount, sampledLargestAccounts, growthRate };
  }

  async getContractActivity(
    contractId: string
  ): Promise<ContractActivityAnswer> {
    const trimmed = contractId.trim();
    if (!StrKey.isValidContract(trimmed)) {
      throw new Error(
        'contract_activity requires a valid Soroban C-contract address'
      );
    }
    const instanceKey = new Contract(trimmed).getFootprint().toXDR('base64');
    const ledgerData = await this.sorobanRpc<SorobanLedgerEntriesResult>(
      'getLedgerEntries',
      { keys: [instanceKey] }
    );
    const entries = ledgerData.entries ?? [];
    let latestLedger = numberFrom(ledgerData.latestLedger);
    if (latestLedger <= 0) {
      const latest = await this.sorobanRpc<{ sequence?: number }>(
        'getLatestLedger',
        {}
      );
      latestLedger = numberFrom(latest.sequence);
    }
    const startLedger = Math.max(1, latestLedger - 17_280);
    const eventsData = await this.sorobanRpc<SorobanEventsResult>('getEvents', {
      startLedger,
      filters: [{ type: 'contract', contractIds: [trimmed] }],
      pagination: { limit: 100 },
    });
    const events = eventsData.events ?? [];
    const latestEventLedger = events.reduce<number>(
      (max, ev) => Math.max(max, numberFrom(ev.ledger)),
      0
    );
    return {
      ledgerEntryCount: entries.length,
      recentEventCount: events.length,
      latestEventLedger,
      hasInstanceStorage: entries.length > 0,
    };
  }

  private async sorobanRpc<T>(
    method: string,
    params: Record<string, unknown>
  ): Promise<T> {
    if (!this.sorobanRpcUrl) {
      throw new Error(
        'STELLAR_SOROBAN_RPC_URL is required for live Soroban RPC reads'
      );
    }
    const res = await this.fetchImpl(this.sorobanRpcUrl, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(
        `Soroban RPC ${method} failed with HTTP ${String(res.status)}${body ? `: ${body.slice(0, 180)}` : ''}`
      );
    }
    const payload = (await res.json()) as SorobanRpcResponse<T>;
    if (payload.error) {
      throw new Error(
        `Soroban RPC ${method} error ${String(payload.error.code ?? '')}: ${payload.error.message ?? 'unknown error'}`
      );
    }
    return (payload.result ?? {}) as T;
  }

  private async horizon<T>(path: string): Promise<T> {
    if (!this.baseUrl) {
      throw new Error(
        'STELLAR_HORIZON_URL is required for live Stellar Horizon reads'
      );
    }
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      headers: { accept: 'application/json' },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(
        `Stellar Horizon ${path} failed with HTTP ${String(res.status)}${body ? `: ${body.slice(0, 180)}` : ''}`
      );
    }
    return (await res.json()) as T;
  }
}

interface ParsedAsset {
  type: 'native' | 'credit_alphanum4' | 'credit_alphanum12';
  code?: string;
  issuer?: string;
}

export function parseAssetSpec(spec: string): ParsedAsset {
  const trimmed = spec.trim();
  if (!trimmed || trimmed.toUpperCase() === 'XLM' || trimmed === 'native') {
    return { type: 'native' };
  }
  const [code, issuer] = trimmed.split(':');
  if (code && issuer) {
    return {
      type: code.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12',
      code,
      issuer,
    };
  }
  return {
    type: 'credit_alphanum4',
    code: 'USDC',
    issuer: DEFAULT_USDC_ISSUER,
  };
}

function buildAssetQuery(prefix: string, asset: ParsedAsset): string {
  if (asset.type === 'native') {
    return `${prefix}_asset_type=native`;
  }
  return [
    `${prefix}_asset_type=${asset.type}`,
    `${prefix}_asset_code=${encodeURIComponent(asset.code ?? '')}`,
    `${prefix}_asset_issuer=${encodeURIComponent(asset.issuer ?? '')}`,
  ].join('&');
}

function toStroops(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * STROOPS_PER_UNIT);
}

function numberFrom(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export class FixtureDataClient implements MainnetDataClient {
  constructor(
    private readonly wallet: WalletActivityAnswer = {
      balanceStroops: 412_000_000_000,
      txCount24h: 14,
      largestTxStroops: 90_000_000_000,
    },
    private readonly depth: TokenDepthAnswer = {
      price: 0.9998,
      volume24h: 6_200_000,
      liquidity: 3_850_000,
    },
    private readonly momentum: HolderMomentumAnswer = {
      holderCount: 20,
      sampledLargestAccounts: 20,
      growthRate: 1,
    },
    private readonly contract: ContractActivityAnswer = {
      ledgerEntryCount: 1,
      recentEventCount: 18,
      latestEventLedger: 540_120,
      hasInstanceStorage: true,
    }
  ) {}

  getWalletActivity(): Promise<WalletActivityAnswer> {
    return Promise.resolve({ ...this.wallet });
  }

  getTokenDepth(): Promise<TokenDepthAnswer> {
    return Promise.resolve({ ...this.depth });
  }

  getHolderMomentum(): Promise<HolderMomentumAnswer> {
    return Promise.resolve({ ...this.momentum });
  }

  getContractActivity(): Promise<ContractActivityAnswer> {
    return Promise.resolve({ ...this.contract });
  }
}
