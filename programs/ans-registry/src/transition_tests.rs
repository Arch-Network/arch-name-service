use ans_protocol::{
    state::{
        AccountHeader, BitcoinNetwork, RecordType, RecordValue, RegistryConfig,
        DEFAULT_GRACE_PERIOD_SECS, PERMANENT_EXPIRY, REGISTRY_CONFIG_DISCRIMINATOR,
        SECONDS_PER_YEAR,
    },
    AnsError,
};

use crate::transition::{register, register_annual, renew, set_primary, set_record, transfer};

fn config() -> RegistryConfig {
    RegistryConfig {
        header: AccountHeader::initialized(REGISTRY_CONFIG_DISCRIMINATOR),
        program_version: 1,
        network_id: 2,
        namespace: ".arch".to_owned(),
        namespace_authority: [1; 32],
        grace_period_slots: 0,
        min_registration_slots: 0,
        max_registration_slots: 0,
        bitcoin_network: BitcoinNetwork::Testnet,
        token_programs: vec![],
        paused: false,
        mainnet_enabled: false,
    }
}

#[test]
fn grandfathered_registration_is_permanent_and_transfer_invalidates_records() {
    let mut name = register("alice".to_owned(), [2; 32]).unwrap();
    assert_eq!(name.expires_at_slot, PERMANENT_EXPIRY);
    let record = set_record(
        &config(),
        &name,
        None,
        RecordType::ArchOwner,
        RecordValue::ArchOwner([2; 32]),
        0,
    )
    .unwrap();

    transfer(&mut name, [3; 32]);
    assert_ne!(record.record_epoch, name.record_epoch);
    assert_ne!(record.owner_snapshot, name.owner);
}

#[test]
fn annual_registration_renewal_and_grace_period() {
    let t0 = 1_800_000_000_u64;
    let mut name = register_annual("alice".to_owned(), [2; 32], t0, 2, None).unwrap();
    assert_eq!(name.registered_at_slot, t0);
    assert_eq!(name.expires_at_slot, t0 + 2 * SECONDS_PER_YEAR);
    assert_eq!(name.record_epoch, 1);

    // Renew while active extends from prior expiry.
    renew(&mut name, t0 + 100, DEFAULT_GRACE_PERIOD_SECS, 1).unwrap();
    assert_eq!(name.expires_at_slot, t0 + 3 * SECONDS_PER_YEAR);

    // Renew during grace period extends from prior expiry (not `now`), so grace cannot be gamed.
    let in_grace = name.expires_at_slot + 10_000;
    renew(&mut name, in_grace, DEFAULT_GRACE_PERIOD_SECS, 1).unwrap();
    assert_eq!(name.expires_at_slot, t0 + 4 * SECONDS_PER_YEAR);

    // Past grace period: renewal is rejected.
    let past_grace = name.expires_at_slot + DEFAULT_GRACE_PERIOD_SECS;
    assert_eq!(
        renew(&mut name, past_grace, DEFAULT_GRACE_PERIOD_SECS, 1),
        Err(AnsError::InactiveName)
    );
}

#[test]
fn renewing_permanent_name_is_rejected() {
    let mut permanent = register("og".to_owned(), [2; 32]).unwrap();
    assert_eq!(
        renew(&mut permanent, 1_800_000_000, DEFAULT_GRACE_PERIOD_SECS, 1),
        Err(AnsError::InactiveName)
    );
}

#[test]
fn reclaiming_expired_name_invalidates_prior_records_and_reverse() {
    let t0 = 1_800_000_000_u64;
    let mut prior = register_annual("alice".to_owned(), [2; 32], t0, 1, None).unwrap();
    let old_record = set_record(
        &config(),
        &prior,
        None,
        RecordType::ArchOwner,
        RecordValue::ArchOwner([2; 32]),
        0,
    )
    .unwrap();
    let old_reverse = set_primary(&mut prior);

    let reclaim_at = prior.expires_at_slot + DEFAULT_GRACE_PERIOD_SECS + 10;
    let reclaimed =
        register_annual("alice".to_owned(), [5; 32], reclaim_at, 1, Some(&prior)).unwrap();
    assert_eq!(reclaimed.owner, [5; 32]);
    assert_eq!(reclaimed.registered_at_slot, reclaim_at);
    assert_eq!(reclaimed.expires_at_slot, reclaim_at + SECONDS_PER_YEAR);
    assert!(reclaimed.record_epoch > old_record.record_epoch);
    assert!(reclaimed.primary_binding_nonce > old_reverse.binding_nonce);
}

#[test]
fn record_revisions_require_compare_and_swap() {
    let name = register("alice".to_owned(), [2; 32]).unwrap();
    let current = set_record(
        &config(),
        &name,
        None,
        RecordType::ArchOwner,
        RecordValue::ArchOwner([2; 32]),
        0,
    )
    .unwrap();
    assert_eq!(
        set_record(
            &config(),
            &name,
            Some(&current),
            RecordType::ArchOwner,
            RecordValue::ArchOwner([2; 32]),
            0,
        ),
        Err(AnsError::StaleRecord)
    );
}

#[test]
fn primary_binding_changes_on_transfer() {
    let mut name = register("alice".to_owned(), [2; 32]).unwrap();
    let reverse = set_primary(&mut name);
    transfer(&mut name, [3; 32]);
    assert_ne!(reverse.binding_nonce, name.primary_binding_nonce);
}
