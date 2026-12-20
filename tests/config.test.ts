import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { validateSetup } from '../lib/config.js';

describe('Stellar setup validation', () => {
  it('reports missing live keys clearly', () => {
    const checks = validateSetup({
      stellarHorizonUrl: '',
      stellarSorobanRpcUrl: 'https://soroban-testnet.stellar.org',
      stellarNetworkPassphrase: 'Test SDF Network ; September 2015',
      buyerKeypairPath: '',
      ledgerKeypairPath: '',
      sellerKeypairPath: '',
      sellerPublicKey: '',
      escrowContractId: '',
      escrowAssetId: '',
      dataMode: 'live',
      settlementMode: 'live',
    });

    const missing = checks
      .filter((check) => !check.ok)
      .map((check) => check.name);
    expect(missing).toContain('STELLAR_HORIZON_URL');
    expect(missing).toContain('BUYER_KEYPAIR_PATH');
    expect(missing).toContain('SELLER_PUBLIC_KEY');
    expect(missing).toContain('STELLAR_ESCROW_CONTRACT_ID');
    expect(missing).toContain('STELLAR_ESCROW_ASSET_ID');
  });

  it('accepts locally generated Stellar keypair files and contract IDs in live mode', () => {
    const dir = mkdtempSync(join(tmpdir(), 'corify-stellar-test-'));
    const buyer = Keypair.random();
    const ledger = Keypair.random();
    const seller = Keypair.random();
    writeFileSync(
      join(dir, 'buyer.json'),
      JSON.stringify({
        publicKey: buyer.publicKey(),
        secretKey: buyer.secret(),
      })
    );
    writeFileSync(
      join(dir, 'ledger.json'),
      JSON.stringify({
        publicKey: ledger.publicKey(),
        secretKey: ledger.secret(),
      })
    );
    writeFileSync(
      join(dir, 'seller.json'),
      JSON.stringify({
        publicKey: seller.publicKey(),
        secretKey: seller.secret(),
      })
    );

    const escrowContractId = StrKey.encodeContract(Buffer.alloc(32, 1));
    const escrowAssetId = StrKey.encodeContract(Buffer.alloc(32, 2));

    const checks = validateSetup({
      stellarHorizonUrl: 'https://horizon.stellar.org',
      stellarSorobanRpcUrl: 'https://soroban-testnet.stellar.org',
      stellarNetworkPassphrase: 'Test SDF Network ; September 2015',
      buyerKeypairPath: join(dir, 'buyer.json'),
      ledgerKeypairPath: join(dir, 'ledger.json'),
      sellerKeypairPath: join(dir, 'seller.json'),
      sellerPublicKey: seller.publicKey(),
      escrowContractId,
      escrowAssetId,
      dataMode: 'live',
      settlementMode: 'live',
    });

    expect(checks.every((check) => check.ok)).toBe(true);
  });
});
