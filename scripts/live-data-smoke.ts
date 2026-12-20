import { DEFAULT_HORIZON_URL, loadDotEnv } from '../lib/config.js';
import { StellarIntelligenceClient } from '../lib/data.js';

loadDotEnv();

const horizonUrl = process.env.STELLAR_HORIZON_URL ?? DEFAULT_HORIZON_URL;
const wallet =
  process.env.DEMO_WALLET_ADDRESS ??
  'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const asset =
  process.env.DEMO_TOKEN_ASSET ??
  'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

const client = new StellarIntelligenceClient(horizonUrl);

const walletActivity = await client.getWalletActivity(wallet);
process.stdout.write(
  `OK WhaleTrace wallet=${wallet} balanceStroops=${String(walletActivity.balanceStroops)} txCount24h=${String(walletActivity.txCount24h)} largestTxStroops=${String(walletActivity.largestTxStroops)}\n`
);

const depth = await client.getTokenDepth(asset);
process.stdout.write(
  `OK DepthScan asset=${asset} price=${String(depth.price)} volume24h=${String(depth.volume24h)} liquidity=${String(depth.liquidity)}\n`
);

const momentum = await client.getHolderMomentum(asset);
process.stdout.write(
  `OK PulseCheck asset=${asset} holderCount=${String(momentum.holderCount)} sampled=${String(momentum.sampledLargestAccounts)} growthRate=${String(momentum.growthRate)}\n`
);
