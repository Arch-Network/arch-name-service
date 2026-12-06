//! Pure validation and fee resolution for length-tiered annual registration &
//! renewal pricing (aUSD/USDT and/or aBTC). Kept free of CPIs so every edge
//! case is host-testable.

use ans_protocol::state::{
    AccountHeader, ArchAddress, PricingConfig, DEFAULT_GRACE_PERIOD_SECS, MAX_REGISTRATION_YEARS,
    PRICING_CONFIG_DISCRIMINATOR, PRICING_STATE_VERSION_V2,
};
use arch_program::program_error::ProgramError;

const ZERO_ADDRESS: ArchAddress = [0; 32];

/// Normalizes `duration_slots` (which encodes whole years in Register/Renew).
/// `0` defaults to `1` year for backward compatibility with callers that pass `0`;
/// values above `MAX_REGISTRATION_YEARS` are rejected.
pub fn normalize_years(duration_slots: u64) -> Result<u64, ProgramError> {
    let years = if duration_slots == 0 {
        1
    } else {
        duration_slots
    };
    if years > MAX_REGISTRATION_YEARS {
        return Err(ProgramError::InvalidInstructionData);
    }
    Ok(years)
}

/// Builds a legacy v1 flat `PricingConfig` (all tiers equal, 90d default grace).
#[allow(clippy::too_many_arguments)]
pub fn build_pricing_config(
    network_id: u32,
    usdt_mint: ArchAddress,
    usdt_treasury_ata: ArchAddress,
    usdt_fee: u64,
    abtc_mint: ArchAddress,
    abtc_treasury_ata: ArchAddress,
    abtc_fee: u64,
    fees_enabled: bool,
) -> Result<PricingConfig, ProgramError> {
    let mut cfg = build_tiered_pricing_config(
        network_id,
        usdt_mint,
        usdt_treasury_ata,
        usdt_fee,
        usdt_fee,
        usdt_fee,
        usdt_fee,
        usdt_fee,
        abtc_mint,
        abtc_treasury_ata,
        abtc_fee,
        abtc_fee,
        abtc_fee,
        abtc_fee,
        abtc_fee,
        DEFAULT_GRACE_PERIOD_SECS,
        fees_enabled,
    )?;
    cfg.header = AccountHeader::initialized(PRICING_CONFIG_DISCRIMINATOR);
    Ok(cfg)
}

/// Builds a v2 length-tiered annual `PricingConfig`.
#[allow(clippy::too_many_arguments)]
pub fn build_tiered_pricing_config(
    network_id: u32,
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
) -> Result<PricingConfig, ProgramError> {
    let usdt_tiers = [usdt_fee_5plus, usdt_fee_4, usdt_fee_3, usdt_fee_2, usdt_fee_1];
    let abtc_tiers = [abtc_fee_5plus, abtc_fee_4, abtc_fee_3, abtc_fee_2, abtc_fee_1];

    let any_usdt = usdt_tiers.iter().any(|&f| f > 0);
    let all_usdt = usdt_tiers.iter().all(|&f| f > 0);
    let any_abtc = abtc_tiers.iter().any(|&f| f > 0);
    let all_abtc = abtc_tiers.iter().all(|&f| f > 0);

    // A rail must be either completely enabled (all 5 tiers > 0) or completely
    // disabled (all 5 tiers == 0), so no label length can sneak through for free.
    if (any_usdt && !all_usdt) || (any_abtc && !all_abtc) {
        return Err(ProgramError::InvalidInstructionData);
    }
    if any_usdt && (usdt_mint == ZERO_ADDRESS || usdt_treasury_ata == ZERO_ADDRESS) {
        return Err(ProgramError::InvalidInstructionData);
    }
    if any_abtc && (abtc_mint == ZERO_ADDRESS || abtc_treasury_ata == ZERO_ADDRESS) {
        return Err(ProgramError::InvalidInstructionData);
    }
    if any_usdt && any_abtc && usdt_mint == abtc_mint {
        return Err(ProgramError::InvalidInstructionData);
    }
    if fees_enabled && !any_usdt && !any_abtc {
        return Err(ProgramError::InvalidInstructionData);
    }

    Ok(PricingConfig {
        header: AccountHeader::initialized_version(
            PRICING_CONFIG_DISCRIMINATOR,
            PRICING_STATE_VERSION_V2,
        ),
        network_id,
        usdt_mint,
        usdt_treasury_ata,
        usdt_fee: usdt_fee_5plus,
        abtc_mint,
        abtc_treasury_ata,
        abtc_fee: abtc_fee_5plus,
        fees_enabled,
        usdt_fee_4,
        usdt_fee_3,
        usdt_fee_2,
        usdt_fee_1,
        abtc_fee_4,
        abtc_fee_3,
        abtc_fee_2,
        abtc_fee_1,
        grace_period_secs,
    })
}

/// Resolves the required total fee (`annual_tier_fee * years`) for a
/// registration or renewal payment rail, verifying label length, year count,
/// payment mint, and destination treasury ATA.
pub fn resolve_registration_fee(
    pricing: &PricingConfig,
    label_len: usize,
    years: u64,
    payment_mint: ArchAddress,
    treasury_ata: ArchAddress,
) -> Result<u64, ProgramError> {
    if years == 0 || years > MAX_REGISTRATION_YEARS || label_len == 0 {
        return Err(ProgramError::InvalidInstructionData);
    }
    if !pricing.fees_enabled {
        return Ok(0);
    }
    let annual_usdt = pricing.annual_usdt_fee(label_len);
    if annual_usdt > 0 && payment_mint == pricing.usdt_mint {
        if treasury_ata != pricing.usdt_treasury_ata {
            return Err(ProgramError::InvalidAccountData);
        }
        return annual_usdt
            .checked_mul(years)
            .ok_or(ProgramError::ArithmeticOverflow);
    }
    let annual_abtc = pricing.annual_abtc_fee(label_len);
    if annual_abtc > 0 && payment_mint == pricing.abtc_mint {
        if treasury_ata != pricing.abtc_treasury_ata {
            return Err(ProgramError::InvalidAccountData);
        }
        return annual_abtc
            .checked_mul(years)
            .ok_or(ProgramError::ArithmeticOverflow);
    }
    Err(ProgramError::InvalidAccountData)
}

#[cfg(test)]
mod tests {
    use super::*;

    const USDT_MINT: ArchAddress = [0x11; 32];
    const USDT_TREASURY: ArchAddress = [0x12; 32];
    const ABTC_MINT: ArchAddress = [0x21; 32];
    const ABTC_TREASURY: ArchAddress = [0x22; 32];

    fn tiered_pricing() -> PricingConfig {
        build_tiered_pricing_config(
            1,
            USDT_MINT,
            USDT_TREASURY,
            3_500_000,   // 5+ chars: $3.50/yr
            25_000_000,  // 4 chars:  $25/yr
            75_000_000,  // 3 chars:  $75/yr
            250_000_000, // 2 chars:  $250/yr
            500_000_000, // 1 char:   $500/yr
            ABTC_MINT,
            ABTC_TREASURY,
            5_000,
            35_000,
            107_000,
            357_000,
            714_000,
            DEFAULT_GRACE_PERIOD_SECS,
            true,
        )
        .unwrap()
    }

    #[test]
    fn resolves_all_five_length_tiers_and_multi_year_totals() {
        let pricing = tiered_pricing();

        assert_eq!(
            resolve_registration_fee(&pricing, 1, 1, USDT_MINT, USDT_TREASURY),
            Ok(500_000_000)
        );
        assert_eq!(
            resolve_registration_fee(&pricing, 2, 1, USDT_MINT, USDT_TREASURY),
            Ok(250_000_000)
        );
        assert_eq!(
            resolve_registration_fee(&pricing, 3, 2, USDT_MINT, USDT_TREASURY),
            Ok(150_000_000)
        );
        assert_eq!(
            resolve_registration_fee(&pricing, 4, 3, USDT_MINT, USDT_TREASURY),
            Ok(75_000_000)
        );
        assert_eq!(
            resolve_registration_fee(&pricing, 5, 1, USDT_MINT, USDT_TREASURY),
            Ok(3_500_000)
        );
        assert_eq!(
            resolve_registration_fee(&pricing, 12, 4, USDT_MINT, USDT_TREASURY),
            Ok(14_000_000)
        );
        assert_eq!(
            resolve_registration_fee(&pricing, 4, 2, ABTC_MINT, ABTC_TREASURY),
            Ok(70_000)
        );
    }

    #[test]
    fn normalizes_years_and_rejects_out_of_range() {
        assert_eq!(normalize_years(0), Ok(1));
        assert_eq!(normalize_years(1), Ok(1));
        assert_eq!(normalize_years(10), Ok(10));
        assert_eq!(normalize_years(11), Err(ProgramError::InvalidInstructionData));
    }

    #[test]
    fn rejects_partial_tier_rail_or_wrong_treasury() {
        // Mixing zero and non-zero within the same rail fails closed.
        assert_eq!(
            build_tiered_pricing_config(
                1,
                USDT_MINT,
                USDT_TREASURY,
                3_500_000,
                25_000_000,
                0,
                250_000_000,
                500_000_000,
                ABTC_MINT,
                ABTC_TREASURY,
                0,
                0,
                0,
                0,
                0,
                DEFAULT_GRACE_PERIOD_SECS,
                true,
            ),
            Err(ProgramError::InvalidInstructionData)
        );

        let pricing = tiered_pricing();
        assert_eq!(
            resolve_registration_fee(&pricing, 5, 1, USDT_MINT, ABTC_TREASURY),
            Err(ProgramError::InvalidAccountData)
        );
        assert_eq!(
            resolve_registration_fee(&pricing, 5, 1, [0x99; 32], USDT_TREASURY),
            Err(ProgramError::InvalidAccountData)
        );
        assert_eq!(
            resolve_registration_fee(&pricing, 5, 11, USDT_MINT, USDT_TREASURY),
            Err(ProgramError::InvalidInstructionData)
        );
    }

    #[test]
    fn rejects_disabled_rail_and_invalid_flat_configs() {
        let usdt_only = build_pricing_config(
            1,
            USDT_MINT,
            USDT_TREASURY,
            3_000_000,
            ABTC_MINT,
            ABTC_TREASURY,
            0,
            true,
        )
        .unwrap();
        assert_eq!(
            resolve_registration_fee(&usdt_only, 5, 1, ABTC_MINT, ABTC_TREASURY),
            Err(ProgramError::InvalidAccountData)
        );

        // Enabling fees with both rails set to 0 fails closed.
        assert_eq!(
            build_pricing_config(
                1,
                USDT_MINT,
                USDT_TREASURY,
                0,
                ABTC_MINT,
                ABTC_TREASURY,
                0,
                true,
            ),
            Err(ProgramError::InvalidInstructionData)
        );

        // Duplicate mints across rails fail closed.
        assert_eq!(
            build_pricing_config(
                1,
                USDT_MINT,
                USDT_TREASURY,
                5_000_000,
                USDT_MINT,
                ABTC_TREASURY,
                5_000,
                true,
            ),
            Err(ProgramError::InvalidInstructionData)
        );

        // Non-zero fee with zero mint or zero treasury fails closed.
        assert_eq!(
            build_pricing_config(
                1,
                ZERO_ADDRESS,
                USDT_TREASURY,
                5_000_000,
                ABTC_MINT,
                ABTC_TREASURY,
                0,
                true,
            ),
            Err(ProgramError::InvalidInstructionData)
        );
        assert_eq!(
            build_pricing_config(
                1,
                USDT_MINT,
                USDT_TREASURY,
                0,
                ABTC_MINT,
                ZERO_ADDRESS,
                5_000,
                true,
            ),
            Err(ProgramError::InvalidInstructionData)
        );
    }

    #[test]
    fn disabled_fees_resolve_to_zero() {
        let free = build_pricing_config(
            1,
            ZERO_ADDRESS,
            ZERO_ADDRESS,
            0,
            ZERO_ADDRESS,
            ZERO_ADDRESS,
            0,
            false,
        )
        .unwrap();
        assert_eq!(
            resolve_registration_fee(&free, 5, 1, [0x99; 32], [0x88; 32]),
            Ok(0)
        );
    }
}
