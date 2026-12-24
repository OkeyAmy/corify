import {
  DEFAULT_HORIZON_URL,
  DEFAULT_SOROBAN_TESTNET_RPC_URL,
} from '../../lib/config.js';
import type { MainnetDataClient } from '../../lib/data.js';
import {
  FixtureDataClient,
  StellarIntelligenceClient,
} from '../../lib/data.js';

export function agentDataClient(): MainnetDataClient {
  if (process.env.CORIFY_DATA_MODE === 'fixture') {
    return new FixtureDataClient();
  }
  return new StellarIntelligenceClient(
    process.env.STELLAR_HORIZON_URL ?? DEFAULT_HORIZON_URL,
    fetch,
    process.env.STELLAR_SOROBAN_RPC_URL ?? DEFAULT_SOROBAN_TESTNET_RPC_URL
  );
}
