use borsh::{BorshDeserialize, BorshSerialize};

use crate::error::AnsError;

pub const STATE_VERSION: u16 = 1;
pub const PRICING_STATE_VERSION_V2: u16 = 2;
/// Seconds in one registration year (365 days).
pub const SECONDS_PER_YEAR: u64 = 31_536_000;
/// Default post-expiry renewal grace period (90 days).
pub const DEFAULT_GRACE_PERIOD_SECS: u64 = 90 * 86_400;
/// Maximum number of years that can be purchased in a single Register or Renew tx.
pub const MAX_REGISTRATION_YEARS: u64 = 10;
/// Sentinel `expires_at_slot` for grandfathered permanent names.
pub const PERMANENT_EXPIRY: u64 = u64::MAX;
pub const REGISTRY_CONFIG_DISCRIMINATOR: [u8; 8] = *b"ANSCFG01";
pub const NAME_ACCOUNT_DISCRIMINATOR: [u8; 8] = *b"ANSNAME1";
pub const RECORD_ACCOUNT_DISCRIMINATOR: [u8; 8] = *b"ANSRECR1";
pub const REVERSE_ACCOUNT_DISCRIMINATOR: [u8; 8] = *b"ANSREVR1";
pub const LISTING_ACCOUNT_DISCRIMINATOR: [u8; 8] = *b"ANSLIST1";
pub const OFFER_ACCOUNT_DISCRIMINATOR: [u8; 8] = *b"ANSOFFR1";
pub const PRICING_CONFIG_DISCRIMINATOR: [u8; 8] = *b"ANSPRIC1";

pub type ArchAddress = [u8; 32];

#[derive(Clone, Debug, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct AccountHeader {
    pub discriminator: [u8; 8],
    pub initialized: bool,
    pub state_version: u16,
}

impl AccountHeader {
    pub const fn initialized(discriminator: [u8; 8]) -> Self {
        Self::initialized_version(discriminator, STATE_VERSION)
    }

    pub const fn initialized_version(discriminator: [u8; 8], state_version: u16) -> Self {
        Self {
            discriminator,
            initialized: true,
            state_version,
        }
    }

    pub fn validate(&self, discriminator: [u8; 8]) -> Result<(), AnsError> {
        self.validate_version(discriminator, STATE_VERSION)
    }

    pub fn validate_version(
        &self,
        discriminator: [u8; 8],
        expected_version: u16,
    ) -> Result<(), AnsError> {
        if self.discriminator != discriminator {
            return Err(AnsError::InvalidDiscriminator);
        }
        if !self.initialized || self.state_version != expected_version {
            return Err(AnsError::UnsupportedAccountVersion);
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub enum BitcoinNetwork {
    Mainnet,
    Testnet,
    Signet,
    Regtest,
}

#[derive(Clone, Debug, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct TokenProgramConfig {
    pub token_program_id: ArchAddress,
    pub associated_token_program_id: ArchAddress,
}

#[derive(Clone, Debug, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct RegistryConfig {
    pub header: AccountHeader,
    pub program_version: u16,
    pub network_id: u32,
    pub namespace: String,
    /// Authority that initializes the dedicated `.arch` namespace.
    /// It has no per-name authority and cannot transfer or mutate registrations.
    pub namespace_authority: ArchAddress,
    pub grace_period_slots: u64,
    pub min_registration_slots: u64,
    pub max_registration_slots: u64,
    pub bitcoin_network: BitcoinNetwork,
    pub token_programs: Vec<TokenProgramConfig>,
    pub paused: bool,
    pub mainnet_enabled: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct NameAccount {
    pub header: AccountHeader,
    pub name_hash: [u8; 32],
    pub canonical_label: String,
    pub owner: ArchAddress,
    pub registered_at_slot: u64,
    pub expires_at_slot: u64,
    pub record_epoch: u64,
    pub primary_binding_nonce: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub enum RecordType {
    ArchOwner,
    BitcoinTaproot,
    TokenAta,
    /// Extensible UTF-8 profile / payment / content record (SNS-parity catalog).
    /// PDA seeds include a domain-separated hash of the record key so many
    /// Text rows can exist per name without growing this enum forever.
    Text,
}

#[derive(Clone, Debug, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub enum RecordValue {
    ArchOwner(ArchAddress),
    BitcoinTaproot {
        witness_program: [u8; 32],
    },
    TokenAta {
        token_id: ArchAddress,
        ata: ArchAddress,
    },
    Text {
        key: String,
        value: String,
    },
}

impl RecordValue {
    pub fn record_type(&self) -> RecordType {
        match self {
            Self::ArchOwner(_) => RecordType::ArchOwner,
            Self::BitcoinTaproot { .. } => RecordType::BitcoinTaproot,
            Self::TokenAta { .. } => RecordType::TokenAta,
            Self::Text { .. } => RecordType::Text,
        }
    }

    pub fn text_key(&self) -> Option<&str> {
        match self {
            Self::Text { key, .. } => Some(key.as_str()),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct RecordAccount {
    pub header: AccountHeader,
    pub name_hash: [u8; 32],
    pub record_type: RecordType,
    pub owner_snapshot: ArchAddress,
    pub record_epoch: u64,
    pub revision: u64,
    pub value: RecordValue,
    pub updated_at_slot: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct ReverseAccount {
    pub header: AccountHeader,
    pub owner: ArchAddress,
    pub primary_name_hash: [u8; 32],
    pub binding_nonce: u64,
    pub updated_at_slot: u64,
}

/// Fixed-price marketplace quote asset.
///
/// - [`QuoteCurrency::Arch`] — native ARCH lamports via system transfer (9 decimals)
/// - [`QuoteCurrency::Btc`] — Arch Bitcoin (aBTC) SPL-token units (8 decimals)
/// - [`QuoteCurrency::Usd`] — Arch USD (aUSD) SPL-token units (6 decimals; listings only)
#[derive(Clone, Copy, Debug, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub enum QuoteCurrency {
    Arch,
    Btc,
    Usd,
}

#[derive(Clone, Debug, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct ListingAccount {
    pub header: AccountHeader,
    pub name_hash: [u8; 32],
    pub seller: ArchAddress,
    pub currency: QuoteCurrency,
    pub price: u64,
    pub created_at_slot: u64,
    pub active: bool,
}

/// Buyer offer against a registered name. ARCH offers escrow lamports in the
/// offer PDA; BTC (aBTC) offers require the buyer to co-sign `AcceptOffer`.
#[derive(Clone, Debug, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct OfferAccount {
    pub header: AccountHeader,
    pub name_hash: [u8; 32],
    pub buyer: ArchAddress,
    pub currency: QuoteCurrency,
    pub price: u64,
    pub created_at_slot: u64,
    pub active: bool,
}

/// Legacy v1 flat-rate registration fee layout (160 bytes, `state_version == 1`).
#[derive(Clone, Debug, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct PricingConfigV1 {
    pub header: AccountHeader,
    pub network_id: u32,
    pub usdt_mint: ArchAddress,
    pub usdt_treasury_ata: ArchAddress,
    /// Flat registration fee in aUSD/USDT base units (6 decimals).
    pub usdt_fee: u64,
    pub abtc_mint: ArchAddress,
    pub abtc_treasury_ata: ArchAddress,
    /// Flat registration fee in aBTC base units (8 decimals / satoshis).
    pub abtc_fee: u64,
    pub fees_enabled: bool,
}

/// Length-tiered annual registration & renewal fee configuration for `.arch`.
///
/// Stored in the `ans:pricing:v1` PDA so `RegistryConfig` accounts remain
/// untouched across upgrades.
///
/// Wire compatibility:
/// - `state_version == 1` (160 bytes): `PricingConfigV1`; all label lengths use
///   `usdt_fee` / `abtc_fee` and `DEFAULT_GRACE_PERIOD_SECS`.
/// - `state_version == 2` (232 bytes): this struct; `usdt_fee` / `abtc_fee` are
///   the 5+ char annual fees, and `*_fee_4..1` are the 4/3/2/1 char annual fees.
///
/// Setting all tiers of a rail to `0` disables that rail; setting `fees_enabled`
/// to `false` makes registration and renewal free.
#[derive(Clone, Debug, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct PricingConfig {
    pub header: AccountHeader,
    pub network_id: u32,
    pub usdt_mint: ArchAddress,
    pub usdt_treasury_ata: ArchAddress,
    /// Annual fee for 5+ character labels in aUSD/USDT base units (6 decimals).
    pub usdt_fee: u64,
    pub abtc_mint: ArchAddress,
    pub abtc_treasury_ata: ArchAddress,
    /// Annual fee for 5+ character labels in aBTC base units (8 decimals / satoshis).
    pub abtc_fee: u64,
    pub fees_enabled: bool,
    /// Annual aUSD fee for 4-character labels.
    pub usdt_fee_4: u64,
    /// Annual aUSD fee for 3-character labels.
    pub usdt_fee_3: u64,
    /// Annual aUSD fee for 2-character labels.
    pub usdt_fee_2: u64,
    /// Annual aUSD fee for 1-character labels.
    pub usdt_fee_1: u64,
    /// Annual aBTC fee for 4-character labels.
    pub abtc_fee_4: u64,
    /// Annual aBTC fee for 3-character labels.
    pub abtc_fee_3: u64,
    /// Annual aBTC fee for 2-character labels.
    pub abtc_fee_2: u64,
    /// Annual aBTC fee for 1-character labels.
    pub abtc_fee_1: u64,
    /// Post-expiry renewal grace period in seconds (default 90 days).
    pub grace_period_secs: u64,
}

impl PricingConfig {
    pub fn annual_usdt_fee(&self, label_len: usize) -> u64 {
        match label_len {
            1 => self.usdt_fee_1,
            2 => self.usdt_fee_2,
            3 => self.usdt_fee_3,
            4 => self.usdt_fee_4,
            _ => self.usdt_fee,
        }
    }

    pub fn annual_abtc_fee(&self, label_len: usize) -> u64 {
        match label_len {
            1 => self.abtc_fee_1,
            2 => self.abtc_fee_2,
            3 => self.abtc_fee_3,
            4 => self.abtc_fee_4,
            _ => self.abtc_fee,
        }
    }

    pub fn to_v1(&self) -> PricingConfigV1 {
        PricingConfigV1 {
            header: AccountHeader::initialized(PRICING_CONFIG_DISCRIMINATOR),
            network_id: self.network_id,
            usdt_mint: self.usdt_mint,
            usdt_treasury_ata: self.usdt_treasury_ata,
            usdt_fee: self.usdt_fee,
            abtc_mint: self.abtc_mint,
            abtc_treasury_ata: self.abtc_treasury_ata,
            abtc_fee: self.abtc_fee,
            fees_enabled: self.fees_enabled,
        }
    }
}

/// Decodes either a v1 (160-byte flat) or v2 (232-byte tiered) `PricingConfig`.
pub fn decode_pricing_config(bytes: &[u8]) -> Result<PricingConfig, AnsError> {
    if bytes.len() < 11 {
        return Err(AnsError::InvalidDiscriminator);
    }
    let header: AccountHeader =
        decode_state(&bytes[..11]).map_err(|_| AnsError::InvalidDiscriminator)?;
    if header.discriminator != PRICING_CONFIG_DISCRIMINATOR {
        return Err(AnsError::InvalidDiscriminator);
    }
    if !header.initialized {
        return Err(AnsError::UnsupportedAccountVersion);
    }
    match header.state_version {
        STATE_VERSION => {
            let v1: PricingConfigV1 =
                decode_state(bytes).map_err(|_| AnsError::UnsupportedAccountVersion)?;
            Ok(PricingConfig {
                header: v1.header,
                network_id: v1.network_id,
                usdt_mint: v1.usdt_mint,
                usdt_treasury_ata: v1.usdt_treasury_ata,
                usdt_fee: v1.usdt_fee,
                abtc_mint: v1.abtc_mint,
                abtc_treasury_ata: v1.abtc_treasury_ata,
                abtc_fee: v1.abtc_fee,
                fees_enabled: v1.fees_enabled,
                usdt_fee_4: v1.usdt_fee,
                usdt_fee_3: v1.usdt_fee,
                usdt_fee_2: v1.usdt_fee,
                usdt_fee_1: v1.usdt_fee,
                abtc_fee_4: v1.abtc_fee,
                abtc_fee_3: v1.abtc_fee,
                abtc_fee_2: v1.abtc_fee,
                abtc_fee_1: v1.abtc_fee,
                grace_period_secs: DEFAULT_GRACE_PERIOD_SECS,
            })
        }
        PRICING_STATE_VERSION_V2 => {
            decode_state(bytes).map_err(|_| AnsError::UnsupportedAccountVersion)
        }
        _ => Err(AnsError::UnsupportedAccountVersion),
    }
}

/// Encodes `PricingConfig` in its declared header version (v1 = 160B, v2 = 232B).
pub fn encode_pricing_config(pricing: &PricingConfig) -> Vec<u8> {
    if pricing.header.state_version == STATE_VERSION {
        encode_state(&pricing.to_v1())
    } else {
        encode_state(pricing)
    }
}

pub fn encode_state<T: BorshSerialize>(state: &T) -> Vec<u8> {
    borsh::to_vec(state).expect("Borsh serialization to Vec cannot fail")
}

pub fn decode_state<T: BorshDeserialize>(bytes: &[u8]) -> Result<T, std::io::Error> {
    borsh::from_slice(bytes)
}
