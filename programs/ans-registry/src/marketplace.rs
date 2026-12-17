use ans_protocol::state::{
    AccountHeader, ArchAddress, ListingAccount, OfferAccount, PricingConfig, QuoteCurrency,
    LISTING_ACCOUNT_DISCRIMINATOR, OFFER_ACCOUNT_DISCRIMINATOR,
};
use arch_program::program_error::ProgramError;

const ZERO_ADDRESS: ArchAddress = [0; 32];
/// Packed byte length of an Arch APL token account (`apl_token::state::Account::LEN`).
pub const APL_TOKEN_ACCOUNT_LEN: usize = 164;
const APL_TOKEN_STATE_OFFSET: usize = 108;
const APL_TOKEN_STATE_INITIALIZED: u8 = 1;

pub fn create_listing(
    name_hash: [u8; 32],
    seller: ArchAddress,
    currency: QuoteCurrency,
    price: u64,
) -> ListingAccount {
    ListingAccount {
        header: AccountHeader::initialized(LISTING_ACCOUNT_DISCRIMINATOR),
        name_hash,
        seller,
        currency,
        price,
        created_at_slot: 0,
        active: true,
    }
}

pub fn deactivate_listing(listing: &mut ListingAccount) {
    listing.active = false;
}

pub fn create_offer(
    name_hash: [u8; 32],
    buyer: ArchAddress,
    currency: QuoteCurrency,
    price: u64,
) -> OfferAccount {
    OfferAccount {
        header: AccountHeader::initialized(OFFER_ACCOUNT_DISCRIMINATOR),
        name_hash,
        buyer,
        currency,
        price,
        created_at_slot: 0,
        active: true,
    }
}

pub fn deactivate_offer(offer: &mut OfferAccount) {
    offer.active = false;
}

/// Resolves the authorized aUSD mint for `QuoteCurrency::Usd` listings from the
/// registry's `PricingConfig` PDA. Fails closed if pricing is uninitialized or
/// has an all-zero `usdt_mint`.
pub fn resolve_usd_listing_mint(
    pricing: Option<&PricingConfig>,
) -> Result<ArchAddress, ProgramError> {
    let pricing = pricing.ok_or(ProgramError::InvalidAccountData)?;
    if pricing.usdt_mint == ZERO_ADDRESS {
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(pricing.usdt_mint)
}

/// Verifies an initialized APL token account belongs to `expected_owner` for
/// `expected_mint` before invoking a token transfer.
pub fn validate_spl_token_account(
    data: &[u8],
    expected_mint: &ArchAddress,
    expected_owner: &ArchAddress,
) -> Result<(), ProgramError> {
    if data.len() < APL_TOKEN_ACCOUNT_LEN {
        return Err(ProgramError::InvalidAccountData);
    }
    if &data[0..32] != expected_mint.as_slice() {
        return Err(ProgramError::InvalidAccountData);
    }
    if &data[32..64] != expected_owner.as_slice() {
        return Err(ProgramError::InvalidAccountData);
    }
    if data[APL_TOKEN_STATE_OFFSET] != APL_TOKEN_STATE_INITIALIZED {
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ans_protocol::state::{
        DEFAULT_GRACE_PERIOD_SECS, PRICING_CONFIG_DISCRIMINATOR, PRICING_STATE_VERSION_V2,
    };

    fn pricing_with_usdt_mint(usdt_mint: ArchAddress, fees_enabled: bool) -> PricingConfig {
        PricingConfig {
            header: AccountHeader::initialized_version(
                PRICING_CONFIG_DISCRIMINATOR,
                PRICING_STATE_VERSION_V2,
            ),
            network_id: 1,
            usdt_mint,
            usdt_treasury_ata: [0x12; 32],
            usdt_fee: 3_500_000,
            abtc_mint: [0x21; 32],
            abtc_treasury_ata: [0x22; 32],
            abtc_fee: 5_000,
            fees_enabled,
            usdt_fee_4: 25_000_000,
            usdt_fee_3: 75_000_000,
            usdt_fee_2: 250_000_000,
            usdt_fee_1: 500_000_000,
            abtc_fee_4: 35_000,
            abtc_fee_3: 107_000,
            abtc_fee_2: 357_000,
            abtc_fee_1: 714_000,
            grace_period_secs: DEFAULT_GRACE_PERIOD_SECS,
        }
    }

    fn mock_token_account(mint: ArchAddress, owner: ArchAddress, state: u8) -> Vec<u8> {
        let mut data = vec![0u8; APL_TOKEN_ACCOUNT_LEN];
        data[0..32].copy_from_slice(&mint);
        data[32..64].copy_from_slice(&owner);
        data[APL_TOKEN_STATE_OFFSET] = state;
        data
    }

    #[test]
    fn resolve_usd_listing_mint_requires_nonzero_pricing_usdt_mint() {
        let mint = [0x11; 32];
        let enabled = pricing_with_usdt_mint(mint, true);
        let fees_off = pricing_with_usdt_mint(mint, false);
        let zero = pricing_with_usdt_mint(ZERO_ADDRESS, false);

        assert_eq!(resolve_usd_listing_mint(Some(&enabled)), Ok(mint));
        assert_eq!(resolve_usd_listing_mint(Some(&fees_off)), Ok(mint));
        assert_eq!(
            resolve_usd_listing_mint(Some(&zero)),
            Err(ProgramError::InvalidAccountData)
        );
        assert_eq!(
            resolve_usd_listing_mint(None),
            Err(ProgramError::InvalidAccountData)
        );
    }

    #[test]
    fn validate_spl_token_account_checks_len_mint_owner_and_state() {
        let mint = [0x11; 32];
        let owner = [0x22; 32];
        let valid = mock_token_account(mint, owner, APL_TOKEN_STATE_INITIALIZED);
        assert_eq!(validate_spl_token_account(&valid, &mint, &owner), Ok(()));

        // Truncated data
        assert_eq!(
            validate_spl_token_account(&valid[..APL_TOKEN_ACCOUNT_LEN - 1], &mint, &owner),
            Err(ProgramError::InvalidAccountData)
        );
        // Wrong mint
        assert_eq!(
            validate_spl_token_account(&valid, &[0x99; 32], &owner),
            Err(ProgramError::InvalidAccountData)
        );
        // Wrong owner
        assert_eq!(
            validate_spl_token_account(&valid, &mint, &[0x88; 32]),
            Err(ProgramError::InvalidAccountData)
        );
        // Uninitialized or frozen state
        let uninit = mock_token_account(mint, owner, 0);
        let frozen = mock_token_account(mint, owner, 2);
        assert_eq!(
            validate_spl_token_account(&uninit, &mint, &owner),
            Err(ProgramError::InvalidAccountData)
        );
        assert_eq!(
            validate_spl_token_account(&frozen, &mint, &owner),
            Err(ProgramError::InvalidAccountData)
        );
    }
}
