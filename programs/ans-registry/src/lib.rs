//! Annual-registration & grandfathered-permanent registry for the ANS `.arch` namespace (testnet + mainnet).

use ans_protocol::{
    derive::{
        derive_config_address, derive_listing_address, derive_name_address, derive_offer_address,
        derive_pricing_address, derive_record_address_for_value, derive_reverse_address,
        namespace_hash, record_key_hash,
    },
    instruction::NameInstruction,
    name::{name_hash as compute_name_hash, validate_label},
    state::{
        decode_pricing_config, decode_state, encode_pricing_config, encode_state, AccountHeader,
        ArchAddress, BitcoinNetwork, ListingAccount, OfferAccount, PricingConfig, QuoteCurrency,
        RecordAccount, RecordType, RecordValue, RegistryConfig, DEFAULT_GRACE_PERIOD_SECS,
        LISTING_ACCOUNT_DISCRIMINATOR, NAME_ACCOUNT_DISCRIMINATOR, OFFER_ACCOUNT_DISCRIMINATOR,
        REGISTRY_CONFIG_DISCRIMINATOR,
    },
};
use arch_program::{
    account::{AccountInfo, AccountMeta},
    instruction::Instruction,
    program::{get_clock, invoke, invoke_signed_unchecked, next_account_info},
    program_error::ProgramError,
    pubkey::Pubkey,
    rent::minimum_rent,
    system_instruction,
};
use borsh::BorshDeserialize;

mod availability;
mod idl;
mod marketplace;
mod pricing;
mod transition;
#[cfg(test)]
mod transition_tests;

const ARCH_NAMESPACE: &str = ".arch";
/// Arch mainnet deployment id for the `.arch` namespace.
const MAINNET_NETWORK_ID: u32 = 1;
/// Arch testnet deployment id for the `.arch` namespace.
const TESTNET_NETWORK_ID: u32 = 2;
/// Arch Token program (`TokenT4em53UrV4gSvZ3nCS2mZeHaqTLapwt6iZt6Mk`).
const TOKEN_PROGRAM_ID_BYTES: [u8; 32] = [
    6, 221, 246, 225, 185, 234, 132, 65, 44, 16, 184, 223, 2, 28, 16, 15, 200, 135, 25, 7, 195, 9,
    195, 53, 53, 222, 32, 156, 52, 23, 99, 191,
];
/// Testnet aBTC mint (Arch Bitcoin, 8 decimals).
const TESTNET_ABTC_MINT: [u8; 32] = [
    0x72, 0x61, 0x79, 0xcf, 0x49, 0xb6, 0xdc, 0x40, 0x7c, 0x14, 0x38, 0xce, 0xc9, 0x88, 0x15, 0xd9,
    0x22, 0x77, 0xb6, 0x25, 0xb0, 0x9d, 0xe8, 0x18, 0x18, 0xf5, 0xf3, 0xa5, 0x79, 0x89, 0xf1, 0xf1,
];
const SPL_TOKEN_TRANSFER_TAG: u8 = 3;

/// Bitcoin policy + mainnet gate for a supported ANS `network_id`.
fn network_policy(network_id: u32) -> Result<(BitcoinNetwork, bool), ProgramError> {
    match network_id {
        MAINNET_NETWORK_ID => Ok((BitcoinNetwork::Mainnet, true)),
        TESTNET_NETWORK_ID => Ok((BitcoinNetwork::Testnet, false)),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

fn supported_network_id(network_id: u32) -> bool {
    network_id == MAINNET_NETWORK_ID || network_id == TESTNET_NETWORK_ID
}

/// aBTC mint allowed for BTC marketplace quotes on this registry.
/// Mainnet BTC quotes stay disabled until a mainnet mint is wired in.
fn expected_abtc_mint(config: &RegistryConfig) -> Result<[u8; 32], ProgramError> {
    match config.network_id {
        TESTNET_NETWORK_ID => Ok(TESTNET_ABTC_MINT),
        MAINNET_NETWORK_ID => Err(ProgramError::InvalidInstructionData),
        _ => Err(ProgramError::InvalidAccountData),
    }
}

fn ensure_offer_quote_supported(
    config: &RegistryConfig,
    currency: QuoteCurrency,
) -> Result<(), ProgramError> {
    match currency {
        QuoteCurrency::Arch => Ok(()),
        QuoteCurrency::Btc => expected_abtc_mint(config).map(|_| ()),
        // Fixed-price aUSD listings settle directly on BuyName; offers stay ARCH-only.
        QuoteCurrency::Usd => Err(ProgramError::InvalidInstructionData),
    }
}

#[cfg(feature = "entrypoint")]
arch_program::entrypoint!(process_instruction);

pub fn process_instruction<'a>(
    program_id: &Pubkey,
    accounts: &'a [AccountInfo<'a>],
    instruction_data: &[u8],
) -> Result<(), ProgramError> {
    // Anchor/Satellite IDL account protocol (Create/Write/Resize/…). Must be
    // checked before Borsh NameInstruction decode so the 8-byte IDL selector
    // is not mistaken for a registry instruction.
    if let Some(result) = idl::try_process(program_id, accounts, instruction_data) {
        return result;
    }
    let instruction = NameInstruction::deserialize(&mut &instruction_data[..])
        .map_err(|_| ProgramError::InvalidInstructionData)?;
    match instruction {
        NameInstruction::InitializeRegistry {
            network_id,
            namespace_authority,
        } => initialize_registry(program_id, accounts, network_id, namespace_authority),
        NameInstruction::Register {
            label,
            duration_slots,
        } => register(program_id, accounts, label, duration_slots),
        NameInstruction::Renew {
            name_hash,
            duration_slots,
        } => renew(program_id, accounts, name_hash, duration_slots),
        NameInstruction::Transfer {
            name_hash,
            new_owner,
        } => transfer(program_id, accounts, name_hash, new_owner),
        NameInstruction::SetRecord {
            name_hash,
            record_type,
            value,
            expected_revision,
        } => set_record(
            program_id,
            accounts,
            name_hash,
            record_type,
            value,
            expected_revision,
        ),
        NameInstruction::DeleteRecord {
            name_hash,
            record_type,
            text_key,
            expected_revision,
        } => delete_record(
            program_id,
            accounts,
            name_hash,
            record_type,
            text_key,
            expected_revision,
        ),
        NameInstruction::SetPrimary { name_hash } => set_primary(program_id, accounts, name_hash),
        NameInstruction::ClearPrimary => clear_primary(program_id, accounts),
        NameInstruction::ListName {
            name_hash,
            currency,
            price,
        } => list_name(program_id, accounts, name_hash, currency, price),
        NameInstruction::CancelListing { name_hash } => {
            cancel_listing(program_id, accounts, name_hash)
        }
        NameInstruction::BuyName { name_hash } => buy_name(program_id, accounts, name_hash),
        NameInstruction::MakeOffer {
            name_hash,
            currency,
            price,
        } => make_offer(program_id, accounts, name_hash, currency, price),
        NameInstruction::CancelOffer { name_hash } => {
            cancel_offer(program_id, accounts, name_hash)
        }
        NameInstruction::AcceptOffer { name_hash, buyer } => {
            accept_offer(program_id, accounts, name_hash, buyer)
        }
        NameInstruction::SetPricing {
            usdt_mint,
            usdt_treasury_ata,
            usdt_fee,
            abtc_mint,
            abtc_treasury_ata,
            abtc_fee,
            fees_enabled,
        } => set_pricing(
            program_id,
            accounts,
            usdt_mint,
            usdt_treasury_ata,
            usdt_fee,
            abtc_mint,
            abtc_treasury_ata,
            abtc_fee,
            fees_enabled,
        ),
        NameInstruction::SetTieredPricing {
            usdt_mint,
            usdt_treasury_ata,
            usdt_fee_5plus,
            usdt_fee_4,
            usdt_fee_3,
            usdt_fee_2,
            usdt_fee_1,
            abtc_mint,
            abtc_treasury_ata,
            abtc_fee_5plus,
            abtc_fee_4,
            abtc_fee_3,
            abtc_fee_2,
            abtc_fee_1,
            grace_period_secs,
            fees_enabled,
        } => set_tiered_pricing(
            program_id,
            accounts,
            usdt_mint,
            usdt_treasury_ata,
            usdt_fee_5plus,
            usdt_fee_4,
            usdt_fee_3,
            usdt_fee_2,
            usdt_fee_1,
            abtc_mint,
            abtc_treasury_ata,
            abtc_fee_5plus,
            abtc_fee_4,
            abtc_fee_3,
            abtc_fee_2,
            abtc_fee_1,
            grace_period_secs,
            fees_enabled,
        ),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

fn initialize_registry(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    network_id: u32,
    namespace_authority: ArchAddress,
) -> Result<(), ProgramError> {
    let (bitcoin_network, mainnet_enabled) = network_policy(network_id)?;
    let iterator = &mut accounts.iter();
    let authority = next_account_info(iterator)?;
    let config = next_account_info(iterator)?;
    require_signer(authority)?;
    let expected = derive_config_address(program_id.serialize(), network_id, ARCH_NAMESPACE);
    require_address(config, expected)?;
    let state = RegistryConfig {
        header: AccountHeader::initialized(REGISTRY_CONFIG_DISCRIMINATOR),
        program_version: 1,
        network_id,
        namespace: ARCH_NAMESPACE.to_owned(),
        namespace_authority,
        grace_period_slots: 0,
        min_registration_slots: 0,
        max_registration_slots: 0,
        bitcoin_network,
        token_programs: Vec::new(),
        paused: false,
        mainnet_enabled,
    };
    if authority.key.serialize() != state.namespace_authority {
        return Err(ProgramError::MissingRequiredSignature);
    }
    let bytes = encode_state(&state);
    let network = network_id.to_le_bytes();
    let namespace = namespace_hash(ARCH_NAMESPACE);
    let seeds = [
        b"ans:config:v1".as_slice(),
        network.as_slice(),
        namespace.as_slice(),
    ];
    // Fresh account: create at full encoded size with rent. Program-owned but
    // incomplete (e.g. prior zero-size create / rent failure): top up and write.
    if config.owner == program_id {
        if config_is_initialized(config) {
            return Err(ProgramError::AccountAlreadyInitialized);
        }
    } else if config.data_is_empty() {
        create_pda(program_id, authority, config, accounts, &seeds, bytes.len())?;
    } else {
        return Err(ProgramError::IncorrectProgramId);
    }
    store(authority, config, accounts, &state)
}

fn write_pricing_config(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    state: &PricingConfig,
) -> Result<(), ProgramError> {
    let iterator = &mut accounts.iter();
    let authority = next_account_info(iterator)?;
    let config_account = next_account_info(iterator)?;
    let pricing_account = next_account_info(iterator)?;
    require_signer(authority)?;
    let config = load_config(program_id, config_account)?;
    if authority.key.serialize() != config.namespace_authority {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if state.network_id != config.network_id {
        return Err(ProgramError::InvalidInstructionData);
    }
    let expected =
        derive_pricing_address(program_id.serialize(), config.network_id, &config.namespace);
    require_address(pricing_account, expected)?;
    let bytes = encode_pricing_config(state);
    let network = config.network_id.to_le_bytes();
    let namespace = namespace_hash(ARCH_NAMESPACE);
    let seeds = [
        b"ans:pricing:v1".as_slice(),
        network.as_slice(),
        namespace.as_slice(),
    ];
    if pricing_account.owner == program_id {
        // Update existing pricing config in place (supports v1 -> v2 realloc).
    } else if pricing_account.data_is_empty() {
        create_pda(
            program_id,
            authority,
            pricing_account,
            accounts,
            &seeds,
            bytes.len(),
        )?;
    } else {
        return Err(ProgramError::IncorrectProgramId);
    }
    store_bytes(authority, pricing_account, accounts, &bytes)
}

#[allow(clippy::too_many_arguments)]
fn set_pricing(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    usdt_mint: ArchAddress,
    usdt_treasury_ata: ArchAddress,
    usdt_fee: u64,
    abtc_mint: ArchAddress,
    abtc_treasury_ata: ArchAddress,
    abtc_fee: u64,
    fees_enabled: bool,
) -> Result<(), ProgramError> {
    let config = load_config(program_id, next_account_info(&mut accounts.iter().skip(1))?)?;
    let state = pricing::build_pricing_config(
        config.network_id,
        usdt_mint,
        usdt_treasury_ata,
        usdt_fee,
        abtc_mint,
        abtc_treasury_ata,
        abtc_fee,
        fees_enabled,
    )?;
    write_pricing_config(program_id, accounts, &state)
}

#[allow(clippy::too_many_arguments)]
fn set_tiered_pricing(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    usdt_mint: ArchAddress,
    usdt_treasury_ata: ArchAddress,
    usdt_fee_5plus: u64,
    usdt_fee_4: u64,
    usdt_fee_3: u64,
    usdt_fee_2: u64,
    usdt_fee_1: u64,
    abtc_mint: ArchAddress,
    abtc_treasury_ata: ArchAddress,
    abtc_fee_5plus: u64,
    abtc_fee_4: u64,
    abtc_fee_3: u64,
    abtc_fee_2: u64,
    abtc_fee_1: u64,
    grace_period_secs: u64,
    fees_enabled: bool,
) -> Result<(), ProgramError> {
    let config = load_config(program_id, next_account_info(&mut accounts.iter().skip(1))?)?;
    let state = pricing::build_tiered_pricing_config(
        config.network_id,
        usdt_mint,
        usdt_treasury_ata,
        usdt_fee_5plus,
        usdt_fee_4,
        usdt_fee_3,
        usdt_fee_2,
        usdt_fee_1,
        abtc_mint,
        abtc_treasury_ata,
        abtc_fee_5plus,
        abtc_fee_4,
        abtc_fee_3,
        abtc_fee_2,
        abtc_fee_1,
        grace_period_secs,
        fees_enabled,
    )?;
    write_pricing_config(program_id, accounts, &state)
}

fn register(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    label: String,
    duration_slots: u64,
) -> Result<(), ProgramError> {
    validate_label(&label).map_err(|_| ProgramError::InvalidInstructionData)?;
    let years = pricing::normalize_years(duration_slots)?;
    let iterator = &mut accounts.iter();
    let owner = next_account_info(iterator)?;
    let config_account = next_account_info(iterator)?;
    let name_account = next_account_info(iterator)?;
    let _system_program = next_account_info(iterator)?;
    let pricing_account = next_account_info(iterator)?;
    require_signer(owner)?;
    let config = load_config(program_id, config_account)?;
    ensure_unpaused(&config)?;
    require_address(
        pricing_account,
        derive_pricing_address(program_id.serialize(), config.network_id, &config.namespace),
    )?;
    let pricing_config = load_optional_pricing(program_id, pricing_account, &config)?;
    let grace_period_secs = pricing_config
        .as_ref()
        .map(|p| p.grace_period_secs)
        .unwrap_or(DEFAULT_GRACE_PERIOD_SECS);
    let now = current_unix_timestamp()?;
    let target_hash = compute_name_hash(&format!("{label}.arch"))
        .map_err(|_| ProgramError::InvalidInstructionData)?;
    require_address(
        name_account,
        derive_name_address(program_id.serialize(), &config.namespace, target_hash),
    )?;
    // Verify name availability (or expired-past-grace reclaim) before taking any fee.
    let prior_expired = if name_account.owner == program_id {
        match availability::ensure_program_owned_name_available(
            &name_account.data.borrow(),
            now,
            grace_period_secs,
        ) {
            Ok(prior) => prior,
            Err(ans_protocol::AnsError::NameTaken) => {
                return Err(ProgramError::AccountAlreadyInitialized);
            }
            Err(_) => return Err(ProgramError::InvalidAccountData),
        }
    } else if name_account.data_is_empty() {
        None
    } else {
        return Err(ProgramError::IncorrectProgramId);
    };
    let name = transition::register_annual(
        label,
        owner.key.serialize(),
        now,
        years,
        prior_expired.as_ref(),
    )
    .map_err(|_| ProgramError::InvalidInstructionData)?;
    if let Some(pricing) = pricing_config {
        if pricing.fees_enabled {
            let payer_ata = next_account_info(iterator)?;
            let treasury_ata = next_account_info(iterator)?;
            let payment_mint = next_account_info(iterator)?;
            let token_program = next_account_info(iterator)?;
            if token_program.key.serialize() != TOKEN_PROGRAM_ID_BYTES {
                return Err(ProgramError::IncorrectProgramId);
            }
            let fee = pricing::resolve_registration_fee(
                &pricing,
                name.canonical_label.len(),
                years,
                payment_mint.key.serialize(),
                treasury_ata.key.serialize(),
            )?;
            transfer_spl_token(owner, payer_ata, treasury_ata, payment_mint, token_program, fee)?;
        }
    }
    let namespace = namespace_hash(ARCH_NAMESPACE);
    let seeds = [
        b"ans:name:v1".as_slice(),
        namespace.as_slice(),
        name.name_hash.as_slice(),
    ];
    let bytes = encode_state(&name);
    if name_account.owner != program_id {
        create_pda(program_id, owner, name_account, accounts, &seeds, bytes.len())?;
    }
    store(owner, name_account, accounts, &name)
}

fn renew(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    name_hash: [u8; 32],
    duration_slots: u64,
) -> Result<(), ProgramError> {
    let years = pricing::normalize_years(duration_slots)?;
    let iterator = &mut accounts.iter();
    let payer = next_account_info(iterator)?;
    let config_account = next_account_info(iterator)?;
    let name_account = next_account_info(iterator)?;
    let pricing_account = next_account_info(iterator)?;
    require_signer(payer)?;
    let config = load_config(program_id, config_account)?;
    ensure_unpaused(&config)?;
    let mut name = load_name(program_id, name_account, &config, name_hash)?;
    require_address(
        pricing_account,
        derive_pricing_address(program_id.serialize(), config.network_id, &config.namespace),
    )?;
    let pricing_config = load_optional_pricing(program_id, pricing_account, &config)?;
    let grace_period_secs = pricing_config
        .as_ref()
        .map(|p| p.grace_period_secs)
        .unwrap_or(DEFAULT_GRACE_PERIOD_SECS);
    let now = current_unix_timestamp()?;
    transition::renew(&mut name, now, grace_period_secs, years)
        .map_err(|_| ProgramError::Custom(3))?;
    if let Some(pricing) = pricing_config {
        if pricing.fees_enabled {
            let payer_ata = next_account_info(iterator)?;
            let treasury_ata = next_account_info(iterator)?;
            let payment_mint = next_account_info(iterator)?;
            let token_program = next_account_info(iterator)?;
            if token_program.key.serialize() != TOKEN_PROGRAM_ID_BYTES {
                return Err(ProgramError::IncorrectProgramId);
            }
            let fee = pricing::resolve_registration_fee(
                &pricing,
                name.canonical_label.len(),
                years,
                payment_mint.key.serialize(),
                treasury_ata.key.serialize(),
            )?;
            transfer_spl_token(payer, payer_ata, treasury_ata, payment_mint, token_program, fee)?;
        }
    }
    store(payer, name_account, accounts, &name)
}

fn transfer(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    name_hash: [u8; 32],
    new_owner: ArchAddress,
) -> Result<(), ProgramError> {
    if new_owner == [0; 32] {
        return Err(ProgramError::InvalidInstructionData);
    }
    let iterator = &mut accounts.iter();
    let owner = next_account_info(iterator)?;
    let config_account = next_account_info(iterator)?;
    let name_account = next_account_info(iterator)?;
    let listing_account = next_account_info(iterator)?;
    require_signer(owner)?;
    let config = load_config(program_id, config_account)?;
    ensure_unpaused(&config)?;
    let mut name = load_name(program_id, name_account, &config, name_hash)?;
    ensure_name_active(&name, current_unix_timestamp()?)?;
    require_owner(owner, &name.owner)?;
    require_address(
        listing_account,
        derive_listing_address(program_id.serialize(), &config.namespace, name_hash),
    )?;
    if listing_is_active(listing_account)? {
        return Err(ProgramError::Custom(2));
    }
    transition::transfer(&mut name, new_owner);
    store(owner, name_account, accounts, &name)
}

fn set_record(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    name_hash: [u8; 32],
    record_type: RecordType,
    value: RecordValue,
    expected_revision: u64,
) -> Result<(), ProgramError> {
    let iterator = &mut accounts.iter();
    let owner = next_account_info(iterator)?;
    let config_account = next_account_info(iterator)?;
    let name_account = next_account_info(iterator)?;
    let record_account = next_account_info(iterator)?;
    require_signer(owner)?;
    let config = load_config(program_id, config_account)?;
    let name = load_name(program_id, name_account, &config, name_hash)?;
    ensure_name_active(&name, current_unix_timestamp()?)?;
    require_owner(owner, &name.owner)?;
    let text_key_owned = value.text_key().map(str::to_owned);
    let text_key = text_key_owned.as_deref();
    if record_type == RecordType::Text && text_key.is_none() {
        return Err(ProgramError::InvalidInstructionData);
    }
    require_address(
        record_account,
        derive_record_address_for_value(
            program_id.serialize(),
            &config.namespace,
            name_hash,
            record_type,
            text_key,
        ),
    )?;
    let existing = if record_account.data_is_empty() {
        None
    } else {
        if record_account.owner != program_id {
            return Err(ProgramError::IncorrectProgramId);
        }
        Some(load::<RecordAccount>(record_account)?)
    };
    let record = transition::set_record(
        &config,
        &name,
        existing.as_ref(),
        record_type,
        value,
        expected_revision,
    )
    .map_err(|_| ProgramError::InvalidInstructionData)?;
    if existing.is_none() {
        let namespace = namespace_hash(ARCH_NAMESPACE);
        let record_kind = [record_type as u8];
        let key_hash = text_key.map(record_key_hash);
        let bytes = encode_state(&record);
        if record_account.owner == program_id {
            // Resume a prior underfunded create.
        } else if record_account.data_is_empty() {
            if let Some(ref key_hash) = key_hash {
                let seeds = [
                    b"ans:record:v1".as_slice(),
                    namespace.as_slice(),
                    name_hash.as_slice(),
                    record_kind.as_slice(),
                    key_hash.as_slice(),
                ];
                create_pda(
                    program_id,
                    owner,
                    record_account,
                    accounts,
                    &seeds,
                    bytes.len(),
                )?;
            } else {
                let seeds = [
                    b"ans:record:v1".as_slice(),
                    namespace.as_slice(),
                    name_hash.as_slice(),
                    record_kind.as_slice(),
                ];
                create_pda(
                    program_id,
                    owner,
                    record_account,
                    accounts,
                    &seeds,
                    bytes.len(),
                )?;
            }
        } else {
            return Err(ProgramError::IncorrectProgramId);
        }
    }
    store(owner, record_account, accounts, &record)
}

fn delete_record(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    name_hash: [u8; 32],
    record_type: RecordType,
    text_key: String,
    expected_revision: u64,
) -> Result<(), ProgramError> {
    let iterator = &mut accounts.iter();
    let owner = next_account_info(iterator)?;
    let config_account = next_account_info(iterator)?;
    let name_account = next_account_info(iterator)?;
    let record_account = next_account_info(iterator)?;
    require_signer(owner)?;
    let config = load_config(program_id, config_account)?;
    let name = load_name(program_id, name_account, &config, name_hash)?;
    ensure_name_active(&name, current_unix_timestamp()?)?;
    require_owner(owner, &name.owner)?;
    let key_opt = match record_type {
        RecordType::Text => {
            if text_key.is_empty() {
                return Err(ProgramError::InvalidInstructionData);
            }
            Some(text_key.as_str())
        }
        _ => {
            if !text_key.is_empty() {
                return Err(ProgramError::InvalidInstructionData);
            }
            None
        }
    };
    require_address(
        record_account,
        derive_record_address_for_value(
            program_id.serialize(),
            &config.namespace,
            name_hash,
            record_type,
            key_opt,
        ),
    )?;
    if record_account.owner != program_id || record_account.data_is_empty() {
        return Err(ProgramError::UninitializedAccount);
    }
    let existing = load::<RecordAccount>(record_account)?;
    if existing.revision != expected_revision
        || existing.record_type != record_type
        || existing.name_hash != name_hash
        || existing.owner_snapshot != name.owner
        || existing.record_epoch != name.record_epoch
    {
        return Err(ProgramError::InvalidAccountData);
    }
    if record_type == RecordType::Text && existing.value.text_key() != Some(text_key.as_str()) {
        return Err(ProgramError::InvalidAccountData);
    }
    record_account.realloc(0, false)
}

fn set_primary(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    name_hash: [u8; 32],
) -> Result<(), ProgramError> {
    let iterator = &mut accounts.iter();
    let owner = next_account_info(iterator)?;
    let config_account = next_account_info(iterator)?;
    let name_account = next_account_info(iterator)?;
    let reverse_account = next_account_info(iterator)?;
    require_signer(owner)?;
    let config = load_config(program_id, config_account)?;
    let mut name = load_name(program_id, name_account, &config, name_hash)?;
    ensure_name_active(&name, current_unix_timestamp()?)?;
    require_owner(owner, &name.owner)?;
    require_address(
        reverse_account,
        derive_reverse_address(program_id.serialize(), &config.namespace, name.owner),
    )?;
    let reverse = transition::set_primary(&mut name);
    if reverse_account.owner == program_id {
        // Existing reverse PDA (or prior underfunded create).
    } else if reverse_account.data_is_empty() {
        let namespace = namespace_hash(ARCH_NAMESPACE);
        let seeds = [
            b"ans:reverse:v1".as_slice(),
            namespace.as_slice(),
            name.owner.as_slice(),
        ];
        let bytes = encode_state(&reverse);
        create_pda(
            program_id,
            owner,
            reverse_account,
            accounts,
            &seeds,
            bytes.len(),
        )?;
    } else {
        return Err(ProgramError::IncorrectProgramId);
    }
    store(owner, name_account, accounts, &name)?;
    store(owner, reverse_account, accounts, &reverse)
}

fn clear_primary(program_id: &Pubkey, accounts: &[AccountInfo]) -> Result<(), ProgramError> {
    let iterator = &mut accounts.iter();
    let owner = next_account_info(iterator)?;
    let reverse_account = next_account_info(iterator)?;
    require_signer(owner)?;
    if reverse_account.owner != program_id {
        return Err(ProgramError::IncorrectProgramId);
    }
    let reverse = load::<ans_protocol::ReverseAccount>(reverse_account)?;
    require_owner(owner, &reverse.owner)?;
    reverse_account.realloc(0, false)
}

fn list_name(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    name_hash: [u8; 32],
    currency: QuoteCurrency,
    price: u64,
) -> Result<(), ProgramError> {
    if price == 0 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let iterator = &mut accounts.iter();
    let seller = next_account_info(iterator)?;
    let config_account = next_account_info(iterator)?;
    let name_account = next_account_info(iterator)?;
    let listing_account = next_account_info(iterator)?;
    require_signer(seller)?;
    let config = load_config(program_id, config_account)?;
    ensure_unpaused(&config)?;
    match currency {
        QuoteCurrency::Arch => {}
        QuoteCurrency::Btc => {
            expected_abtc_mint(&config)?;
        }
        QuoteCurrency::Usd => {
            let _system_program = next_account_info(iterator)?;
            let pricing_account = next_account_info(iterator)?;
            require_address(
                pricing_account,
                derive_pricing_address(program_id.serialize(), config.network_id, &config.namespace),
            )?;
            let pricing = load_optional_pricing(program_id, pricing_account, &config)?;
            marketplace::resolve_usd_listing_mint(pricing.as_ref())?;
        }
    }
    let name = load_name(program_id, name_account, &config, name_hash)?;
    ensure_name_active(&name, current_unix_timestamp()?)?;
    require_owner(seller, &name.owner)?;
    let listing_address =
        derive_listing_address(program_id.serialize(), &config.namespace, name_hash);
    require_address(listing_account, listing_address)?;
    if listing_is_active(listing_account)? {
        return Err(ProgramError::Custom(2));
    }
    let listing = marketplace::create_listing(name_hash, name.owner, currency, price);
    let bytes = encode_state(&listing);
    let namespace = namespace_hash(ARCH_NAMESPACE);
    let seeds: [&[u8]; 3] = [b"ans:listing:v1", namespace.as_slice(), name_hash.as_slice()];
    if listing_account.owner == program_id {
        // Re-list into an existing deactivated listing PDA.
    } else if listing_account.data_is_empty() {
        create_pda(
            program_id,
            seller,
            listing_account,
            accounts,
            &seeds,
            bytes.len(),
        )?;
    } else {
        return Err(ProgramError::IncorrectProgramId);
    }
    store(seller, listing_account, accounts, &listing)
}

fn cancel_listing(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    name_hash: [u8; 32],
) -> Result<(), ProgramError> {
    let iterator = &mut accounts.iter();
    let seller = next_account_info(iterator)?;
    let config_account = next_account_info(iterator)?;
    let name_account = next_account_info(iterator)?;
    let listing_account = next_account_info(iterator)?;
    require_signer(seller)?;
    let config = load_config(program_id, config_account)?;
    ensure_unpaused(&config)?;
    let name = load_name(program_id, name_account, &config, name_hash)?;
    require_owner(seller, &name.owner)?;
    let mut listing = load_active_listing(program_id, listing_account, &config, name_hash)?;
    if listing.seller != name.owner {
        return Err(ProgramError::InvalidAccountData);
    }
    marketplace::deactivate_listing(&mut listing);
    store(seller, listing_account, accounts, &listing)
}

fn buy_name(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    name_hash: [u8; 32],
) -> Result<(), ProgramError> {
    let iterator = &mut accounts.iter();
    let buyer = next_account_info(iterator)?;
    let seller = next_account_info(iterator)?;
    let config_account = next_account_info(iterator)?;
    let name_account = next_account_info(iterator)?;
    let listing_account = next_account_info(iterator)?;
    require_signer(buyer)?;
    let config = load_config(program_id, config_account)?;
    ensure_unpaused(&config)?;
    let mut name = load_name(program_id, name_account, &config, name_hash)?;
    ensure_name_active(&name, current_unix_timestamp()?)?;
    let mut listing = load_active_listing(program_id, listing_account, &config, name_hash)?;
    if name.owner != listing.seller {
        return Err(ProgramError::InvalidAccountData);
    }
    if seller.key.serialize() != listing.seller {
        return Err(ProgramError::InvalidAccountData);
    }
    if buyer.key.serialize() == listing.seller {
        return Err(ProgramError::InvalidInstructionData);
    }
    match listing.currency {
        QuoteCurrency::Arch => {
            transfer_lamports(buyer, seller, listing.price)?;
        }
        QuoteCurrency::Btc => {
            let buyer_ata = next_account_info(iterator)?;
            let seller_ata = next_account_info(iterator)?;
            let mint = next_account_info(iterator)?;
            let token_program = next_account_info(iterator)?;
            let expected_mint = expected_abtc_mint(&config)?;
            verify_and_transfer_spl_token(
                buyer,
                buyer_ata,
                seller_ata,
                &listing.seller,
                mint,
                &expected_mint,
                token_program,
                listing.price,
            )?;
        }
        QuoteCurrency::Usd => {
            let buyer_ata = next_account_info(iterator)?;
            let seller_ata = next_account_info(iterator)?;
            let mint = next_account_info(iterator)?;
            let token_program = next_account_info(iterator)?;
            let pricing_account = next_account_info(iterator)?;
            require_address(
                pricing_account,
                derive_pricing_address(program_id.serialize(), config.network_id, &config.namespace),
            )?;
            let pricing = load_optional_pricing(program_id, pricing_account, &config)?;
            let expected_mint = marketplace::resolve_usd_listing_mint(pricing.as_ref())?;
            verify_and_transfer_spl_token(
                buyer,
                buyer_ata,
                seller_ata,
                &listing.seller,
                mint,
                &expected_mint,
                token_program,
                listing.price,
            )?;
        }
    }
    transition::transfer(&mut name, buyer.key.serialize());
    marketplace::deactivate_listing(&mut listing);
    store(buyer, name_account, accounts, &name)?;
    store(buyer, listing_account, accounts, &listing)
}

fn make_offer(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    name_hash: [u8; 32],
    currency: QuoteCurrency,
    price: u64,
) -> Result<(), ProgramError> {
    if price == 0 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let iterator = &mut accounts.iter();
    let buyer = next_account_info(iterator)?;
    let config_account = next_account_info(iterator)?;
    let name_account = next_account_info(iterator)?;
    let offer_account = next_account_info(iterator)?;
    require_signer(buyer)?;
    let config = load_config(program_id, config_account)?;
    ensure_unpaused(&config)?;
    ensure_offer_quote_supported(&config, currency)?;
    let name = load_name(program_id, name_account, &config, name_hash)?;
    ensure_name_active(&name, current_unix_timestamp()?)?;
    if name.owner == buyer.key.serialize() {
        return Err(ProgramError::InvalidInstructionData);
    }
    let offer_address = derive_offer_address(
        program_id.serialize(),
        &config.namespace,
        name_hash,
        buyer.key.serialize(),
    );
    require_address(offer_account, offer_address)?;
    if offer_is_active(offer_account)? {
        return Err(ProgramError::Custom(2));
    }
    let offer = marketplace::create_offer(name_hash, buyer.key.serialize(), currency, price);
    let bytes = encode_state(&offer);
    let namespace = namespace_hash(ARCH_NAMESPACE);
    let buyer_bytes = buyer.key.serialize();
    let seeds: [&[u8]; 4] = [
        b"ans:offer:v1",
        namespace.as_slice(),
        name_hash.as_slice(),
        buyer_bytes.as_slice(),
    ];
    if offer_account.owner == program_id {
        // Reuse deactivated offer PDA.
    } else if offer_account.data_is_empty() {
        create_pda(
            program_id,
            buyer,
            offer_account,
            accounts,
            &seeds,
            bytes.len(),
        )?;
    } else {
        return Err(ProgramError::IncorrectProgramId);
    }
    store(buyer, offer_account, accounts, &offer)?;
    if currency == QuoteCurrency::Arch {
        transfer_lamports(buyer, offer_account, price)?;
    }
    Ok(())
}

fn cancel_offer(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    name_hash: [u8; 32],
) -> Result<(), ProgramError> {
    let iterator = &mut accounts.iter();
    let buyer = next_account_info(iterator)?;
    let config_account = next_account_info(iterator)?;
    let offer_account = next_account_info(iterator)?;
    require_signer(buyer)?;
    let config = load_config(program_id, config_account)?;
    ensure_unpaused(&config)?;
    let mut offer = load_active_offer(
        program_id,
        offer_account,
        &config,
        name_hash,
        buyer.key.serialize(),
    )?;
    if offer.currency == QuoteCurrency::Arch {
        transfer_lamports(offer_account, buyer, offer.price)?;
    }
    marketplace::deactivate_offer(&mut offer);
    store(buyer, offer_account, accounts, &offer)
}

fn accept_offer(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    name_hash: [u8; 32],
    buyer_key: ArchAddress,
) -> Result<(), ProgramError> {
    let iterator = &mut accounts.iter();
    let seller = next_account_info(iterator)?;
    let buyer = next_account_info(iterator)?;
    let config_account = next_account_info(iterator)?;
    let name_account = next_account_info(iterator)?;
    let offer_account = next_account_info(iterator)?;
    let listing_account = next_account_info(iterator)?;
    require_signer(seller)?;
    let config = load_config(program_id, config_account)?;
    ensure_unpaused(&config)?;
    let mut name = load_name(program_id, name_account, &config, name_hash)?;
    ensure_name_active(&name, current_unix_timestamp()?)?;
    require_owner(seller, &name.owner)?;
    if buyer.key.serialize() != buyer_key {
        return Err(ProgramError::InvalidAccountData);
    }
    let mut offer = load_active_offer(program_id, offer_account, &config, name_hash, buyer_key)?;
    match offer.currency {
        QuoteCurrency::Arch => {
            transfer_lamports(offer_account, seller, offer.price)?;
        }
        QuoteCurrency::Btc => {
            require_signer(buyer)?;
            let buyer_ata = next_account_info(iterator)?;
            let seller_ata = next_account_info(iterator)?;
            let mint = next_account_info(iterator)?;
            let token_program = next_account_info(iterator)?;
            let expected_mint = expected_abtc_mint(&config)?;
            verify_and_transfer_spl_token(
                buyer,
                buyer_ata,
                seller_ata,
                &name.owner,
                mint,
                &expected_mint,
                token_program,
                offer.price,
            )?;
        }
        QuoteCurrency::Usd => {
            return Err(ProgramError::InvalidInstructionData);
        }
    }
    transition::transfer(&mut name, buyer_key);
    marketplace::deactivate_offer(&mut offer);
    require_address(
        listing_account,
        derive_listing_address(program_id.serialize(), &config.namespace, name_hash),
    )?;
    if listing_is_active(listing_account)? {
        let mut listing = load::<ListingAccount>(listing_account)?;
        marketplace::deactivate_listing(&mut listing);
        store(seller, listing_account, accounts, &listing)?;
    }
    store(seller, name_account, accounts, &name)?;
    store(seller, offer_account, accounts, &offer)
}

#[allow(clippy::too_many_arguments)]
fn verify_and_transfer_spl_token<'a>(
    authority: &AccountInfo<'a>,
    source: &AccountInfo<'a>,
    destination: &AccountInfo<'a>,
    expected_destination_owner: &ArchAddress,
    mint: &AccountInfo<'a>,
    expected_mint: &ArchAddress,
    token_program: &AccountInfo<'a>,
    amount: u64,
) -> Result<(), ProgramError> {
    if mint.key.serialize() != *expected_mint {
        return Err(ProgramError::InvalidAccountData);
    }
    if token_program.key.serialize() != TOKEN_PROGRAM_ID_BYTES {
        return Err(ProgramError::IncorrectProgramId);
    }
    if source.owner.serialize() != TOKEN_PROGRAM_ID_BYTES
        || destination.owner.serialize() != TOKEN_PROGRAM_ID_BYTES
    {
        return Err(ProgramError::IncorrectProgramId);
    }
    {
        let src_data = source.data.borrow();
        marketplace::validate_spl_token_account(&src_data, expected_mint, &authority.key.serialize())?;
    }
    {
        let dst_data = destination.data.borrow();
        marketplace::validate_spl_token_account(&dst_data, expected_mint, expected_destination_owner)?;
    }
    transfer_spl_token(authority, source, destination, mint, token_program, amount)
}

fn transfer_lamports(
    from: &AccountInfo,
    to: &AccountInfo,
    amount: u64,
) -> Result<(), ProgramError> {
    let mut from_lamports = from.try_borrow_mut_lamports()?;
    let mut to_lamports = to.try_borrow_mut_lamports()?;
    if **from_lamports < amount {
        return Err(ProgramError::InsufficientFunds);
    }
    **from_lamports -= amount;
    **to_lamports = to_lamports
        .checked_add(amount)
        .ok_or(ProgramError::InsufficientFunds)?;
    Ok(())
}

fn transfer_spl_token<'a>(
    authority: &AccountInfo<'a>,
    source: &AccountInfo<'a>,
    destination: &AccountInfo<'a>,
    mint: &AccountInfo<'a>,
    token_program: &AccountInfo<'a>,
    amount: u64,
) -> Result<(), ProgramError> {
    let mut data = Vec::with_capacity(9);
    data.push(SPL_TOKEN_TRANSFER_TAG);
    data.extend_from_slice(&amount.to_le_bytes());
    let ix = Instruction {
        program_id: *token_program.key,
        accounts: vec![
            AccountMeta::new(*source.key, false),
            AccountMeta::new(*destination.key, false),
            AccountMeta::new_readonly(*authority.key, true),
        ],
        data,
    };
    // Keep mint in the account metas passed to invoke for token programs that
    // expect remaining accounts; classic SPL Transfer does not require it.
    let _ = mint;
    invoke(&ix, &[source.clone(), destination.clone(), authority.clone()])
}

fn listing_is_active(account: &AccountInfo) -> Result<bool, ProgramError> {
    if account.owner == &Pubkey::system_program() || account.data_is_empty() {
        return Ok(false);
    }
    let listing = load::<ListingAccount>(account)?;
    listing
        .header
        .validate(LISTING_ACCOUNT_DISCRIMINATOR)
        .map_err(|_| ProgramError::InvalidAccountData)?;
    Ok(listing.active)
}

fn offer_is_active(account: &AccountInfo) -> Result<bool, ProgramError> {
    if account.owner == &Pubkey::system_program() || account.data_is_empty() {
        return Ok(false);
    }
    let offer = load::<OfferAccount>(account)?;
    offer
        .header
        .validate(OFFER_ACCOUNT_DISCRIMINATOR)
        .map_err(|_| ProgramError::InvalidAccountData)?;
    Ok(offer.active)
}

fn load_active_offer(
    program_id: &Pubkey,
    account: &AccountInfo,
    config: &RegistryConfig,
    name_hash: [u8; 32],
    buyer: ArchAddress,
) -> Result<OfferAccount, ProgramError> {
    if account.owner != program_id {
        return Err(ProgramError::IncorrectProgramId);
    }
    let offer = load::<OfferAccount>(account)?;
    offer
        .header
        .validate(OFFER_ACCOUNT_DISCRIMINATOR)
        .map_err(|_| ProgramError::InvalidAccountData)?;
    if offer.name_hash != name_hash || offer.buyer != buyer || !offer.active {
        return Err(ProgramError::Custom(3));
    }
    require_address(
        account,
        derive_offer_address(program_id.serialize(), &config.namespace, name_hash, buyer),
    )?;
    Ok(offer)
}

fn load_active_listing(
    program_id: &Pubkey,
    account: &AccountInfo,
    config: &RegistryConfig,
    name_hash: [u8; 32],
) -> Result<ListingAccount, ProgramError> {
    if account.owner != program_id {
        return Err(ProgramError::IncorrectProgramId);
    }
    let listing = load::<ListingAccount>(account)?;
    listing
        .header
        .validate(LISTING_ACCOUNT_DISCRIMINATOR)
        .map_err(|_| ProgramError::InvalidAccountData)?;
    if listing.name_hash != name_hash || !listing.active {
        return Err(ProgramError::Custom(3));
    }
    require_address(
        account,
        derive_listing_address(program_id.serialize(), &config.namespace, name_hash),
    )?;
    Ok(listing)
}

fn load_config(program_id: &Pubkey, account: &AccountInfo) -> Result<RegistryConfig, ProgramError> {
    if account.owner != program_id {
        return Err(ProgramError::IncorrectProgramId);
    }
    let config = load::<RegistryConfig>(account)?;
    config
        .header
        .validate(REGISTRY_CONFIG_DISCRIMINATOR)
        .map_err(|_| ProgramError::InvalidAccountData)?;
    if config.namespace != ARCH_NAMESPACE || !supported_network_id(config.network_id) {
        return Err(ProgramError::InvalidAccountData);
    }
    let (expected_bitcoin, expected_mainnet) = network_policy(config.network_id)?;
    if config.bitcoin_network != expected_bitcoin || config.mainnet_enabled != expected_mainnet {
        return Err(ProgramError::InvalidAccountData);
    }
    require_address(
        account,
        derive_config_address(program_id.serialize(), config.network_id, &config.namespace),
    )?;
    Ok(config)
}

fn load_optional_pricing(
    program_id: &Pubkey,
    account: &AccountInfo,
    config: &RegistryConfig,
) -> Result<Option<PricingConfig>, ProgramError> {
    if account.owner == &Pubkey::system_program() && account.data_is_empty() {
        return Ok(None);
    }
    if account.owner != program_id {
        return Err(ProgramError::IncorrectProgramId);
    }
    let pricing = decode_pricing_config(&account.data.borrow())
        .map_err(|_| ProgramError::InvalidAccountData)?;
    if pricing.network_id != config.network_id {
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(Some(pricing))
}

fn load_name(
    program_id: &Pubkey,
    account: &AccountInfo,
    config: &RegistryConfig,
    name_hash: [u8; 32],
) -> Result<ans_protocol::NameAccount, ProgramError> {
    if account.owner != program_id {
        return Err(ProgramError::IncorrectProgramId);
    }
    let name = load::<ans_protocol::NameAccount>(account)?;
    name.header
        .validate(NAME_ACCOUNT_DISCRIMINATOR)
        .map_err(|_| ProgramError::InvalidAccountData)?;
    if name.name_hash != name_hash {
        return Err(ProgramError::InvalidAccountData);
    }
    require_address(
        account,
        derive_name_address(program_id.serialize(), &config.namespace, name_hash),
    )?;
    Ok(name)
}

fn create_pda(
    program_id: &Pubkey,
    payer: &AccountInfo,
    account: &AccountInfo,
    accounts: &[AccountInfo],
    seeds: &[&[u8]],
    space: usize,
) -> Result<(), ProgramError> {
    // Arch create_account CPIs require the PDA bump in the signer seeds,
    // matching Autara's global-config / market creation path. Allocate the
    // full encoded size up front so the account is rent-exempt without a
    // later underfunded realloc.
    let (expected, bump) = Pubkey::find_program_address(seeds, program_id);
    if account.key != &expected {
        return Err(ProgramError::InvalidSeeds);
    }
    let bump = [bump];
    let mut signer_seeds = seeds.to_vec();
    signer_seeds.push(&bump);
    invoke_signed_unchecked(
        &system_instruction::create_account(
            payer.key,
            account.key,
            minimum_rent(space),
            space as u64,
            program_id,
        ),
        accounts,
        &[&signer_seeds],
    )
}

fn fund_rent_exempt(
    payer: &AccountInfo,
    account: &AccountInfo,
    accounts: &[AccountInfo],
    space: usize,
) -> Result<(), ProgramError> {
    let required = minimum_rent(space);
    let current = account.lamports();
    if current >= required {
        return Ok(());
    }
    let needed = required.saturating_sub(current);
    invoke_signed_unchecked(
        &system_instruction::transfer(payer.key, account.key, needed),
        accounts,
        &[],
    )
}

fn current_unix_timestamp() -> Result<u64, ProgramError> {
    let ts = get_clock().unix_timestamp;
    u64::try_from(ts).map_err(|_| ProgramError::InvalidAccountData)
}

fn ensure_name_active(
    name: &ans_protocol::NameAccount,
    now_secs: u64,
) -> Result<(), ProgramError> {
    if availability::is_name_active(name, now_secs) {
        Ok(())
    } else {
        Err(ProgramError::Custom(3))
    }
}

fn config_is_initialized(account: &AccountInfo) -> bool {
    load::<RegistryConfig>(account)
        .ok()
        .and_then(|config| {
            config
                .header
                .validate(REGISTRY_CONFIG_DISCRIMINATOR)
                .ok()
                .map(|_| true)
        })
        .unwrap_or(false)
}

fn load<T: BorshDeserialize>(account: &AccountInfo) -> Result<T, ProgramError> {
    if account.owner == &Pubkey::system_program() {
        return Err(ProgramError::UninitializedAccount);
    }
    decode_state(&account.data.borrow()).map_err(|_| ProgramError::InvalidAccountData)
}

fn store<T: borsh::BorshSerialize>(
    payer: &AccountInfo,
    account: &AccountInfo,
    accounts: &[AccountInfo],
    state: &T,
) -> Result<(), ProgramError> {
    let bytes = encode_state(state);
    store_bytes(payer, account, accounts, &bytes)
}

fn store_bytes(
    payer: &AccountInfo,
    account: &AccountInfo,
    accounts: &[AccountInfo],
    bytes: &[u8],
) -> Result<(), ProgramError> {
    fund_rent_exempt(payer, account, accounts, bytes.len())?;
    if account.data_len() != bytes.len() {
        account.realloc(bytes.len(), false)?;
    }
    account.data.borrow_mut().copy_from_slice(bytes);
    Ok(())
}

fn require_signer(account: &AccountInfo) -> Result<(), ProgramError> {
    if account.is_signer {
        Ok(())
    } else {
        Err(ProgramError::MissingRequiredSignature)
    }
}

fn require_owner(signer: &AccountInfo, owner: &ArchAddress) -> Result<(), ProgramError> {
    if signer.key.serialize() == *owner {
        Ok(())
    } else {
        Err(ProgramError::MissingRequiredSignature)
    }
}

fn require_address(account: &AccountInfo, expected: ArchAddress) -> Result<(), ProgramError> {
    if account.key.serialize() == expected {
        Ok(())
    } else {
        Err(ProgramError::InvalidSeeds)
    }
}

fn ensure_unpaused(config: &RegistryConfig) -> Result<(), ProgramError> {
    if config.paused {
        Err(ProgramError::Custom(1))
    } else {
        Ok(())
    }
}
