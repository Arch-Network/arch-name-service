//! Registration availability and lifecycle checks for name PDAs.
//!
//! A canonical `.arch` name maps to exactly one PDA:
//! - Grandfathered permanent names (`expires_at_slot == u64::MAX`) stay taken forever.
//! - Active annual names (`now < expires_at_slot`) and names in their post-expiry
//!   grace period (`expires_at_slot <= now < expires_at_slot + grace_period_secs`)
//!   are taken and cannot be re-registered.
//! - Expired names past their grace period (`now >= expires_at_slot + grace_period_secs`)
//!   may be re-registered, returning the prior `NameAccount` so `record_epoch` and
//!   `primary_binding_nonce` are incremented to invalidate old records and reverse
//!   bindings.
//! - Empty or zeroed program-owned data (incomplete creates) may be resumed; any
//!   other non-blank payload is rejected fail-closed.

use ans_protocol::{
    state::{decode_state, NameAccount, NAME_ACCOUNT_DISCRIMINATOR, PERMANENT_EXPIRY},
    AnsError,
};

/// True if the name is grandfathered permanent (`expires_at_slot == u64::MAX`).
pub fn is_permanent(name: &NameAccount) -> bool {
    name.expires_at_slot == PERMANENT_EXPIRY
}

/// True if the name is currently active (permanent or `now < expires_at_slot`).
pub fn is_name_active(name: &NameAccount, now_secs: u64) -> bool {
    is_permanent(name) || now_secs < name.expires_at_slot
}

/// True if an annual name has expired and passed its grace period, making it
/// eligible for re-registration.
pub fn is_name_reclaimable(name: &NameAccount, now_secs: u64, grace_period_secs: u64) -> bool {
    if is_permanent(name) {
        return false;
    }
    now_secs >= name.expires_at_slot.saturating_add(grace_period_secs)
}

/// Decodes an initialized `NameAccount` if the account holds one.
pub fn decode_initialized_name(data: &[u8]) -> Option<NameAccount> {
    let existing = decode_state::<NameAccount>(data).ok()?;
    existing.header.validate(NAME_ACCOUNT_DISCRIMINATOR).ok()?;
    Some(existing)
}

/// True when the account has no bytes, or only zero bytes left by a full-size
/// `create_account` that never reached `store`.
pub fn is_resumable_name_account_data(data: &[u8]) -> bool {
    data.is_empty() || data.iter().all(|&byte| byte == 0)
}

/// Gate for writing a registration into a program-owned name PDA.
///
/// Returns `Ok(None)` for a resumable empty/zeroed PDA, `Ok(Some(prior))` when
/// reclaiming an expired-past-grace name, or `Err(AnsError::NameTaken)` if the
/// name is permanent, active, or still inside its renewal grace period.
pub fn ensure_program_owned_name_available(
    data: &[u8],
    now_secs: u64,
    grace_period_secs: u64,
) -> Result<Option<NameAccount>, AnsError> {
    if let Some(existing) = decode_initialized_name(data) {
        if is_name_reclaimable(&existing, now_secs, grace_period_secs) {
            return Ok(Some(existing));
        }
        return Err(AnsError::NameTaken);
    }
    if is_resumable_name_account_data(data) {
        return Ok(None);
    }
    // Non-blank, non-initialized junk: refuse to clobber rather than treat as
    // an open registration slot.
    Err(AnsError::UnsupportedAccountVersion)
}

#[cfg(test)]
mod tests {
    use ans_protocol::state::{
        encode_state, AccountHeader, DEFAULT_GRACE_PERIOD_SECS, NAME_ACCOUNT_DISCRIMINATOR,
        SECONDS_PER_YEAR,
    };

    use super::*;
    use crate::transition::{register, register_annual};

    const T0: u64 = 1_800_000_000;

    #[test]
    fn permanent_name_account_is_always_taken() {
        let name = register("alice".to_owned(), [2; 32]).unwrap();
        let bytes = encode_state(&name);
        assert!(is_permanent(&name));
        assert!(is_name_active(&name, u64::MAX - 1));
        assert!(!is_name_reclaimable(&name, u64::MAX - 1, DEFAULT_GRACE_PERIOD_SECS));
        assert_eq!(
            ensure_program_owned_name_available(&bytes, T0, DEFAULT_GRACE_PERIOD_SECS),
            Err(AnsError::NameTaken)
        );
    }

    #[test]
    fn annual_name_stays_taken_through_grace_then_becomes_reclaimable() {
        let name = register_annual("alice".to_owned(), [2; 32], T0, 1, None).unwrap();
        let bytes = encode_state(&name);
        let expires_at = T0 + SECONDS_PER_YEAR;

        // Active
        assert!(is_name_active(&name, expires_at - 1));
        assert_eq!(
            ensure_program_owned_name_available(&bytes, expires_at - 1, DEFAULT_GRACE_PERIOD_SECS),
            Err(AnsError::NameTaken)
        );

        // In grace period: not active, still taken
        assert!(!is_name_active(&name, expires_at));
        assert_eq!(
            ensure_program_owned_name_available(
                &bytes,
                expires_at + DEFAULT_GRACE_PERIOD_SECS - 1,
                DEFAULT_GRACE_PERIOD_SECS
            ),
            Err(AnsError::NameTaken)
        );

        // Past grace period: reclaimable and returns prior state
        let past_grace = expires_at + DEFAULT_GRACE_PERIOD_SECS;
        assert!(is_name_reclaimable(&name, past_grace, DEFAULT_GRACE_PERIOD_SECS));
        assert_eq!(
            ensure_program_owned_name_available(&bytes, past_grace, DEFAULT_GRACE_PERIOD_SECS),
            Ok(Some(name))
        );
    }

    #[test]
    fn empty_and_zeroed_accounts_are_resumable() {
        assert_eq!(
            ensure_program_owned_name_available(&[], T0, DEFAULT_GRACE_PERIOD_SECS),
            Ok(None)
        );
        assert_eq!(
            ensure_program_owned_name_available(&[0; 64], T0, DEFAULT_GRACE_PERIOD_SECS),
            Ok(None)
        );
        assert!(is_resumable_name_account_data(&[]));
        assert!(is_resumable_name_account_data(&[0; 64]));
    }

    #[test]
    fn non_blank_junk_is_not_treated_as_available() {
        let junk = vec![1u8; 32];
        assert!(decode_initialized_name(&junk).is_none());
        assert_eq!(
            ensure_program_owned_name_available(&junk, T0, DEFAULT_GRACE_PERIOD_SECS),
            Err(AnsError::UnsupportedAccountVersion)
        );
    }

    #[test]
    fn uninitialized_header_does_not_count_as_taken() {
        let mut name = register("bob".to_owned(), [9; 32]).unwrap();
        name.header = AccountHeader {
            discriminator: NAME_ACCOUNT_DISCRIMINATOR,
            initialized: false,
            state_version: 1,
        };
        let bytes = encode_state(&name);
        assert!(decode_initialized_name(&bytes).is_none());
        assert_eq!(
            ensure_program_owned_name_available(&bytes, T0, DEFAULT_GRACE_PERIOD_SECS),
            Err(AnsError::UnsupportedAccountVersion)
        );
    }
}
