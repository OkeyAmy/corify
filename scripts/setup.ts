import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import {
  DEFAULT_HORIZON_URL,
  DEFAULT_SOROBAN_TESTNET_RPC_URL,
  DEFAULT_TESTNET_PASSPHRASE,
  configFromEnv,
  loadDotEnv,
  validateSetup,
} from '../lib/config.js';

loadDotEnv();

const command = process.argv[2] ?? 'check';

if (command === 'keys') {
  await createLocalKeys();
} else if (command === 'check') {
  printChecks();
} else {
  process.stderr.write(
    `Unknown setup command "${command}". Use "check" or "keys".\n`
  );
  process.exitCode = 1;
}

async function createLocalKeys(): Promise<void> {
  const base = resolve('.corify/keys');
  await mkdir(base, { recursive: true });
  const buyer = await ensureKeypair(`${base}/buyer.json`);
  const ledger = await ensureKeypair(`${base}/ledger.json`);
  const seller = await ensureKeypair(`${base}/seller.json`);

  await updateEnvFile({
    STELLAR_HORIZON_URL: process.env.STELLAR_HORIZON_URL ?? DEFAULT_HORIZON_URL,
    STELLAR_SOROBAN_RPC_URL:
      process.env.STELLAR_SOROBAN_RPC_URL ?? DEFAULT_SOROBAN_TESTNET_RPC_URL,
    STELLAR_NETWORK_PASSPHRASE:
      process.env.STELLAR_NETWORK_PASSPHRASE ?? DEFAULT_TESTNET_PASSPHRASE,
    BUYER_KEYPAIR_PATH: buyer.path,
    LEDGER_KEYPAIR_PATH: ledger.path,
    SELLER_KEYPAIR_PATH: seller.path,
    SELLER_PUBLIC_KEY: seller.publicKey,
  });

  process.stdout.write('Created local Stellar testnet key files:\n');
  process.stdout.write(`BUYER_KEYPAIR_PATH=${buyer.path}\n`);
  process.stdout.write(`BUYER_PUBLIC_KEY=${buyer.publicKey}\n`);
  process.stdout.write(`LEDGER_KEYPAIR_PATH=${ledger.path}\n`);
  process.stdout.write(`LEDGER_PUBLIC_KEY=${ledger.publicKey}\n`);
  process.stdout.write(`SELLER_KEYPAIR_PATH=${seller.path}\n`);
  process.stdout.write(`SELLER_PUBLIC_KEY=${seller.publicKey}\n`);
  process.stdout.write('\nFund accounts on Stellar testnet via Friendbot:\n');
  process.stdout.write('pnpm run setup:fund\n');
  process.stdout.write(
    '\nDeploy stellar/contracts/intel-escrow to testnet and set STELLAR_ESCROW_CONTRACT_ID and STELLAR_ESCROW_ASSET_ID in .env.\n'
  );
}

async function ensureKeypair(
  path: string
): Promise<{ path: string; publicKey: string }> {
  if (existsSync(path)) {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as {
      secretKey?: string;
    };
    if (parsed.secretKey && StrKey.isValidEd25519SecretSeed(parsed.secretKey)) {
      const kp = Keypair.fromSecret(parsed.secretKey);
      return { path, publicKey: kp.publicKey() };
    }
  }
  await mkdir(dirname(path), { recursive: true });
  const keypair = Keypair.random();
  await writeFile(
    path,
    JSON.stringify(
      {
        publicKey: keypair.publicKey(),
        secretKey: keypair.secret(),
      },
      null,
      2
    ),
    { mode: 0o600 }
  );
  return { path, publicKey: keypair.publicKey() };
}

function printChecks(): void {
  const config = configFromEnv();
  const checks = validateSetup(config);
  for (const check of checks) {
    process.stdout.write(
      `${check.ok ? 'OK' : 'MISSING'} ${check.name} - ${check.detail}\n`
    );
  }
  if (checks.some((check) => !check.ok)) {
    process.exitCode = 1;
  }
}

async function updateEnvFile(updates: Record<string, string>): Promise<void> {
  const path = '.env';
  const existing = existsSync(path)
    ? (await readFile(path, 'utf8')).split('\n')
    : [];
  const seen = new Set<string>();
  const lines = existing.map((line) => {
    const match = /^\s*([A-Z0-9_]+)\s*=/.exec(line);
    if (!match) return line;
    const [, key] = match;
    if (!key) return line;
    if (!(key in updates)) return line;
    seen.add(key);
    return `${key}=${updates[key] ?? ''}`;
  });
  for (const [key, value] of Object.entries(updates)) {
    if (!seen.has(key)) lines.push(`${key}=${value}`);
  }
  await writeFile(
    path,
    `${lines.filter((line, index) => line.length > 0 || index < lines.length - 1).join('\n')}\n`,
    { mode: 0o600 }
  );
}
