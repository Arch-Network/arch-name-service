use ans_protocol::{
    name::name_hash,
    state::{
        AccountHeader, ArchAddress, NameAccount, RecordAccount, RecordType, RecordValue,
        ReverseAccount, NAME_ACCOUNT_DISCRIMINATOR, PERMANENT_EXPIRY, RECORD_ACCOUNT_DISCRIMINATOR,
        REVERSE_ACCOUNT_DISCRIMINATOR, SECONDS_PER_YEAR,
    },
    validate::validate_record_value,
    AnsError, RegistryConfig,
};

/// Constructs a grandfathered permanent `NameAccount` (used by unit tests
/// covering grandfathered names).
#[cfg(test)]
pub fn register(label: String, owner: ArchAddress) -> Result<NameAccount, AnsError> {
    Ok(NameAccount {
        header: AccountHeader::initialized(NAME_ACCOUNT_DISCRIMINATOR),
        name_hash: name_hash(&format!("{label}.arch"))?,
        canonical_label: label,
        owner,
        registered_at_slot: 0,
        expires_at_slot: PERMANENT_EXPIRY,
        record_epoch: 1,
        primary_binding_nonce: 0,
    })
}

/// Constructs an annual `NameAccount` expiring `years * SECONDS_PER_YEAR`
/// after `now_secs`. When reclaiming an expired-past-grace name, increments
/// `record_epoch` and `primary_binding_nonce` so previous records and reverse
/// bindings are invalidated.
pub fn register_annual(
    label: String,
    owner: ArchAddress,
    now_secs: u64,
    years: u64,
    prior_expired: Option<&NameAccount>,
) -> Result<NameAccount, AnsError> {
    let duration = years
        .checked_mul(SECONDS_PER_YEAR)
        .ok_or(AnsError::InactiveName)?;
    let expires_at = now_secs
        .checked_add(duration)
        .filter(|&ts| ts < PERMANENT_EXPIRY)
        .ok_or(AnsError::InactiveName)?;
    let (record_epoch, primary_binding_nonce) = match prior_expired {
        Some(prior) => (
            prior.record_epoch.saturating_add(1),
            prior.primary_binding_nonce.saturating_add(1),
        ),
        None => (1, 0),
    };
    Ok(NameAccount {
        header: AccountHeader::initialized(NAME_ACCOUNT_DISCRIMINATOR),
        name_hash: name_hash(&format!("{label}.arch"))?,
        canonical_label: label,
        owner,
        registered_at_slot: now_secs,
        expires_at_slot: expires_at,
        record_epoch,
        primary_binding_nonce,
    })
}

/// Extends an annual name's expiry by `years * SECONDS_PER_YEAR`.
///
/// Allowed while active OR during its post-expiry grace period; extends from
/// the prior `expires_at_slot` so grace-period time cannot be gamed. Rejects
/// grandfathered permanent names and names already past their grace period.
pub fn renew(
    name: &mut NameAccount,
    now_secs: u64,
    grace_period_secs: u64,
    years: u64,
) -> Result<(), AnsError> {
    if name.expires_at_slot == PERMANENT_EXPIRY {
        return Err(AnsError::InactiveName);
    }
    if now_secs >= name.expires_at_slot.saturating_add(grace_period_secs) {
        return Err(AnsError::InactiveName);
    }
    let delta = years
        .checked_mul(SECONDS_PER_YEAR)
        .ok_or(AnsError::InactiveName)?;
    let next_expiry = name
        .expires_at_slot
        .checked_add(delta)
        .filter(|&ts| ts < PERMANENT_EXPIRY)
        .ok_or(AnsError::InactiveName)?;
    name.expires_at_slot = next_expiry;
    Ok(())
}

pub fn transfer(name: &mut NameAccount, new_owner: ArchAddress) {
    name.owner = new_owner;
    name.record_epoch = name.record_epoch.saturating_add(1);
    name.primary_binding_nonce = name.primary_binding_nonce.saturating_add(1);
}

pub fn set_record(
    config: &RegistryConfig,
    name: &NameAccount,
    existing: Option<&RecordAccount>,
    record_type: RecordType,
    value: RecordValue,
    expected_revision: u64,
) -> Result<RecordAccount, AnsError> {
    validate_record_value(config, name, record_type, &value)?;
    let revision = match existing {
        Some(record) if record.revision == expected_revision => record.revision.saturating_add(1),
        Some(_) => return Err(AnsError::StaleRecord),
        None if expected_revision == 0 => 1,
        None => return Err(AnsError::StaleRecord),
    };
    Ok(RecordAccount {
        header: AccountHeader::initialized(RECORD_ACCOUNT_DISCRIMINATOR),
        name_hash: name.name_hash,
        record_type,
        owner_snapshot: name.owner,
        record_epoch: name.record_epoch,
        revision,
        value,
        updated_at_slot: 0,
    })
}

pub fn set_primary(name: &mut NameAccount) -> ReverseAccount {
    name.primary_binding_nonce = name.primary_binding_nonce.saturating_add(1);
    ReverseAccount {
        header: AccountHeader::initialized(REVERSE_ACCOUNT_DISCRIMINATOR),
        owner: name.owner,
        primary_name_hash: name.name_hash,
        binding_nonce: name.primary_binding_nonce,
        updated_at_slot: 0,
    }
}
