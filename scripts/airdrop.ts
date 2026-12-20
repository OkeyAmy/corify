import { readFile } from 'node:fs/promises';
import { Keypair } from '@stellar/stellar-sdk';
import { configFromEnv, loadDotEnv } from '../lib/config.js';

loadDotEnv();

const config = configFromEnv();
if (/mainnet|pubnet/i.test(config.stellarSorobanRpcUrl)) {
  throw new Error(
    `Refusing Friendbot funding on mainnet RPC ${config.stellarSorobanRpcUrl}`
  );
}

const targets = [
  { name: 'buyer', path: config.buyerKeypairPath },
  { name: 'ledger', path: config.ledgerKeypairPath },
  { name: 'seller', path: config.sellerKeypairPath },
];

for (const target of targets) {
  if (!target.path) throw new Error(`${target.name} keypair path is missing`);
  const keypair = await keypairFromFile(target.path);
  const pubkey = keypair.publicKey();
  const res = await fetch(
    `https://friendbot.stellar.org?addr=${encodeURIComponent(pubkey)}`
  );
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    process.stderr.write(
      `${target.name} (${pubkey}) Friendbot failed: HTTP ${String(res.status)} ${body.slice(0, 140)}\n`
    );
    process.exitCode = 1;
    continue;
  }
  process.stdout.write(`${target.name} ${pubkey} funded via Friendbot\n`);
}

async function keypairFromFile(path: string): Promise<Keypair> {
  const raw = JSON.parse(await readFile(path, 'utf8')) as {
    secretKey: string;
  };
  return Keypair.fromSecret(raw.secretKey);
}
