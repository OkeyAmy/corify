import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';
import type { xdr } from '@stellar/stellar-sdk';
import {
  DEFAULT_SOROBAN_TESTNET_RPC_URL,
  DEFAULT_TESTNET_PASSPHRASE,
} from '../lib/config.js';
import type {
  AwardMessage,
  SettlementClient,
  SettlementReceipt,
} from '../lib/types.js';

const STROOPS_PER_UNIT = 10_000_000;
const STELLAR_EXPERT_TESTNET_TX = 'https://stellar.expert/explorer/testnet/tx';

export class DemoSettlementClient implements SettlementClient {
  private counter = 0;

  deposit(award: AwardMessage): Promise<SettlementReceipt> {
    return Promise.resolve(this.receipt('deposit', award));
  }

  release(): Promise<SettlementReceipt> {
    return Promise.resolve(this.receipt('release'));
  }

  refund(): Promise<SettlementReceipt> {
    return Promise.resolve(this.receipt('refund'));
  }

  private receipt(
    action: SettlementReceipt['action'],
    award?: AwardMessage
  ): SettlementReceipt {
    this.counter += 1;
    const signature = `offline-${action}-${this.counter.toString().padStart(2, '0')}`;
    const base: SettlementReceipt = {
      action,
      signature,
      explorerUrl: `${STELLAR_EXPERT_TESTNET_TX}/${signature}`,
    };
    if (action === 'deposit') {
      return {
        ...base,
        paymentUrl: buildStellarPayUri({
          destination:
            award?.escrowReference ??
            'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
          amountStroops: award?.priceStroops ?? 0,
          memo: `Corify ${award?.requestId ?? 'offline'}`,
        }),
      };
    }
    return base;
  }
}

export class EnvGuardedSettlementClient implements SettlementClient {
  private live?: Promise<StellarEscrowSettlementClient>;

  async deposit(award: AwardMessage): Promise<SettlementReceipt> {
    return (await this.client()).deposit(award);
  }

  async release(award: AwardMessage): Promise<SettlementReceipt> {
    return (await this.client()).release(award);
  }

  async refund(award: AwardMessage): Promise<SettlementReceipt> {
    return (await this.client()).refund(award);
  }

  private client(): Promise<StellarEscrowSettlementClient> {
    this.live ??= StellarEscrowSettlementClient.fromEnv();
    return this.live;
  }
}

export class StellarEscrowSettlementClient implements SettlementClient {
  private readonly server: rpc.Server;
  private readonly contract: Contract;
  private readonly jobIds = new Map<string, bigint>();

  constructor(
    rpcUrl: string,
    private readonly networkPassphrase: string,
    contractId: string,
    private readonly assetId: string,
    private readonly buyer: Keypair,
    private readonly sellerPublicKey: string,
    private readonly deadlineLedgerOffset = 120
  ) {
    assertTestnet(rpcUrl);
    this.server = new rpc.Server(rpcUrl);
    this.contract = new Contract(contractId);
  }

  static async fromEnv(): Promise<StellarEscrowSettlementClient> {
    const buyerPath = requiredEnv('BUYER_KEYPAIR_PATH');
    const sellerPublicKey = requiredEnv('SELLER_PUBLIC_KEY');
    if (!StrKey.isValidEd25519PublicKey(sellerPublicKey)) {
      throw new Error('SELLER_PUBLIC_KEY must be a valid Stellar G-address');
    }
    const contractId = requiredEnv('STELLAR_ESCROW_CONTRACT_ID');
    const assetId = requiredEnv('STELLAR_ESCROW_ASSET_ID');
    const rpcUrl =
      process.env.STELLAR_SOROBAN_RPC_URL ?? DEFAULT_SOROBAN_TESTNET_RPC_URL;
    const networkPassphrase =
      process.env.STELLAR_NETWORK_PASSPHRASE ?? DEFAULT_TESTNET_PASSPHRASE;

    return new StellarEscrowSettlementClient(
      rpcUrl,
      networkPassphrase,
      contractId,
      assetId,
      await loadKeypairFile(buyerPath),
      sellerPublicKey
    );
  }

  async deposit(award: AwardMessage): Promise<SettlementReceipt> {
    const latestLedger = await this.server.getLatestLedger();
    const deadlineLedger = latestLedger.sequence + this.deadlineLedgerOffset;
    const queryHash = hashToBytes32(
      `${award.requestId}:${award.escrowReference}`
    );

    const { hash, returnValue } = await this.invoke(this.buyer, 'create_job', [
      new Address(this.buyer.publicKey()).toScVal(),
      new Address(this.sellerPublicKey).toScVal(),
      new Address(this.assetId).toScVal(),
      nativeToScVal(BigInt(award.priceStroops), { type: 'i128' }),
      nativeToScVal(queryHash, { type: 'bytes' }),
      nativeToScVal(deadlineLedger, { type: 'u32' }),
    ]);

    if (returnValue) {
      const parsedId = scValToNative(returnValue) as bigint | number;
      this.jobIds.set(award.escrowReference, BigInt(parsedId));
    }

    return {
      ...receipt('deposit', hash),
      paymentUrl: buildStellarPayUri({
        destination: this.sellerPublicKey,
        amountStroops: award.priceStroops,
        memo: `Award ${award.requestId.slice(0, 18)}`,
      }),
    };
  }

  async release(award: AwardMessage): Promise<SettlementReceipt> {
    const jobId = this.jobIds.get(award.escrowReference) ?? 1n;
    const { hash } = await this.invoke(this.buyer, 'release_escrow', [
      new Address(this.buyer.publicKey()).toScVal(),
      nativeToScVal(jobId, { type: 'u64' }),
    ]);
    return receipt('release', hash);
  }

  async refund(award: AwardMessage): Promise<SettlementReceipt> {
    const jobId = this.jobIds.get(award.escrowReference) ?? 1n;
    const { hash } = await this.invoke(this.buyer, 'refund_expired', [
      new Address(this.buyer.publicKey()).toScVal(),
      nativeToScVal(jobId, { type: 'u64' }),
    ]);
    return receipt('refund', hash);
  }

  private async invoke(
    signer: Keypair,
    method: string,
    args: Array<xdr.ScVal>
  ): Promise<{ hash: string; returnValue?: xdr.ScVal }> {
    const account = await this.server.getAccount(signer.publicKey());
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(30)
      .build();

    const prepared = await this.server.prepareTransaction(tx);
    prepared.sign(signer);
    const sent = await this.server.sendTransaction(prepared);
    if (sent.status === 'ERROR') {
      throw new Error(`Soroban ${method} submission failed: ${sent.hash}`);
    }

    for (let attempt = 0; attempt < 20; attempt += 1) {
      const result = await this.server.getTransaction(sent.hash);
      if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return result.returnValue
          ? { hash: sent.hash, returnValue: result.returnValue }
          : { hash: sent.hash };
      }
      if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new Error(`Soroban ${method} transaction failed: ${sent.hash}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    throw new Error(`Soroban ${method} confirmation timed out: ${sent.hash}`);
  }
}

export function buildStellarPayUri(input: {
  destination: string;
  amountStroops: number;
  memo: string;
  assetCode?: string;
  assetIssuer?: string;
}): string {
  const params = new URLSearchParams({
    destination: input.destination,
    amount: (input.amountStroops / STROOPS_PER_UNIT).toFixed(7),
    memo: input.memo.slice(0, 28),
    memo_type: 'MEMO_TEXT',
  });
  if (input.assetCode && input.assetIssuer) {
    params.set('asset_code', input.assetCode);
    params.set('asset_issuer', input.assetIssuer);
  }
  return `web+stellar:pay?${params.toString()}`;
}

export function hashToBytes32(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function receipt(
  action: SettlementReceipt['action'],
  signature: string
): SettlementReceipt {
  return {
    action,
    signature,
    explorerUrl: `${STELLAR_EXPERT_TESTNET_TX}/${signature}`,
  };
}

async function loadKeypairFile(path: string): Promise<Keypair> {
  const raw = JSON.parse(await readFile(path, 'utf8')) as {
    secretKey?: string;
  };
  if (!raw.secretKey || !StrKey.isValidEd25519SecretSeed(raw.secretKey)) {
    throw new Error(`Invalid Stellar secret key file: ${path}`);
  }
  return Keypair.fromSecret(raw.secretKey);
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is required for live Stellar testnet Soroban settlement`
    );
  }
  return value;
}

function assertTestnet(url: string): void {
  if (process.env.ALLOW_MAINNET === '1') return;
  if (/mainnet|pubnet/i.test(url)) {
    throw new Error(`Refusing settlement on mainnet RPC: ${url}`);
  }
}
