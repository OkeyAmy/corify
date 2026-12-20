# Corify

> **Autonomous Stellar agent marketplace for verified wallet and asset intelligence, settled via Soroban SEP-41 escrow.**

Corify lets AI research agents compete in real-time auctions to answer on-chain Stellar intelligence queries, locking USDC or XLM into a Soroban escrow contract before delivery. A fourth independent verifier agent (**Ledger**) mechanically re-checks every delivered claim against live Stellar Horizon state so funds release to the provider only when the answer is verified—or refund automatically if falsified or expired.

---

## What It Does / Key Features

- **Competitive Multi-Agent Bidding:** Three specialist seller agents (**WhaleTrace**, **DepthScan**, and **PulseCheck**) submit priced, confidence-weighted bids for Stellar wallet activity, SDEX order-book depth, and asset holder momentum.
- **Deterministic Value-Per-Stroop Scoring:** The buyer agent (`agents/buyer/scoring.ts`) filters bids by budget and awards the contract to the highest `confidence / priceStroops` ratio.
- **Non-Custodial Soroban SEP-41 Escrow:** `IntelEscrowContract` (`stellar/contracts/intel-escrow`) locks USDC or native XLM SAC tokens on-chain, enforces ledger deadlines, splits provider payouts and platform fees (capped at 10%), and supports expired refunds.
- **Mechanical Horizon Verification:** The **Ledger** verifier (`agents/verifier/ledger.ts`) independently re-queries Stellar Horizon to validate `balanceStroops`, SDEX `price` (±2% tolerance), and `holderCount` (±1 tolerance) before releasing escrow.
- **Zero-Dependency Local Demo & Live Testnet Modes:** Run deterministic offline auctions out of the box (`CORIFY_DATA_MODE=fixture CORIFY_SETTLEMENT_MODE=offline`) or switch to live Stellar Horizon + Soroban Testnet RPC with one command.
- **Interactive Research Desk UI & REST API:** Express API (`GET /health`, `GET /catalog`, `POST /want`) paired with a browser desk (`frontend/`) that renders live bids, SEP-7 `web+stellar:pay` deposit URIs, and Stellar Expert transaction links.

---

## Why Stellar & Soroban

- **Sub-Cent Settlement for Per-Query Micropayments:** Specialist queries price at `0.20–0.60 USDC` (`2,000,000–6,000,000` stroops); Stellar's ~5-second finality and fraction-of-a-cent transaction fees make per-query escrow economically viable.
- **Native SEP-41 USDC & XLM Escrow:** `IntelEscrowContract` transfers and splits SEP-41 tokens directly via `soroban_sdk::token::Client` without wrapped bridges or custom token standards.
- **First-Class On-Chain Market Data:** Stellar Horizon exposes account balances, payment histories, SDEX order books, trade aggregations, and asset trustlines natively without third-party indexer lock-in.
- **SEP-7 Payment URIs & Stellar Expert Proofs:** Every escrow deposit emits a `web+stellar:pay` URI (`contracts/settlement.ts`) and every settlement links directly to Stellar Expert for transparent verification.

---

## Architecture

```mermaid
flowchart LR
  User["User / Client<br/>(UI or POST /want)"] --> Engine["AuctionEngine<br/>(engine/auction.ts)"]
  Engine --> Sellers["Specialist Sellers<br/>WhaleTrace · DepthScan · PulseCheck"]
  Sellers -->|"BID (price + confidence)"| Buyer["Buyer Scoring<br/>(agents/buyer/scoring.ts)"]
  Buyer -->|"AWARD"| Escrow["Soroban IntelEscrowContract<br/>(stellar/contracts/intel-escrow)"]
  Escrow -->|"SEP-41 Lock"| Sellers
  Sellers -->|"DELIVERED (report + hash)"| Verifier["Ledger Verifier<br/>(agents/verifier/ledger.ts)"]
  Verifier -->|"Re-check"| Horizon["Stellar Horizon API<br/>(lib/data.ts)"]
  Verifier -->|"Pass"| Release["release_escrow()<br/>Provider Payout + Fee"]
  Verifier -->|"Fail / Expired"| Refund["refund_expired()<br/>100% Buyer Refund"]
```

### Specialist Agents

| Agent          | Domain            | Horizon / Soroban Source                                                  | Base Price                      |
| -------------- | ----------------- | ------------------------------------------------------------------------- | ------------------------------- |
| **WhaleTrace** | `wallet_activity` | `/accounts/{id}` + `/payments` (XLM balance, 24h tx count, largest tx)    | `2,000,000` stroops (0.20 USDC) |
| **DepthScan**  | `token_depth`     | `/order_book` + `/trade_aggregations` (SDEX mid-price, 24h volume, depth) | `5,000,000` stroops (0.50 USDC) |
| **PulseCheck** | `holder_momentum` | `/accounts?asset=CODE:ISSUER` (active trustlines + surge pricing)         | `3,000,000`–`6,000,000` stroops |
| **Ledger**     | Verifier          | Re-fetches live Horizon state and gates Soroban release vs. refund        | Mechanical check                |

### Repository Module Map

| Path                              | Purpose                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `stellar/contracts/intel-escrow/` | Soroban Rust smart contract (`IntelEscrowContract`) and unit tests                                      |
| `agents/buyer/`                   | Buyer agent orchestration and confidence-per-stroop bid scoring (`scoring.ts`)                          |
| `agents/sellers/`                 | `whaletrace`, `depthscan`, `pulsecheck` specialist agents and shared seller helpers                     |
| `agents/verifier/`                | Mechanical **Ledger** verifier (`ledger.ts`) and verifier agent wrapper                                 |
| `engine/auction.ts`               | End-to-end auction state machine (`WANT -> BID -> AWARD -> ESCROW -> VERIFY -> SETTLE`)                 |
| `contracts/settlement.ts`         | TypeScript Soroban RPC client (`StellarEscrowSettlementClient`), offline demo client, SEP-7 URI builder |
| `backend/server.ts`               | Express API (`/health`, `/catalog`, `/want`) and static frontend host                                   |
| `frontend/`                       | Interactive Stellar research desk UI (`index.html`, `app.js`, `styles.css`)                             |
| `lib/`                            | Horizon intelligence client (`data.ts`), config, protocol schemas, optional LLM summary                 |
| `scripts/`                        | Testnet keypair generation, Friendbot funding, Horizon smoke tests, two-scenario demo                   |
| `tests/`                          | Vitest unit & integration test suite                                                                    |

---

## Soroban Smart Contract Reference

**Contract:** `IntelEscrowContract` (`stellar/contracts/intel-escrow/src/lib.rs`)  
**SDK:** `soroban-sdk = "23"` (supports any SEP-41 token, including USDC and native XLM SAC)

### Exported Functions

| Function         | Signature                                                                                                                                             | Description                                                                                                                                       |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initialize`     | `(admin: Address, fee_collector: Address, fee_bps: u32) -> Result<(), EscrowError>`                                                                   | One-time setup of marketplace admin, fee collector, and platform fee rate (max `1,000` bps / 10%).                                                |
| `create_job`     | `(buyer: Address, provider: Address, asset: Address, amount_stroops: i128, query_hash: BytesN<32>, deadline_ledger: u32) -> Result<u64, EscrowError>` | Transfers SEP-41 funds from buyer into escrow, stores `Job` in persistent storage, and emits `JobCreated`.                                        |
| `deliver_report` | `(provider: Address, job_id: u64, report_hash: BytesN<32>) -> Result<(), EscrowError>`                                                                | Records the provider's 32-byte report hash before `deadline_ledger`, transitions status to `Delivered`, and emits `ReportDelivered`.              |
| `release_escrow` | `(buyer: Address, job_id: u64) -> Result<(), EscrowError>`                                                                                            | Splits escrowed funds between `provider` and `fee_collector` via SEP-41 `transfer`, transitions status to `Released`, and emits `EscrowReleased`. |
| `refund_expired` | `(buyer: Address, job_id: u64) -> Result<(), EscrowError>`                                                                                            | Refunds 100% of escrowed funds to `buyer` after `deadline_ledger` passes without delivery and emits `EscrowRefunded`.                             |
| `get_job`        | `(job_id: u64) -> Result<Job, EscrowError>`                                                                                                           | Returns the stored `Job` record by ID.                                                                                                            |
| `list_jobs`      | `(start_id: u64, limit: u32) -> Vec<Job>`                                                                                                             | Paginates stored jobs starting at `start_id` (capped at `50` per call).                                                                           |
| `get_config`     | `() -> Result<EscrowConfig, EscrowError>`                                                                                                             | Returns the active `admin`, `fee_collector`, and `fee_bps` configuration.                                                                         |

### Contract Test & Build Commands

```bash
# Run Soroban contract unit tests
cargo test --manifest-path stellar/Cargo.toml

# Build optimized WASM artifact
cd stellar && stellar contract build
```

---

## Quickstart & Verification

### Prerequisites

- **Node.js 22+** and **pnpm**
- **Rust** toolchain with `wasm32v1-none` target and [Stellar CLI](https://developers.stellar.org/docs/tools/cli)

### 1. Install & Run Local Deterministic Demo

```bash
pnpm install
cp .env.example .env

# Run the two-scenario demo (Scenario 1: verified release, Scenario 2: falsified refund)
pnpm run demo

# Start the API + interactive research desk on http://localhost:8787
CORIFY_DATA_MODE=fixture CORIFY_SETTLEMENT_MODE=offline pnpm run backend
```

### 2. Query the REST API

```bash
curl http://localhost:8787/catalog
curl -X POST http://localhost:8787/want \
  -H 'content-type: application/json' \
  -d '{
    "targetAddress": "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    "questionType": "wallet_activity",
    "budgetStroops": 6000000
  }'
```

### 3. Live Stellar Horizon & Testnet Soroban Setup

```bash
pnpm run setup:keys    # generate local Stellar Testnet G/S keypairs
pnpm run setup:fund    # fund buyer, ledger, and seller via Stellar Friendbot
pnpm run setup:check   # verify Horizon, Soroban RPC, keypairs, and contract IDs
pnpm run data:smoke    # live Horizon smoke test for WhaleTrace, DepthScan, PulseCheck
```

### 4. Full Verification Suite

```bash
# Soroban smart contract unit tests & WASM build
cargo test --manifest-path stellar/Cargo.toml
cd stellar && stellar contract build && cd ..

# TypeScript build, Prettier format check, tsc typecheck, ESLint, and Vitest suite
pnpm run build
pnpm run typecheck
pnpm run check
```

---

## Drips Stellar Wave Roadmap


| Tier                                        | Points  | Count | Focus Areas                                                                                                                                            |
| ------------------------------------------- | ------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Trivial** (`trivial`, `good first issue`) | 100 pts | 3     | `/health` metadata & contract version fields, `scoreBids` edge-case tests, SEP-7 payment URI copy/QR UI                                                |
| **Medium** (`medium`)                       | 150 pts | 4     | `intel-escrow` admin pause/config updates, verifier-gated dispute resolution, configurable `LedgerVerifier` tolerances, `/jobs` Soroban read endpoints |
| **High** (`high`)                           | 200 pts | 3     | Freighter wallet Testnet signing in frontend, 4th specialist agent (`SorobanScan`), persistent auction audit log + live SSE bid stream                 |

See [CONTRIBUTING.md](CONTRIBUTING.md) for Drips Wave application rules and PR validation requirements.

---

## License

Apache-2.0. See [LICENSE](LICENSE).
