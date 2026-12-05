mod elf_upload;
mod idl;
mod smoke;
mod tx;

use std::{env, fs, path::Path};

use ans_protocol::{
    derive::{derive_config_address, derive_pricing_address},
    state::{decode_state, PricingConfig, PRICING_CONFIG_DISCRIMINATOR, REGISTRY_CONFIG_DISCRIMINATOR},
    BitcoinNetwork, NameInstruction, RegistryConfig,
};
use anyhow::{bail, Context, Result};
use arch_program::bitcoin::Network;
use arch_program::{account::AccountMeta, instruction::Instruction, pubkey::Pubkey};
use arch_sdk::blocking::ArchRpcClient;
use arch_sdk::{with_secret_key_file, Config};
use borsh::to_vec;
use serde::Serialize;

use elf_upload::deploy_program_elf;
use smoke::{run_smoke, SmokeReport};
use tx::send_and_confirm;

#[derive(Serialize)]
struct Deployment {
    network: String,
    dry_run: bool,
    rpc_url: String,
    program_id: String,
    deployer: String,
    namespace_authority: String,
    deployer_payer: PayerStatus,
    namespace_authority_payer: PayerStatus,
    program_deployed: bool,
    registry_config: String,
    registry_initialized: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    smoke: Option<SmokeReport>,
    transactions: Vec<TransactionRecord>,
}

#[derive(Serialize)]
struct PayerStatus {
    present: bool,
    system_owned: bool,
    lamports: Option<u64>,
    required_lamports: u64,
    suitable: bool,
}

#[derive(Serialize)]
pub(crate) struct TransactionRecord {
    pub operation: String,
    pub txid: String,
}

const MAINNET_NETWORK_ID: u32 = 1;
const TESTNET_NETWORK_ID: u32 = 2;
pub(crate) const ARCH_NAMESPACE: &str = ".arch";
/// Back-compat alias used by smoke helpers.
pub(crate) const TESTNET_NAMESPACE: &str = ARCH_NAMESPACE;
const FAUCET_AIRDROP_LAMPORTS: u64 = 1_000_000;
const MIN_DEPLOYER_LAMPORTS: u64 = 5 * FAUCET_AIRDROP_LAMPORTS;
const MIN_NAMESPACE_AUTHORITY_LAMPORTS: u64 = FAUCET_AIRDROP_LAMPORTS;

#[derive(Clone, Copy)]
struct NetworkProfile {
    name: &'static str,
    network_id: u32,
    bitcoin_network: BitcoinNetwork,
    mainnet_enabled: bool,
    default_rpc: &'static str,
    bitcoin_sdk_network: Network,
    allows_faucet: bool,
}

const TESTNET_PROFILE: NetworkProfile = NetworkProfile {
    name: "testnet",
    network_id: TESTNET_NETWORK_ID,
    bitcoin_network: BitcoinNetwork::Testnet,
    mainnet_enabled: false,
    default_rpc: "https://rpc.testnet.arch.network",
    bitcoin_sdk_network: Network::Testnet4,
    allows_faucet: true,
};

const MAINNET_PROFILE: NetworkProfile = NetworkProfile {
    name: "mainnet",
    network_id: MAINNET_NETWORK_ID,
    bitcoin_network: BitcoinNetwork::Mainnet,
    mainnet_enabled: true,
    default_rpc: "https://rpc.mainnet.arch.network",
    bitcoin_sdk_network: Network::Bitcoin,
    allows_faucet: false,
};

fn network_profile(name: &str) -> Result<&'static NetworkProfile> {
    match name {
        "testnet" => Ok(&TESTNET_PROFILE),
        "mainnet" => Ok(&MAINNET_PROFILE),
        other => bail!("NETWORK must be testnet|mainnet (got {other})"),
    }
}

fn main() -> Result<()> {
    let (action, dry_run) = parse_args()?;
    let network = env::var("NETWORK").unwrap_or_else(|_| "testnet".to_owned());
    let profile = network_profile(&network)?;

    let rpc_url = env::var("ARCH_RPC_URL").unwrap_or_else(|_| profile.default_rpc.to_owned());
    let program_path = required("PROGRAM_KEY_PATH")?;
    let deployer_path = required("DEPLOYER_KEY_PATH")?;
    let authority_path = required("NAMESPACE_AUTHORITY_KEY_PATH")?;
    let (program_keypair, program_id) = with_secret_key_file(&program_path)
        .with_context(|| format!("load program keypair from {program_path}"))?;
    let (deployer_keypair, deployer) = with_secret_key_file(&deployer_path)
        .with_context(|| format!("load deployer keypair from {deployer_path}"))?;
    let (_, namespace_authority) = with_secret_key_file(&authority_path)
        .with_context(|| format!("load namespace authority keypair from {authority_path}"))?;
    let config = config(rpc_url.clone(), profile);
    let client = ArchRpcClient::new(&config);
    let registry_config = Pubkey::new_from_array(derive_config_address(
        program_id.serialize(),
        profile.network_id,
        ARCH_NAMESPACE,
    ));
    let deployer_payer = payer_status(&client, deployer, MIN_DEPLOYER_LAMPORTS);
    let namespace_authority_payer = payer_status(
        &client,
        namespace_authority,
        MIN_NAMESPACE_AUTHORITY_LAMPORTS,
    );
    let program_deployed = client
        .read_account_info(program_id)
        .map(|account| account.is_executable)
        .unwrap_or(false);
    let registry_initialized =
        verify_registry_config(&client, registry_config, program_id, namespace_authority, profile)?;

    let mut deployment = Deployment {
        network: network.clone(),
        dry_run,
        rpc_url: rpc_url.clone(),
        program_id: program_id.to_string(),
        deployer: deployer.to_string(),
        namespace_authority: namespace_authority.to_string(),
        deployer_payer,
        namespace_authority_payer,
        program_deployed,
        registry_config: registry_config.to_string(),
        registry_initialized,
        smoke: None,
        transactions: Vec::new(),
    };
    println!("{}", serde_json::to_string_pretty(&deployment)?);

    let output_path = env::var("OUTPUT_PATH")
        .unwrap_or_else(|_| format!("deployments/{}.json", profile.name));
    if let Some(parent) = Path::new(&output_path).parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&output_path, serde_json::to_vec_pretty(&deployment)?)?;

    match action.as_str() {
        "preflight" => {
            require_deploy_payer(&deployment.deployer_payer, profile)?;
            require_namespace_authority_payer(&deployment.namespace_authority_payer, profile)?;
        }
        "fund" => {
            if !profile.allows_faucet {
                bail!(
                    "faucet funding is unavailable on {}; fund deployer and namespace authority payers manually, then re-run preflight",
                    profile.name
                );
            }
            if dry_run {
                println!("DRY RUN: no faucet request sent.");
            } else {
                for _ in 0..5 {
                    client
                        .create_and_fund_account_with_faucet(&deployer_keypair)
                        .context("fund deployer payer with testnet faucet")?;
                }
                client
                    .create_and_fund_account_with_faucet(&namespace_authority_keypair(
                        &authority_path,
                    )?)
                    .context("fund namespace authority payer with testnet faucet")?;
                deployment.deployer_payer = payer_status(&client, deployer, MIN_DEPLOYER_LAMPORTS);
                deployment.namespace_authority_payer = payer_status(
                    &client,
                    namespace_authority,
                    MIN_NAMESPACE_AUTHORITY_LAMPORTS,
                );
                require_deploy_payer(&deployment.deployer_payer, profile)?;
                require_namespace_authority_payer(&deployment.namespace_authority_payer, profile)?;
                fs::write(&output_path, serde_json::to_vec_pretty(&deployment)?)?;
                println!("Funded deployer and namespace authority with the testnet faucet.");
            }
        }
        "deploy" => {
            if dry_run {
                println!("DRY RUN: no transaction sent.");
            } else {
                require_deploy_payer(&deployment.deployer_payer, profile)?;
                let elf_path = env::var("PROGRAM_ELF_PATH")
                    .unwrap_or_else(|_| "target/deploy/ans_registry.so".to_owned());
                if !Path::new(&elf_path).is_file() {
                    bail!("SBF ELF not found at {elf_path}");
                }
                // Stock ProgramDeployer chunks for a 10 KiB tx limit; wiped
                // Arch testnet enforces 1232 bytes. Use the size-aware uploader.
                deploy_program_elf(
                    &config,
                    "ans-registry",
                    program_keypair,
                    deployer_keypair,
                    Path::new(&elf_path),
                )
                .context("deploy ANS registry program")?;
                deployment.program_deployed = client
                    .read_account_info(program_id)
                    .map(|account| account.is_executable)
                    .unwrap_or(false);
                if !deployment.program_deployed {
                    bail!("program deployer returned success but program is not executable");
                }
                fs::write(&output_path, serde_json::to_vec_pretty(&deployment)?)?;
                println!("Program deployment completed successfully.");
            }
        }
        "initialize" => {
            if registry_initialized {
                println!(
                    "Registry config already matches the expected {} configuration.",
                    profile.name
                );
            } else if dry_run {
                println!("DRY RUN: registry initialization transaction not sent.");
            } else {
                require_namespace_authority_payer(&deployment.namespace_authority_payer, profile)?;
                if !program_deployed {
                    bail!(
                        "ANS registry program is not executable; deploy it before initialization"
                    );
                }
                let authority_keypair = namespace_authority_keypair(&authority_path)?;
                let txid = initialize_registry(
                    &client,
                    &config,
                    program_id,
                    registry_config,
                    namespace_authority,
                    authority_keypair,
                    profile,
                )?;
                deployment.transactions.push(TransactionRecord {
                    operation: "initialize_registry".to_owned(),
                    txid,
                });
                deployment.registry_initialized = verify_registry_config(
                    &client,
                    registry_config,
                    program_id,
                    namespace_authority,
                    profile,
                )?;
                if !deployment.registry_initialized {
                    bail!("registry initialization was accepted but config verification failed");
                }
                fs::write(&output_path, serde_json::to_vec_pretty(&deployment)?)?;
                println!("Registry initialized and verified.");
            }
        }
        "smoke" => {
            if dry_run {
                println!("DRY RUN: smoke lifecycle transactions not sent.");
            } else {
                if profile.mainnet_enabled && !env_flag("CONFIRM_MAINNET_SMOKE") {
                    bail!(
                        "refusing mainnet smoke without CONFIRM_MAINNET_SMOKE=1 (writes real .arch names)"
                    );
                }
                require_namespace_authority_payer(&deployment.namespace_authority_payer, profile)?;
                if !program_deployed {
                    bail!("ANS registry program is not executable; deploy it before smoke");
                }
                if !registry_initialized {
                    bail!("registry is not initialized; run initialize before smoke");
                }
                let registry = load_registry_config(&client, registry_config, program_id)?;
                let (report, txs) = run_smoke(
                    &client,
                    &config,
                    program_id,
                    registry_config,
                    &authority_path,
                    namespace_authority,
                    deployer,
                    &registry,
                )?;
                deployment.transactions.extend(txs);
                deployment.smoke = Some(report);
                fs::write(&output_path, serde_json::to_vec_pretty(&deployment)?)?;
                println!("{}", serde_json::to_string_pretty(&deployment)?);
                println!("Smoke lifecycle passed (register → record → primary → transfer).");
            }
        }
        "publish-idl" => {
            if dry_run {
                println!("DRY RUN: IDL publish transactions not sent.");
            } else {
                require_deploy_payer(&deployment.deployer_payer, profile)?;
                if !program_deployed {
                    bail!("ANS registry program is not executable; deploy/upgrade before publish-idl");
                }
                let idl_path = env::var("IDL_PATH")
                    .unwrap_or_else(|_| "idl/ans_registry.json".to_owned());
                let mode = match env::var("IDL_MODE")
                    .unwrap_or_else(|_| "auto".to_owned())
                    .to_ascii_lowercase()
                    .as_str()
                {
                    "init" => idl::PublishMode::Init,
                    "upgrade" => idl::PublishMode::Upgrade,
                    "auto" => idl::PublishMode::Auto,
                    other => bail!("IDL_MODE must be init|upgrade|auto (got {other})"),
                };
                let txids = idl::publish(
                    &client,
                    &config,
                    program_id,
                    deployer,
                    deployer_keypair,
                    &idl_path,
                    mode,
                )?;
                for txid in txids {
                    deployment.transactions.push(TransactionRecord {
                        operation: "publish_idl".to_owned(),
                        txid,
                    });
                }
                fs::write(&output_path, serde_json::to_vec_pretty(&deployment)?)?;
                println!("IDL publish completed.");
            }
        }
        "set-pricing" => {
            let pricing_config = Pubkey::new_from_array(derive_pricing_address(
                program_id.serialize(),
                profile.network_id,
                ARCH_NAMESPACE,
            ));
            let usdt_mint = parse_env_pubkey("PRICING_USDT_MINT")?;
            let usdt_treasury_ata = parse_env_pubkey("PRICING_USDT_TREASURY_ATA")?;
            let usdt_fee = parse_env_u64("PRICING_USDT_FEE", 0)?;
            let abtc_mint = parse_env_pubkey("PRICING_ABTC_MINT")?;
            let abtc_treasury_ata = parse_env_pubkey("PRICING_ABTC_TREASURY_ATA")?;
            let abtc_fee = parse_env_u64("PRICING_ABTC_FEE", 0)?;
            let fees_enabled = env_flag("PRICING_FEES_ENABLED");
            println!(
                "Pricing PDA: {pricing_config} (fees_enabled={fees_enabled}, usdt_fee={usdt_fee}, abtc_fee={abtc_fee})"
            );
            if dry_run {
                println!("DRY RUN: set-pricing transaction not sent.");
            } else {
                require_namespace_authority_payer(&deployment.namespace_authority_payer, profile)?;
                if !program_deployed {
                    bail!("ANS registry program is not executable; deploy before set-pricing");
                }
                if !registry_initialized {
                    bail!("registry is not initialized; run initialize before set-pricing");
                }
                let authority_keypair = namespace_authority_keypair(&authority_path)?;
                let instruction = Instruction {
                    program_id,
                    accounts: vec![
                        AccountMeta::new(namespace_authority, true),
                        AccountMeta::new_readonly(registry_config, false),
                        AccountMeta::new(pricing_config, false),
                        AccountMeta::new_readonly(Pubkey::system_program(), false),
                    ],
                    data: to_vec(&NameInstruction::SetPricing {
                        usdt_mint: usdt_mint.serialize(),
                        usdt_treasury_ata: usdt_treasury_ata.serialize(),
                        usdt_fee,
                        abtc_mint: abtc_mint.serialize(),
                        abtc_treasury_ata: abtc_treasury_ata.serialize(),
                        abtc_fee,
                        fees_enabled,
                    })?,
                };
                let txid = send_and_confirm(
                    &client,
                    &config,
                    instruction,
                    namespace_authority,
                    vec![authority_keypair],
                    "set_pricing",
                )?;
                let stored = client
                    .read_account_info(pricing_config)
                    .context("read pricing config after set_pricing")?;
                let decoded = decode_state::<PricingConfig>(&stored.data)
                    .context("decode pricing config after set_pricing")?;
                if decoded.header.discriminator != PRICING_CONFIG_DISCRIMINATOR
                    || decoded.fees_enabled != fees_enabled
                    || decoded.usdt_fee != usdt_fee
                    || decoded.abtc_fee != abtc_fee
                {
                    bail!("pricing config verification failed after set_pricing");
                }
                deployment.transactions.push(TransactionRecord {
                    operation: "set_pricing".to_owned(),
                    txid,
                });
                fs::write(&output_path, serde_json::to_vec_pretty(&deployment)?)?;
                println!("Pricing config updated and verified.");
            }
        }
        _ => unreachable!("parse_args validates action"),
    }
    Ok(())
}

fn parse_args() -> Result<(String, bool)> {
    let mut action = "deploy".to_owned();
    let mut dry_run = env_flag("DRY_RUN");
    for arg in env::args().skip(1) {
        match arg.as_str() {
            "--dry-run" => dry_run = true,
            "preflight" | "fund" | "deploy" | "initialize" | "smoke" | "publish-idl"
            | "set-pricing" => action = arg,
            _ => bail!(
                "usage: ans-deploy [preflight|fund|deploy|initialize|smoke|publish-idl|set-pricing] [--dry-run]"
            ),
        }
    }
    Ok((action, dry_run))
}

fn config(rpc_url: String, profile: &NetworkProfile) -> Config {
    Config {
        node_endpoint: String::new(),
        node_username: String::new(),
        node_password: String::new(),
        network: profile.bitcoin_sdk_network,
        arch_node_url: rpc_url,
        titan_url: String::new(),
    }
}

fn payer_status(client: &ArchRpcClient, payer: Pubkey, required_lamports: u64) -> PayerStatus {
    match client.read_account_info(payer) {
        Ok(account) => {
            let system_owned = account.owner == Pubkey::system_program();
            PayerStatus {
                present: true,
                system_owned,
                lamports: Some(account.lamports),
                required_lamports,
                suitable: system_owned && account.lamports >= required_lamports,
            }
        }
        Err(_) => PayerStatus {
            present: false,
            system_owned: false,
            lamports: None,
            required_lamports,
            suitable: false,
        },
    }
}

fn require_deploy_payer(status: &PayerStatus, profile: &NetworkProfile) -> Result<()> {
    if status.suitable {
        Ok(())
    } else if profile.allows_faucet {
        bail!(
            "deployer payer is unsuitable: it must be present, system-owned, and hold at least {} lamports; run `ans-deploy fund`, then `ans-deploy preflight`",
            status.required_lamports
        )
    } else {
        bail!(
            "deployer payer is unsuitable on {}: it must be present, system-owned, and hold at least {} lamports (fund manually; faucet is unavailable)",
            profile.name,
            status.required_lamports
        )
    }
}

fn require_namespace_authority_payer(
    status: &PayerStatus,
    profile: &NetworkProfile,
) -> Result<()> {
    if status.suitable {
        Ok(())
    } else if profile.allows_faucet {
        bail!(
            "namespace authority payer is unsuitable: it must be present, system-owned, and hold at least {} lamports; run `ans-deploy fund`, then `ans-deploy preflight`",
            status.required_lamports
        )
    } else {
        bail!(
            "namespace authority payer is unsuitable on {}: it must be present, system-owned, and hold at least {} lamports (fund manually; faucet is unavailable)",
            profile.name,
            status.required_lamports
        )
    }
}

fn namespace_authority_keypair(path: &str) -> Result<arch_program::bitcoin::key::Keypair> {
    with_secret_key_file(path)
        .map(|(keypair, _)| keypair)
        .with_context(|| format!("load namespace authority keypair from {path}"))
}

fn verify_registry_config(
    client: &ArchRpcClient,
    address: Pubkey,
    program_id: Pubkey,
    namespace_authority: Pubkey,
    profile: &NetworkProfile,
) -> Result<bool> {
    let Ok(account) = client.read_account_info(address) else {
        return Ok(false);
    };
    if account.owner != program_id {
        bail!("registry config {address} exists but is not owned by ANS program {program_id}");
    }
    let config =
        decode_state::<RegistryConfig>(&account.data).context("decode existing ANS registry config")?;
    Ok(config.header.discriminator == REGISTRY_CONFIG_DISCRIMINATOR
        && config.header.initialized
        && config.header.state_version == 1
        && config.program_version == 1
        && config.network_id == profile.network_id
        && config.namespace == ARCH_NAMESPACE
        && config.namespace_authority == namespace_authority.serialize()
        && config.grace_period_slots == 0
        && config.min_registration_slots == 0
        && config.max_registration_slots == 0
        && config.bitcoin_network == profile.bitcoin_network
        && config.token_programs.is_empty()
        && !config.paused
        && config.mainnet_enabled == profile.mainnet_enabled)
}

fn load_registry_config(
    client: &ArchRpcClient,
    address: Pubkey,
    program_id: Pubkey,
) -> Result<RegistryConfig> {
    let account = client
        .read_account_info(address)
        .with_context(|| format!("read registry config {address}"))?;
    if account.owner != program_id {
        bail!("registry config {address} is not owned by program {program_id}");
    }
    decode_state(&account.data).context("decode registry config for smoke")
}

fn initialize_registry(
    client: &ArchRpcClient,
    config: &Config,
    program_id: Pubkey,
    registry_config: Pubkey,
    namespace_authority: Pubkey,
    authority_keypair: arch_program::bitcoin::key::Keypair,
    profile: &NetworkProfile,
) -> Result<String> {
    // System program must be present for the on-chain create_account CPI.
    // Autara's create_global_config instruction uses the same account shape.
    let instruction = Instruction {
        program_id,
        accounts: vec![
            AccountMeta::new(namespace_authority, true),
            AccountMeta::new(registry_config, false),
            AccountMeta::new_readonly(Pubkey::system_program(), false),
        ],
        data: to_vec(&NameInstruction::InitializeRegistry {
            network_id: profile.network_id,
            namespace_authority: namespace_authority.serialize(),
        })?,
    };
    send_and_confirm(
        client,
        config,
        instruction,
        namespace_authority,
        vec![authority_keypair],
        "initialize_registry",
    )
}

fn required(name: &str) -> Result<String> {
    env::var(name).with_context(|| format!("{name} must be set"))
}

fn env_flag(name: &str) -> bool {
    matches!(env::var(name).as_deref(), Ok("1") | Ok("true") | Ok("TRUE"))
}

fn parse_env_u64(name: &str, default: u64) -> Result<u64> {
    match env::var(name) {
        Ok(raw) if !raw.trim().is_empty() => raw
            .trim()
            .parse::<u64>()
            .with_context(|| format!("{name} must be an unsigned integer")),
        _ => Ok(default),
    }
}

fn parse_env_pubkey(name: &str) -> Result<Pubkey> {
    let raw = match env::var(name) {
        Ok(v) if !v.trim().is_empty() => v.trim().to_owned(),
        _ => return Ok(Pubkey::new_from_array([0; 32])),
    };
    if raw.len() == 64 && raw.chars().all(|c| c.is_ascii_hexdigit()) {
        let mut out = [0u8; 32];
        for i in 0..32 {
            out[i] = u8::from_str_radix(&raw[i * 2..i * 2 + 2], 16)
                .with_context(|| format!("decode hex byte {i} of {name}"))?;
        }
        return Ok(Pubkey::new_from_array(out));
    }
    raw.parse::<Pubkey>()
        .map_err(|err| anyhow::anyhow!("{name} is not a valid 64-char hex or base58 pubkey: {err:?}"))
}
