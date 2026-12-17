use ans_protocol::{
    derive::{
        derive_config_address, derive_name_address, derive_record_address,
        derive_reverse_address, derive_text_record_address,
    },
    name::{canonicalize_name, name_hash},
    resolve::{resolve_owner, resolve_primary, resolve_record, AccountAt},
    state::{
        decode_state, encode_state, AccountHeader, BitcoinNetwork, NameAccount, RecordAccount,
        RecordType, RecordValue, RegistryConfig, ReverseAccount, TokenProgramConfig,
        NAME_ACCOUNT_DISCRIMINATOR, RECORD_ACCOUNT_DISCRIMINATOR, REGISTRY_CONFIG_DISCRIMINATOR,
        REVERSE_ACCOUNT_DISCRIMINATOR,
    },
    validate::{
        derive_token_ata, encode_taproot_address, parse_taproot_address, validate_record_value,
    },
    AnsError,
};

const PROGRAM_ID: [u8; 32] = [7; 32];
const OWNER: [u8; 32] = [9; 32];
const TOKEN_ID: [u8; 32] = [3; 32];

fn config() -> RegistryConfig {
    RegistryConfig {
        header: AccountHeader::initialized(REGISTRY_CONFIG_DISCRIMINATOR),
        program_version: 1,
        network_id: 31337,
        namespace: ".arch".to_owned(),
        namespace_authority: [8; 32],
        grace_period_slots: 50,
        min_registration_slots: 10,
        max_registration_slots: 100_000,
        bitcoin_network: BitcoinNetwork::Testnet,
        token_programs: vec![TokenProgramConfig {
            token_program_id: [2; 32],
            associated_token_program_id: [4; 32],
        }],
        paused: false,
        mainnet_enabled: false,
    }
}

fn named_accounts() -> (AccountAt<RegistryConfig>, AccountAt<NameAccount>) {
    let config = config();
    let hash = name_hash("alice.arch").unwrap();
    let name = NameAccount {
        header: AccountHeader::initialized(NAME_ACCOUNT_DISCRIMINATOR),
        name_hash: hash,
        canonical_label: "alice".to_owned(),
        owner: OWNER,
        registered_at_slot: 100,
        expires_at_slot: 200,
        record_epoch: 4,
        primary_binding_nonce: 8,
    };
    (
        AccountAt {
            address: derive_config_address(PROGRAM_ID, config.network_id, &config.namespace),
            state: config,
        },
        AccountAt {
            address: derive_name_address(PROGRAM_ID, ".arch", hash),
            state: name,
        },
    )
}

#[test]
fn canonicalization_enforces_the_arch_namespace_and_label_policy() {
    assert_eq!(
        canonicalize_name("valid-name9.arch").unwrap(),
        "valid-name9.arch"
    );
    assert_eq!(
        canonicalize_name("Valid.arch"),
        Err(AnsError::InvalidLabelCharacter)
    );
    assert_eq!(
        canonicalize_name("name--two.arch"),
        Err(AnsError::InvalidHyphenPlacement)
    );
    assert_eq!(
        canonicalize_name("alice.test"),
        Err(AnsError::InvalidSuffix)
    );
}

#[test]
fn state_codec_round_trips_and_rejects_trailing_bytes() {
    let config = config();
    let mut bytes = encode_state(&config);
    assert_eq!(decode_state::<RegistryConfig>(&bytes).unwrap(), config);
    bytes.push(0);
    assert!(decode_state::<RegistryConfig>(&bytes).is_err());
}

#[test]
fn forward_resolution_requires_a_live_name_at_its_derived_address() {
    let (config, name) = named_accounts();
    assert_eq!(
        resolve_owner(PROGRAM_ID, &config, "alice.arch", &name, 199).unwrap(),
        OWNER
    );
    assert_eq!(
        resolve_owner(PROGRAM_ID, &config, "alice.arch", &name, 200),
        Err(AnsError::InactiveName)
    );
}

#[test]
fn stale_records_do_not_resolve_after_a_transfer_epoch_change() {
    let (config, name) = named_accounts();
    let record = RecordAccount {
        header: AccountHeader::initialized(RECORD_ACCOUNT_DISCRIMINATOR),
        name_hash: name.state.name_hash,
        record_type: RecordType::ArchOwner,
        owner_snapshot: OWNER,
        record_epoch: 3,
        revision: 1,
        value: RecordValue::ArchOwner(OWNER),
        updated_at_slot: 110,
    };
    let record = AccountAt {
        address: derive_record_address(
            PROGRAM_ID,
            &config.state.namespace,
            name.state.name_hash,
            RecordType::ArchOwner,
        ),
        state: record,
    };

    assert_eq!(
        resolve_record(
            PROGRAM_ID,
            &config,
            "alice.arch",
            &name,
            &record,
            RecordType::ArchOwner,
            150,
        ),
        Err(AnsError::StaleRecord)
    );
}

#[test]
fn reverse_resolution_rechecks_live_name_ownership_and_nonce() {
    let (config, name) = named_accounts();
    let reverse = AccountAt {
        address: derive_reverse_address(PROGRAM_ID, &config.state.namespace, OWNER),
        state: ReverseAccount {
            header: AccountHeader::initialized(REVERSE_ACCOUNT_DISCRIMINATOR),
            owner: OWNER,
            primary_name_hash: name.state.name_hash,
            binding_nonce: name.state.primary_binding_nonce,
            updated_at_slot: 120,
        },
    };
    assert_eq!(
        resolve_primary(PROGRAM_ID, &config, &reverse, &name, 150).unwrap(),
        "alice.arch"
    );
}

#[test]
fn taproot_records_are_canonical_and_network_specific() {
    let record = encode_taproot_address([11; 32], BitcoinNetwork::Testnet).unwrap();
    let parsed = parse_taproot_address(&record, BitcoinNetwork::Testnet).unwrap();
    assert_eq!(
        parsed,
        RecordValue::BitcoinTaproot {
            witness_program: [11; 32]
        }
    );
    assert_eq!(
        parse_taproot_address(&record, BitcoinNetwork::Mainnet),
        Err(AnsError::InvalidTaprootAddress)
    );
}

#[test]
fn token_records_must_use_the_configured_ata_derivation() {
    let (config, name) = named_accounts();
    let token_program = &config.state.token_programs[0];
    let ata = derive_token_ata(OWNER, TOKEN_ID, token_program);
    let record = AccountAt {
        address: derive_record_address(
            PROGRAM_ID,
            &config.state.namespace,
            name.state.name_hash,
            RecordType::TokenAta,
        ),
        state: RecordAccount {
            header: AccountHeader::initialized(RECORD_ACCOUNT_DISCRIMINATOR),
            name_hash: name.state.name_hash,
            record_type: RecordType::TokenAta,
            owner_snapshot: OWNER,
            record_epoch: name.state.record_epoch,
            revision: 1,
            value: RecordValue::TokenAta {
                token_id: TOKEN_ID,
                ata,
            },
            updated_at_slot: 120,
        },
    };

    assert!(resolve_record(
        PROGRAM_ID,
        &config,
        "alice.arch",
        &name,
        &record,
        RecordType::TokenAta,
        150,
    )
    .is_ok());
}

#[test]
fn text_records_use_key_hashed_pdas_and_validate_shape() {
    let (config, name) = named_accounts();
    let key = "eth";
    let value = RecordValue::Text {
        key: key.to_owned(),
        value: format!("0x{}", "ab".repeat(20)),
    };
    let record = AccountAt {
        address: derive_text_record_address(
            PROGRAM_ID,
            &config.state.namespace,
            name.state.name_hash,
            key,
        ),
        state: RecordAccount {
            header: AccountHeader::initialized(RECORD_ACCOUNT_DISCRIMINATOR),
            name_hash: name.state.name_hash,
            record_type: RecordType::Text,
            owner_snapshot: OWNER,
            record_epoch: name.state.record_epoch,
            revision: 1,
            value: value.clone(),
            updated_at_slot: 120,
        },
    };
    assert_eq!(
        resolve_record(
            PROGRAM_ID,
            &config,
            "alice.arch",
            &name,
            &record,
            RecordType::Text,
            150,
        )
        .unwrap(),
        value
    );
    assert_eq!(
        validate_record_value(
            &config.state,
            &name.state,
            RecordType::Text,
            &RecordValue::Text {
                key: "ETH".into(),
                value: "x".into(),
            },
        ),
        Err(AnsError::InvalidTextRecord)
    );
}

#[test]
fn pricing_config_codec_and_derivation_round_trip() {
    use ans_protocol::{
        derive::{derive_config_address, derive_pricing_address},
        state::{
            decode_pricing_config, encode_pricing_config, encode_state, PricingConfig,
            PricingConfigV1, DEFAULT_GRACE_PERIOD_SECS, PRICING_CONFIG_DISCRIMINATOR,
            PRICING_STATE_VERSION_V2,
        },
    };

    // v1 flat pricing (160 bytes) promotes cleanly into equal tiers + default grace.
    let v1 = PricingConfigV1 {
        header: AccountHeader::initialized(PRICING_CONFIG_DISCRIMINATOR),
        network_id: 1,
        usdt_mint: [10; 32],
        usdt_treasury_ata: [11; 32],
        usdt_fee: 5_000_000,
        abtc_mint: [12; 32],
        abtc_treasury_ata: [13; 32],
        abtc_fee: 5_000,
        fees_enabled: true,
    };
    let encoded_v1 = encode_state(&v1);
    assert_eq!(encoded_v1.len(), 160);
    let decoded_v1 = decode_pricing_config(&encoded_v1).unwrap();
    assert_eq!(decoded_v1.usdt_fee, 5_000_000);
    assert_eq!(decoded_v1.usdt_fee_4, 5_000_000);
    assert_eq!(decoded_v1.usdt_fee_1, 5_000_000);
    assert_eq!(decoded_v1.grace_period_secs, DEFAULT_GRACE_PERIOD_SECS);
    assert_eq!(encode_pricing_config(&decoded_v1), encoded_v1);

    // v2 tiered pricing (232 bytes) round-trips all 5 tiers + grace period.
    let v2 = PricingConfig {
        header: AccountHeader::initialized_version(
            PRICING_CONFIG_DISCRIMINATOR,
            PRICING_STATE_VERSION_V2,
        ),
        network_id: 1,
        usdt_mint: [10; 32],
        usdt_treasury_ata: [11; 32],
        usdt_fee: 3_500_000,
        abtc_mint: [12; 32],
        abtc_treasury_ata: [13; 32],
        abtc_fee: 5_000,
        fees_enabled: true,
        usdt_fee_4: 25_000_000,
        usdt_fee_3: 75_000_000,
        usdt_fee_2: 250_000_000,
        usdt_fee_1: 500_000_000,
        abtc_fee_4: 35_000,
        abtc_fee_3: 107_000,
        abtc_fee_2: 357_000,
        abtc_fee_1: 714_000,
        grace_period_secs: DEFAULT_GRACE_PERIOD_SECS,
    };
    let encoded_v2 = encode_pricing_config(&v2);
    assert_eq!(encoded_v2.len(), 232);
    let decoded_v2 = decode_pricing_config(&encoded_v2).unwrap();
    assert_eq!(decoded_v2, v2);
    assert_eq!(decoded_v2.annual_usdt_fee(1), 500_000_000);
    assert_eq!(decoded_v2.annual_usdt_fee(2), 250_000_000);
    assert_eq!(decoded_v2.annual_usdt_fee(3), 75_000_000);
    assert_eq!(decoded_v2.annual_usdt_fee(4), 25_000_000);
    assert_eq!(decoded_v2.annual_usdt_fee(5), 3_500_000);
    assert_eq!(decoded_v2.annual_usdt_fee(12), 3_500_000);

    let pricing_addr = derive_pricing_address(PROGRAM_ID, 1, ".arch");
    assert_ne!(pricing_addr, derive_config_address(PROGRAM_ID, 1, ".arch"));
    assert_ne!(pricing_addr, derive_pricing_address(PROGRAM_ID, 2, ".arch"));
}

#[test]
fn usd_listing_and_instruction_codec_round_trip() {
    use ans_protocol::{
        instruction::NameInstruction,
        state::{ListingAccount, QuoteCurrency, LISTING_ACCOUNT_DISCRIMINATOR},
    };

    let hash = name_hash("alice.arch").unwrap();
    let listing = ListingAccount {
        header: AccountHeader::initialized(LISTING_ACCOUNT_DISCRIMINATOR),
        name_hash: hash,
        seller: OWNER,
        currency: QuoteCurrency::Usd,
        price: 25_000_000,
        created_at_slot: 0,
        active: true,
    };
    let encoded_listing = encode_state(&listing);
    assert_eq!(decode_state::<ListingAccount>(&encoded_listing).unwrap(), listing);

    let ix = NameInstruction::ListName {
        name_hash: hash,
        currency: QuoteCurrency::Usd,
        price: 25_000_000,
    };
    let encoded_ix = encode_state(&ix);
    assert_eq!(decode_state::<NameInstruction>(&encoded_ix).unwrap(), ix);
    // Variant tag for QuoteCurrency::Usd must be 2 (Arch = 0, Btc = 1, Usd = 2).
    assert_eq!(encoded_ix[1 + 32], 2);
}
