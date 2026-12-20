#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, Vec,
};

const MAX_FEE_BPS: u32 = 1_000; // 10% hard cap
const BPS_DENOMINATOR: i128 = 10_000;
const MAX_LIST_LIMIT: u32 = 50;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum EscrowError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidFeeBps = 3,
    InvalidAmount = 4,
    InvalidDeadline = 5,
    SameParty = 6,
    JobNotFound = 7,
    Unauthorized = 8,
    InvalidStatus = 9,
    DeadlinePassed = 10,
    DeadlineNotReached = 11,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowConfig {
    pub admin: Address,
    pub fee_collector: Address,
    pub fee_bps: u32,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum JobStatus {
    Escrowed = 0,
    Delivered = 1,
    Released = 2,
    Refunded = 3,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Job {
    pub id: u64,
    pub buyer: Address,
    pub provider: Address,
    pub asset: Address,
    pub amount_stroops: i128,
    pub query_hash: BytesN<32>,
    pub report_hash: Option<BytesN<32>>,
    pub deadline_ledger: u32,
    pub status: JobStatus,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Config,
    NextJobId,
    Job(u64),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct JobCreated {
    #[topic]
    pub job_id: u64,
    #[topic]
    pub buyer: Address,
    pub provider: Address,
    pub asset: Address,
    pub amount_stroops: i128,
    pub query_hash: BytesN<32>,
    pub deadline_ledger: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReportDelivered {
    #[topic]
    pub job_id: u64,
    #[topic]
    pub provider: Address,
    pub report_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowReleased {
    #[topic]
    pub job_id: u64,
    #[topic]
    pub buyer: Address,
    pub provider: Address,
    pub provider_payout: i128,
    pub fee_amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowRefunded {
    #[topic]
    pub job_id: u64,
    #[topic]
    pub buyer: Address,
    pub amount_stroops: i128,
}

#[contract]
pub struct IntelEscrowContract;

#[contractimpl]
impl IntelEscrowContract {
    /// Initialize the escrow marketplace with an admin, fee collector, and fee in basis points.
    pub fn initialize(
        env: Env,
        admin: Address,
        fee_collector: Address,
        fee_bps: u32,
    ) -> Result<(), EscrowError> {
        if env.storage().instance().has(&DataKey::Config) {
            return Err(EscrowError::AlreadyInitialized);
        }
        if fee_bps > MAX_FEE_BPS {
            return Err(EscrowError::InvalidFeeBps);
        }
        admin.require_auth();

        let config = EscrowConfig {
            admin,
            fee_collector,
            fee_bps,
        };
        env.storage().instance().set(&DataKey::Config, &config);
        env.storage().instance().set(&DataKey::NextJobId, &1u64);
        Ok(())
    }

    /// Lock SEP-41 USDC/XLM into escrow for an intelligence research job.
    pub fn create_job(
        env: Env,
        buyer: Address,
        provider: Address,
        asset: Address,
        amount_stroops: i128,
        query_hash: BytesN<32>,
        deadline_ledger: u32,
    ) -> Result<u64, EscrowError> {
        let _config = Self::load_config(&env)?;
        buyer.require_auth();

        if amount_stroops <= 0 {
            return Err(EscrowError::InvalidAmount);
        }
        if buyer == provider {
            return Err(EscrowError::SameParty);
        }
        if deadline_ledger <= env.ledger().sequence() {
            return Err(EscrowError::InvalidDeadline);
        }

        let contract_addr = env.current_contract_address();
        let token_client = token::Client::new(&env, &asset);
        token_client.transfer(&buyer, &contract_addr, &amount_stroops);

        let job_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextJobId)
            .unwrap_or(1u64);
        env.storage()
            .instance()
            .set(&DataKey::NextJobId, &(job_id + 1));

        let job = Job {
            id: job_id,
            buyer: buyer.clone(),
            provider: provider.clone(),
            asset: asset.clone(),
            amount_stroops,
            query_hash: query_hash.clone(),
            report_hash: None,
            deadline_ledger,
            status: JobStatus::Escrowed,
        };
        env.storage().persistent().set(&DataKey::Job(job_id), &job);

        JobCreated {
            job_id,
            buyer,
            provider,
            asset,
            amount_stroops,
            query_hash,
            deadline_ledger,
        }
        .publish(&env);

        Ok(job_id)
    }

    /// Record report delivery by the assigned specialist provider before the deadline ledger.
    pub fn deliver_report(
        env: Env,
        provider: Address,
        job_id: u64,
        report_hash: BytesN<32>,
    ) -> Result<(), EscrowError> {
        provider.require_auth();

        let mut job = Self::load_job(&env, job_id)?;
        if job.provider != provider {
            return Err(EscrowError::Unauthorized);
        }
        if job.status != JobStatus::Escrowed {
            return Err(EscrowError::InvalidStatus);
        }
        if env.ledger().sequence() > job.deadline_ledger {
            return Err(EscrowError::DeadlinePassed);
        }

        job.report_hash = Some(report_hash.clone());
        job.status = JobStatus::Delivered;
        env.storage().persistent().set(&DataKey::Job(job_id), &job);

        ReportDelivered {
            job_id,
            provider,
            report_hash,
        }
        .publish(&env);

        Ok(())
    }

    /// Release escrowed funds to the provider (net of platform fee) once verified by the buyer/verifier.
    pub fn release_escrow(env: Env, buyer: Address, job_id: u64) -> Result<(), EscrowError> {
        let config = Self::load_config(&env)?;
        buyer.require_auth();

        let mut job = Self::load_job(&env, job_id)?;
        if job.buyer != buyer {
            return Err(EscrowError::Unauthorized);
        }
        if job.status != JobStatus::Delivered {
            return Err(EscrowError::InvalidStatus);
        }

        let fee_amount = (job.amount_stroops * i128::from(config.fee_bps)) / BPS_DENOMINATOR;
        let provider_payout = job.amount_stroops - fee_amount;

        let contract_addr = env.current_contract_address();
        let token_client = token::Client::new(&env, &job.asset);
        if provider_payout > 0 {
            token_client.transfer(&contract_addr, &job.provider, &provider_payout);
        }
        if fee_amount > 0 {
            token_client.transfer(&contract_addr, &config.fee_collector, &fee_amount);
        }

        job.status = JobStatus::Released;
        env.storage().persistent().set(&DataKey::Job(job_id), &job);

        EscrowReleased {
            job_id,
            buyer,
            provider: job.provider,
            provider_payout,
            fee_amount,
        }
        .publish(&env);

        Ok(())
    }

    /// Refund escrowed funds to the buyer if the deadline ledger has passed without delivery.
    pub fn refund_expired(env: Env, buyer: Address, job_id: u64) -> Result<(), EscrowError> {
        buyer.require_auth();

        let mut job = Self::load_job(&env, job_id)?;
        if job.buyer != buyer {
            return Err(EscrowError::Unauthorized);
        }
        if job.status != JobStatus::Escrowed {
            return Err(EscrowError::InvalidStatus);
        }
        if env.ledger().sequence() <= job.deadline_ledger {
            return Err(EscrowError::DeadlineNotReached);
        }

        let contract_addr = env.current_contract_address();
        let token_client = token::Client::new(&env, &job.asset);
        token_client.transfer(&contract_addr, &job.buyer, &job.amount_stroops);

        job.status = JobStatus::Refunded;
        env.storage().persistent().set(&DataKey::Job(job_id), &job);

        EscrowRefunded {
            job_id,
            buyer,
            amount_stroops: job.amount_stroops,
        }
        .publish(&env);

        Ok(())
    }

    /// Fetch a single escrow job by ID.
    pub fn get_job(env: Env, job_id: u64) -> Result<Job, EscrowError> {
        Self::load_job(&env, job_id)
    }

    /// List escrow jobs starting at `start_id` (inclusive), capped at `limit` (max 50).
    pub fn list_jobs(env: Env, start_id: u64, limit: u32) -> Vec<Job> {
        let next_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextJobId)
            .unwrap_or(1u64);
        let effective_start = if start_id == 0 { 1 } else { start_id };
        let capped_limit = if limit > MAX_LIST_LIMIT {
            MAX_LIST_LIMIT
        } else {
            limit
        };

        let mut results = Vec::new(&env);
        let mut current = effective_start;
        while current < next_id && results.len() < capped_limit {
            if let Some(job) = env.storage().persistent().get(&DataKey::Job(current)) {
                results.push_back(job);
            }
            current += 1;
        }
        results
    }

    /// Return the current escrow configuration.
    pub fn get_config(env: Env) -> Result<EscrowConfig, EscrowError> {
        Self::load_config(&env)
    }

    fn load_config(env: &Env) -> Result<EscrowConfig, EscrowError> {
        env.storage()
            .instance()
            .get(&DataKey::Config)
            .ok_or(EscrowError::NotInitialized)
    }

    fn load_job(env: &Env, job_id: u64) -> Result<Job, EscrowError> {
        env.storage()
            .persistent()
            .get(&DataKey::Job(job_id))
            .ok_or(EscrowError::JobNotFound)
    }
}

#[cfg(test)]
mod test;
