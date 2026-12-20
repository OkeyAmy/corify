import { existsSync, readFileSync } from 'node:fs';
import { StrKey } from '@stellar/stellar-sdk';

export interface CorifyConfig {
  stellarHorizonUrl: string;
  stellarSorobanRpcUrl: string;
  stellarNetworkPassphrase: string;
  buyerKeypairPath: string;
  ledgerKeypairPath: string;
  sellerKeypairPath: string;
  sellerPublicKey: string;
  escrowContractId: string;
  escrowAssetId: string;
  dataMode: 'live' | 'fixture';
  settlementMode: 'live' | 'offline';
}

export interface SetupCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export const DEFAULT_HORIZON_URL = 'https://horizon.stellar.org';
export const DEFAULT_SOROBAN_TESTNET_RPC_URL =
  'https://soroban-testnet.stellar.org';
export const DEFAULT_TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

export function loadDotEnv(path = '.env'): void {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (key && process.env[key] === undefined) {
      process.env[key] = (rawValue ?? '').replace(/^["']|["']$/g, '');
    }
  }
}

export function configFromEnv(): CorifyConfig {
  return {
    stellarHorizonUrl: process.env.STELLAR_HORIZON_URL ?? DEFAULT_HORIZON_URL,
    stellarSorobanRpcUrl:
      process.env.STELLAR_SOROBAN_RPC_URL ?? DEFAULT_SOROBAN_TESTNET_RPC_URL,
    stellarNetworkPassphrase:
      process.env.STELLAR_NETWORK_PASSPHRASE ?? DEFAULT_TESTNET_PASSPHRASE,
    buyerKeypairPath: process.env.BUYER_KEYPAIR_PATH ?? '',
    ledgerKeypairPath: process.env.LEDGER_KEYPAIR_PATH ?? '',
    sellerKeypairPath: process.env.SELLER_KEYPAIR_PATH ?? '',
    sellerPublicKey: process.env.SELLER_PUBLIC_KEY ?? '',
    escrowContractId: process.env.STELLAR_ESCROW_CONTRACT_ID ?? '',
    escrowAssetId: process.env.STELLAR_ESCROW_ASSET_ID ?? '',
    dataMode: process.env.CORIFY_DATA_MODE === 'fixture' ? 'fixture' : 'live',
    settlementMode:
      process.env.CORIFY_SETTLEMENT_MODE === 'offline' ? 'offline' : 'live',
  };
}

export function validateSetup(config = configFromEnv()): Array<SetupCheck> {
  return [
    {
      name: 'STELLAR_HORIZON_URL',
      ok:
        config.dataMode === 'fixture' ||
        /^https?:\/\//.test(config.stellarHorizonUrl),
      detail:
        config.dataMode === 'fixture'
          ? 'fixture mode skips live Horizon reads'
          : 'required for WhaleTrace, DepthScan, and PulseCheck Horizon reads',
    },
    {
      name: 'STELLAR_SOROBAN_RPC_URL',
      ok:
        config.settlementMode === 'offline' ||
        (/^https?:\/\//.test(config.stellarSorobanRpcUrl) &&
          !/mainnet|pubnet/i.test(config.stellarSorobanRpcUrl)),
      detail:
        'required Stellar testnet Soroban RPC for escrow settlement; mainnet is refused by default',
    },
    {
      name: 'BUYER_KEYPAIR_PATH',
      ok:
        config.settlementMode === 'offline' ||
        keypairFileLooksValid(config.buyerKeypairPath),
      detail: 'buyer testnet Stellar secret key JSON file',
    },
    {
      name: 'LEDGER_KEYPAIR_PATH',
      ok:
        config.settlementMode === 'offline' ||
        keypairFileLooksValid(config.ledgerKeypairPath),
      detail: 'Ledger verifier testnet Stellar secret key JSON file',
    },
    {
      name: 'SELLER_PUBLIC_KEY',
      ok:
        config.settlementMode === 'offline' ||
        StrKey.isValidEd25519PublicKey(config.sellerPublicKey),
      detail: 'seller payout Stellar G-address',
    },
    {
      name: 'SELLER_KEYPAIR_PATH',
      ok:
        config.settlementMode === 'offline' ||
        keypairFileLooksValid(config.sellerKeypairPath),
      detail:
        'seller testnet keypair retained locally for funding/inspection; settlement only needs public key',
    },
    {
      name: 'STELLAR_ESCROW_CONTRACT_ID',
      ok:
        config.settlementMode === 'offline' ||
        StrKey.isValidContract(config.escrowContractId),
      detail: 'deployed Soroban intel-escrow contract ID (C...)',
    },
    {
      name: 'STELLAR_ESCROW_ASSET_ID',
      ok:
        config.settlementMode === 'offline' ||
        StrKey.isValidContract(config.escrowAssetId),
      detail: 'SEP-41 USDC or native XLM SAC contract ID (C...)',
    },
  ];
}

function keypairFileLooksValid(path: string): boolean {
  if (!path || !existsSync(path)) return false;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
      secretKey?: unknown;
    };
    return (
      typeof parsed.secretKey === 'string' &&
      StrKey.isValidEd25519SecretSeed(parsed.secretKey)
    );
  } catch {
    return false;
  }
}
