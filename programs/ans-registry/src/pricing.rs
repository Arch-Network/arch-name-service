//! Pure validation and fee resolution for flat-rate registration pricing
//! (USDT and/or aBTC). Kept free of CPIs so every edge case is host-testable.

use ans_protocol::state::{
    AccountHeader, ArchAddress, PricingConfig, PRICING_CONFIG_DISCRIMINATOR,
};
use arch_program::program_error::ProgramError;

const ZERO_ADDRESS: ArchAddress = [0; 32];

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
    if usdt_fee > 0 && (usdt_mint == ZERO_ADDRESS || usdt_treasury_ata == ZERO_ADDRESS) {
        return Err(ProgramError::InvalidInstructionData);
    }
    if abtc_fee > 0 && (abtc_mint == ZERO_ADDRESS || abtc_treasury_ata == ZERO_ADDRESS) {
        return Err(ProgramError::InvalidInstructionData);
    }
    if usdt_fee > 0 && abtc_fee > 0 && usdt_mint == abtc_mint {
        return Err(ProgramError::InvalidInstructionData);
    }
    if fees_enabled && usdt_fee == 0 && abtc_fee == 0 {
        return Err(ProgramError::InvalidInstructionData);
    }
    Ok(PricingConfig {
        header: AccountHeader::initialized(PRICING_CONFIG_DISCRIMINATOR),
        network_id,
        usdt_mint,
        usdt_treasury_ata,
        usdt_fee,
        abtc_mint,
        abtc_treasury_ata,
        abtc_fee,
        fees_enabled,
    })
}

/// Resolves the required flat fee for a registration payment rail, verifying
/// that both the payment mint and destination treasury ATA match `pricing`.
pub fn resolve_registration_fee(
    pricing: &PricingConfig,
    payment_mint: ArchAddress,
    treasury_ata: ArchAddress,
) -> Result<u64, ProgramError> {
    if !pricing.fees_enabled {
        return Ok(0);
    }
    if pricing.usdt_fee > 0 && payment_mint == pricing.usdt_mint {
        if treasury_ata != pricing.usdt_treasury_ata {
            return Err(ProgramError::InvalidAccountData);
        }
        return Ok(pricing.usdt_fee);
    }
    if pricing.abtc_fee > 0 && payment_mint == pricing.abtc_mint {
        if treasury_ata != pricing.abtc_treasury_ata {
            return Err(ProgramError::InvalidAccountData);
        }
        return Ok(pricing.abtc_fee);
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

    #[test]
    fn resolves_usdt_and_abtc_fees_when_enabled() {
        let pricing = build_pricing_config(
            1,
            USDT_MINT,
            USDT_TREASURY,
            5_000_000,
            ABTC_MINT,
            ABTC_TREASURY,
            5_000,
            true,
        )
        .unwrap();

        assert_eq!(
            resolve_registration_fee(&pricing, USDT_MINT, USDT_TREASURY),
            Ok(5_000_000)
        );
        assert_eq!(
            resolve_registration_fee(&pricing, ABTC_MINT, ABTC_TREASURY),
            Ok(5_000)
        );
    }

    #[test]
    fn rejects_wrong_treasury_or_unknown_mint() {
        let pricing = build_pricing_config(
            1,
            USDT_MINT,
            USDT_TREASURY,
            5_000_000,
            ABTC_MINT,
            ABTC_TREASURY,
            5_000,
            true,
        )
        .unwrap();

        assert_eq!(
            resolve_registration_fee(&pricing, USDT_MINT, ABTC_TREASURY),
            Err(ProgramError::InvalidAccountData)
        );
        assert_eq!(
            resolve_registration_fee(&pricing, [0x99; 32], USDT_TREASURY),
            Err(ProgramError::InvalidAccountData)
        );
    }

    #[test]
    fn rejects_disabled_rail_and_invalid_configs() {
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
            resolve_registration_fee(&usdt_only, ABTC_MINT, ABTC_TREASURY),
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
    }

    #[test]
    fn allows_disabling_fees_with_zero_values() {
        let disabled = build_pricing_config(
            2,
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
            resolve_registration_fee(&disabled, USDT_MINT, USDT_TREASURY),
            Ok(0)
        );
    }
}
