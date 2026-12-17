export type ArchAddress = Uint8Array;

export type BitcoinNetwork = "mainnet" | "testnet" | "signet" | "regtest";

export interface AccountHeader {
  discriminator: Uint8Array;
  initialized: boolean;
  stateVersion: number;
}

export interface TokenProgramConfig {
  tokenProgramId: ArchAddress;
  associatedTokenProgramId: ArchAddress;
}

export interface RegistryConfig {
  header: AccountHeader;
  programVersion: number;
  networkId: number;
  namespace: string;
  namespaceAuthority: ArchAddress;
  gracePeriodSlots: bigint;
  minRegistrationSlots: bigint;
  maxRegistrationSlots: bigint;
  bitcoinNetwork: BitcoinNetwork;
  tokenPrograms: TokenProgramConfig[];
  paused: boolean;
  mainnetEnabled: boolean;
}

export interface NameAccount {
  header: AccountHeader;
  nameHash: Uint8Array;
  canonicalLabel: string;
  owner: ArchAddress;
  registeredAtSlot: bigint;
  expiresAtSlot: bigint;
  recordEpoch: bigint;
  primaryBindingNonce: bigint;
}

export type RecordType = "ArchOwner" | "BitcoinTaproot" | "TokenAta" | "Text";

export type RecordValue =
  | { kind: "ArchOwner"; owner: ArchAddress }
  | { kind: "BitcoinTaproot"; witnessProgram: Uint8Array }
  | { kind: "TokenAta"; tokenId: ArchAddress; ata: ArchAddress }
  | { kind: "Text"; key: string; value: string };

export interface RecordAccount {
  header: AccountHeader;
  nameHash: Uint8Array;
  recordType: RecordType;
  ownerSnapshot: ArchAddress;
  recordEpoch: bigint;
  revision: bigint;
  value: RecordValue;
  updatedAtSlot: bigint;
}

export interface ReverseAccount {
  header: AccountHeader;
  owner: ArchAddress;
  primaryNameHash: Uint8Array;
  bindingNonce: bigint;
  updatedAtSlot: bigint;
}

export type QuoteCurrency = "Arch" | "Btc" | "Usd";

export interface ListingAccount {
  header: AccountHeader;
  nameHash: Uint8Array;
  seller: ArchAddress;
  currency: QuoteCurrency;
  price: bigint;
  createdAtSlot: bigint;
  active: boolean;
}

/** Buyer offer against a registered name. ARCH escrows lamports in the offer PDA. */
export interface OfferAccount {
  header: AccountHeader;
  nameHash: Uint8Array;
  buyer: ArchAddress;
  currency: QuoteCurrency;
  price: bigint;
  createdAtSlot: bigint;
  active: boolean;
}

export type RegistrationPaymentAsset = "Usdt" | "Abtc";

export type NameLifecycle = "permanent" | "active" | "grace" | "expired";

/**
 * Length-tiered annual registration & renewal fee configuration stored in the
 * `ans:pricing:v1` PDA (supports both v1 flat and v2 tiered on-chain layouts).
 */
export interface PricingConfig {
  header: AccountHeader;
  networkId: number;
  usdtMint: ArchAddress;
  usdtTreasuryAta: ArchAddress;
  /** Annual fee for 5+ character labels in aUSD/USDT base units (6 decimals). */
  usdtFee: bigint;
  abtcMint: ArchAddress;
  abtcTreasuryAta: ArchAddress;
  /** Annual fee for 5+ character labels in aBTC base units (8 decimals / satoshis). */
  abtcFee: bigint;
  feesEnabled: boolean;
  /** Annual aUSD fee for 4-character labels. */
  usdtFee4: bigint;
  /** Annual aUSD fee for 3-character labels. */
  usdtFee3: bigint;
  /** Annual aUSD fee for 2-character labels. */
  usdtFee2: bigint;
  /** Annual aUSD fee for 1-character labels. */
  usdtFee1: bigint;
  /** Annual aBTC fee for 4-character labels. */
  abtcFee4: bigint;
  /** Annual aBTC fee for 3-character labels. */
  abtcFee3: bigint;
  /** Annual aBTC fee for 2-character labels. */
  abtcFee2: bigint;
  /** Annual aBTC fee for 1-character labels. */
  abtcFee1: bigint;
  /** Post-expiry renewal grace period in seconds (default 90 days). */
  gracePeriodSecs: bigint;
}

export interface RegistrationPaymentAccounts {
  payerAta: ArchAddress;
  treasuryAta: ArchAddress;
  mint: ArchAddress;
  tokenProgramId?: ArchAddress;
}

export interface AccountAt<T> {
  address: ArchAddress;
  state: T;
}

export interface AccountMeta {
  pubkey: ArchAddress;
  isSigner: boolean;
  isWritable: boolean;
}

export interface BuiltInstruction {
  programId: ArchAddress;
  accounts: AccountMeta[];
  data: Uint8Array;
}

export interface AnsDeploymentFeatures {
  /** When true, the live program accepts RecordType::Text PDAs. */
  textRecords: boolean;
}

export interface AnsDeploymentManifest {
  network: "testnet" | "mainnet";
  rpcUrl: string;
  programId: string;
  registryConfig: string;
  networkId: number;
  namespace: string;
  programVersion: number;
  bitcoinNetwork: BitcoinNetwork;
  tokenPrograms: Array<{
    tokenProgramId: string;
    associatedTokenProgramId: string;
  }>;
  mainnetEnabled: boolean;
  smokePassed?: boolean;
  features?: AnsDeploymentFeatures;
}
