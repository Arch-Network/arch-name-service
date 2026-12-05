use borsh::{BorshDeserialize, BorshSerialize};

use crate::error::AnsError;

pub const STATE_VERSION: u16 = 1;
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
        Self {
            discriminator,
            initialized: true,
            state_version: STATE_VERSION,
        }
    }

    pub fn validate(&self, discriminator: [u8; 8]) -> Result<(), AnsError> {
        if self.discriminator != discriminator {
            return Err(AnsError::InvalidDiscriminator);
        }
        if !self.initialized || self.state_version != STATE_VERSION {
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

/// Fixed-price marketplace quote asset for testnet v1.
///
/// - [`QuoteCurrency::Arch`] — native ARCH lamports via system transfer
/// - [`QuoteCurrency::Btc`] — Arch Bitcoin (aBTC) SPL-token units (8 decimals)
#[derive(Clone, Copy, Debug, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub enum QuoteCurrency {
    Arch,
    Btc,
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

/// Flat-rate registration fee configuration for the `.arch` namespace.
///
/// Stored in its own PDA (`ans:pricing:v1`) so existing `RegistryConfig`
/// accounts remain untouched across program upgrades. Setting a rail's fee to
/// `0` disables that rail; setting `fees_enabled` to `false` makes registration
/// free.
#[derive(Clone, Debug, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct PricingConfig {
    pub header: AccountHeader,
    pub network_id: u32,
    pub usdt_mint: ArchAddress,
    pub usdt_treasury_ata: ArchAddress,
    /// Flat registration fee in USDT base units (6 decimals; e.g. `5_000_000` = $5.00).
    pub usdt_fee: u64,
    pub abtc_mint: ArchAddress,
    pub abtc_treasury_ata: ArchAddress,
    /// Flat registration fee in aBTC base units (8 decimals / satoshis).
    pub abtc_fee: u64,
    pub fees_enabled: bool,
}

pub fn encode_state<T: BorshSerialize>(state: &T) -> Vec<u8> {
    borsh::to_vec(state).expect("Borsh serialization to Vec cannot fail")
}

pub fn decode_state<T: BorshDeserialize>(bytes: &[u8]) -> Result<T, std::io::Error> {
    borsh::from_slice(bytes)
}
