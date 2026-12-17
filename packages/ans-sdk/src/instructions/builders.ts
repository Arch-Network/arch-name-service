import { encodeInstruction } from "../codec/instruction.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  TESTNET_ABTC_MINT,
  TOKEN_PROGRAM_ID,
} from "../constants.js";
import {
  deriveListingAddress,
  deriveNameAddress,
  deriveOfferAddress,
  derivePricingAddress,
  deriveRecordAddressFor,
  deriveReverseAddress,
} from "../derive.js";
import { canonicalizeLabel, nameHash } from "../name.js";
import type {
  ArchAddress,
  BuiltInstruction,
  QuoteCurrency,
  RecordType,
  RecordValue,
  RegistrationPaymentAccounts,
} from "../types.js";

function meta(pubkey: ArchAddress, isSigner: boolean, isWritable: boolean) {
  return { pubkey, isSigner, isWritable };
}

export function buildRegisterInstruction(params: {
  programId: ArchAddress;
  owner: ArchAddress;
  registryConfig: ArchAddress;
  namespace: string;
  label: string;
  durationSlots?: bigint;
  pricingConfig?: ArchAddress;
  networkId?: number;
  payment?: RegistrationPaymentAccounts;
}): BuiltInstruction {
  // The encoded label must match the label the PDA was derived from, so both
  // come from one canonicalization pass.
  const label = canonicalizeLabel(params.label);
  const hash = nameHash(`${label}.arch`);
  const nameAccount = deriveNameAddress(params.programId, params.namespace, hash);
  const pricingConfig =
    params.pricingConfig ??
    (params.networkId !== undefined
      ? derivePricingAddress(params.programId, params.networkId, params.namespace)
      : undefined);
  const accounts = [
    meta(params.owner, true, true),
    meta(params.registryConfig, false, false),
    meta(nameAccount, false, true),
    meta(SYSTEM_PROGRAM_ID, false, false),
  ];
  if (pricingConfig) {
    accounts.push(meta(pricingConfig, false, false));
  } else if (params.payment) {
    throw new Error("Paid registrations require pricingConfig or networkId");
  }
  if (params.payment) {
    accounts.push(
      meta(params.payment.payerAta, false, true),
      meta(params.payment.treasuryAta, false, true),
      meta(params.payment.mint, false, false),
      meta(params.payment.tokenProgramId ?? TOKEN_PROGRAM_ID, false, false),
    );
  }
  return {
    programId: params.programId,
    accounts,
    data: encodeInstruction({
      kind: "Register",
      label,
      durationSlots: params.durationSlots ?? 0n,
    }),
  };
}

export function buildRenewInstruction(params: {
  programId: ArchAddress;
  payer: ArchAddress;
  registryConfig: ArchAddress;
  namespace: string;
  name: string;
  years?: number;
  durationSlots?: bigint;
  pricingConfig?: ArchAddress;
  networkId?: number;
  payment?: RegistrationPaymentAccounts;
}): BuiltInstruction {
  const hash = nameHash(params.name);
  const nameAccount = deriveNameAddress(params.programId, params.namespace, hash);
  const pricingConfig =
    params.pricingConfig ??
    (params.networkId !== undefined
      ? derivePricingAddress(params.programId, params.networkId, params.namespace)
      : undefined);
  if (!pricingConfig) {
    throw new Error("Renewals require pricingConfig or networkId");
  }
  const accounts = [
    meta(params.payer, true, true),
    meta(params.registryConfig, false, false),
    meta(nameAccount, false, true),
    meta(pricingConfig, false, false),
  ];
  if (params.payment) {
    accounts.push(
      meta(params.payment.payerAta, false, true),
      meta(params.payment.treasuryAta, false, true),
      meta(params.payment.mint, false, false),
      meta(params.payment.tokenProgramId ?? TOKEN_PROGRAM_ID, false, false),
    );
  }
  return {
    programId: params.programId,
    accounts,
    data: encodeInstruction({
      kind: "Renew",
      nameHash: hash,
      durationSlots:
        params.durationSlots ?? BigInt(params.years ?? 1),
    }),
  };
}

export function buildSetPricingInstruction(params: {
  programId: ArchAddress;
  authority: ArchAddress;
  registryConfig: ArchAddress;
  networkId: number;
  namespace: string;
  pricingConfig?: ArchAddress;
  usdtMint: ArchAddress;
  usdtTreasuryAta: ArchAddress;
  usdtFee: bigint;
  abtcMint: ArchAddress;
  abtcTreasuryAta: ArchAddress;
  abtcFee: bigint;
  feesEnabled: boolean;
}): BuiltInstruction {
  const pricingConfig =
    params.pricingConfig ??
    derivePricingAddress(params.programId, params.networkId, params.namespace);
  return {
    programId: params.programId,
    accounts: [
      meta(params.authority, true, true),
      meta(params.registryConfig, false, false),
      meta(pricingConfig, false, true),
      meta(SYSTEM_PROGRAM_ID, false, false),
    ],
    data: encodeInstruction({
      kind: "SetPricing",
      usdtMint: params.usdtMint,
      usdtTreasuryAta: params.usdtTreasuryAta,
      usdtFee: params.usdtFee,
      abtcMint: params.abtcMint,
      abtcTreasuryAta: params.abtcTreasuryAta,
      abtcFee: params.abtcFee,
      feesEnabled: params.feesEnabled,
    }),
  };
}

export function buildSetTieredPricingInstruction(params: {
  programId: ArchAddress;
  authority: ArchAddress;
  registryConfig: ArchAddress;
  networkId: number;
  namespace: string;
  pricingConfig?: ArchAddress;
  usdtMint: ArchAddress;
  usdtTreasuryAta: ArchAddress;
  usdtFee5Plus: bigint;
  usdtFee4: bigint;
  usdtFee3: bigint;
  usdtFee2: bigint;
  usdtFee1: bigint;
  abtcMint: ArchAddress;
  abtcTreasuryAta: ArchAddress;
  abtcFee5Plus: bigint;
  abtcFee4: bigint;
  abtcFee3: bigint;
  abtcFee2: bigint;
  abtcFee1: bigint;
  gracePeriodSecs: bigint;
  feesEnabled: boolean;
}): BuiltInstruction {
  const pricingConfig =
    params.pricingConfig ??
    derivePricingAddress(params.programId, params.networkId, params.namespace);
  return {
    programId: params.programId,
    accounts: [
      meta(params.authority, true, true),
      meta(params.registryConfig, false, false),
      meta(pricingConfig, false, true),
      meta(SYSTEM_PROGRAM_ID, false, false),
    ],
    data: encodeInstruction({
      kind: "SetTieredPricing",
      usdtMint: params.usdtMint,
      usdtTreasuryAta: params.usdtTreasuryAta,
      usdtFee5Plus: params.usdtFee5Plus,
      usdtFee4: params.usdtFee4,
      usdtFee3: params.usdtFee3,
      usdtFee2: params.usdtFee2,
      usdtFee1: params.usdtFee1,
      abtcMint: params.abtcMint,
      abtcTreasuryAta: params.abtcTreasuryAta,
      abtcFee5Plus: params.abtcFee5Plus,
      abtcFee4: params.abtcFee4,
      abtcFee3: params.abtcFee3,
      abtcFee2: params.abtcFee2,
      abtcFee1: params.abtcFee1,
      gracePeriodSecs: params.gracePeriodSecs,
      feesEnabled: params.feesEnabled,
    }),
  };
}

export function buildTransferInstruction(params: {
  programId: ArchAddress;
  owner: ArchAddress;
  registryConfig: ArchAddress;
  namespace: string;
  name: string;
  newOwner: ArchAddress;
}): BuiltInstruction {
  const hash = nameHash(params.name);
  const nameAccount = deriveNameAddress(params.programId, params.namespace, hash);
  const listingAccount = deriveListingAddress(params.programId, params.namespace, hash);
  return {
    programId: params.programId,
    accounts: [
      meta(params.owner, true, true),
      meta(params.registryConfig, false, false),
      meta(nameAccount, false, true),
      meta(listingAccount, false, false),
    ],
    data: encodeInstruction({
      kind: "Transfer",
      nameHash: hash,
      newOwner: params.newOwner,
    }),
  };
}

export function buildListNameInstruction(params: {
  programId: ArchAddress;
  seller: ArchAddress;
  registryConfig: ArchAddress;
  namespace: string;
  name: string;
  currency: QuoteCurrency;
  price: bigint;
  pricingConfig?: ArchAddress;
  networkId?: number;
}): BuiltInstruction {
  const hash = nameHash(params.name);
  const nameAccount = deriveNameAddress(params.programId, params.namespace, hash);
  const listingAccount = deriveListingAddress(params.programId, params.namespace, hash);
  const accounts = [
    meta(params.seller, true, true),
    meta(params.registryConfig, false, false),
    meta(nameAccount, false, false),
    meta(listingAccount, false, true),
    meta(SYSTEM_PROGRAM_ID, false, false),
  ];
  if (params.currency === "Usd") {
    const pricingConfig =
      params.pricingConfig ??
      (params.networkId !== undefined
        ? derivePricingAddress(params.programId, params.networkId, params.namespace)
        : undefined);
    if (!pricingConfig) {
      throw new Error("USD listings require pricingConfig or networkId");
    }
    accounts.push(meta(pricingConfig, false, false));
  }
  return {
    programId: params.programId,
    accounts,
    data: encodeInstruction({
      kind: "ListName",
      nameHash: hash,
      currency: params.currency,
      price: params.price,
    }),
  };
}

export function buildCancelListingInstruction(params: {
  programId: ArchAddress;
  seller: ArchAddress;
  registryConfig: ArchAddress;
  namespace: string;
  name: string;
}): BuiltInstruction {
  const hash = nameHash(params.name);
  const nameAccount = deriveNameAddress(params.programId, params.namespace, hash);
  const listingAccount = deriveListingAddress(params.programId, params.namespace, hash);
  return {
    programId: params.programId,
    accounts: [
      meta(params.seller, true, true),
      meta(params.registryConfig, false, false),
      meta(nameAccount, false, false),
      meta(listingAccount, false, true),
    ],
    data: encodeInstruction({
      kind: "CancelListing",
      nameHash: hash,
    }),
  };
}

export function buildCreateAssociatedTokenAccountIdempotentInstruction(params: {
  funder: ArchAddress;
  ata: ArchAddress;
  wallet: ArchAddress;
  mint: ArchAddress;
  tokenProgramId?: ArchAddress;
  associatedTokenProgramId?: ArchAddress;
}): BuiltInstruction {
  return {
    programId: params.associatedTokenProgramId ?? ASSOCIATED_TOKEN_PROGRAM_ID,
    accounts: [
      meta(params.funder, true, true),
      meta(params.ata, false, true),
      meta(params.wallet, false, false),
      meta(params.mint, false, false),
      meta(SYSTEM_PROGRAM_ID, false, false),
      meta(params.tokenProgramId ?? TOKEN_PROGRAM_ID, false, false),
    ],
    data: new Uint8Array([1]),
  };
}

export function buildBuyNameInstruction(params: {
  programId: ArchAddress;
  buyer: ArchAddress;
  seller: ArchAddress;
  registryConfig: ArchAddress;
  namespace: string;
  name: string;
  currency: QuoteCurrency;
  buyerAta?: ArchAddress;
  sellerAta?: ArchAddress;
  mint?: ArchAddress;
  pricingConfig?: ArchAddress;
  networkId?: number;
}): BuiltInstruction {
  const hash = nameHash(params.name);
  const nameAccount = deriveNameAddress(params.programId, params.namespace, hash);
  const listingAccount = deriveListingAddress(params.programId, params.namespace, hash);
  const accounts = [
    meta(params.buyer, true, true),
    meta(params.seller, false, true),
    meta(params.registryConfig, false, false),
    meta(nameAccount, false, true),
    meta(listingAccount, false, true),
  ];
  if (params.currency === "Btc") {
    if (!params.buyerAta || !params.sellerAta) {
      throw new Error("BTC purchases require buyer and seller aBTC ATAs");
    }
    accounts.push(
      meta(params.buyerAta, false, true),
      meta(params.sellerAta, false, true),
      meta(params.mint ?? TESTNET_ABTC_MINT, false, false),
      meta(TOKEN_PROGRAM_ID, false, false),
    );
  } else if (params.currency === "Usd") {
    if (!params.buyerAta || !params.sellerAta || !params.mint) {
      throw new Error("USD purchases require buyer ATA, seller ATA, and aUSD mint");
    }
    const pricingConfig =
      params.pricingConfig ??
      (params.networkId !== undefined
        ? derivePricingAddress(params.programId, params.networkId, params.namespace)
        : undefined);
    if (!pricingConfig) {
      throw new Error("USD purchases require pricingConfig or networkId");
    }
    accounts.push(
      meta(params.buyerAta, false, true),
      meta(params.sellerAta, false, true),
      meta(params.mint, false, false),
      meta(TOKEN_PROGRAM_ID, false, false),
      meta(pricingConfig, false, false),
    );
  }
  return {
    programId: params.programId,
    accounts,
    data: encodeInstruction({
      kind: "BuyName",
      nameHash: hash,
    }),
  };
}

export function buildMakeOfferInstruction(params: {
  programId: ArchAddress;
  buyer: ArchAddress;
  registryConfig: ArchAddress;
  namespace: string;
  name: string;
  currency: QuoteCurrency;
  price: bigint;
}): BuiltInstruction {
  const hash = nameHash(params.name);
  const nameAccount = deriveNameAddress(params.programId, params.namespace, hash);
  const offerAccount = deriveOfferAddress(
    params.programId,
    params.namespace,
    hash,
    params.buyer,
  );
  return {
    programId: params.programId,
    accounts: [
      meta(params.buyer, true, true),
      meta(params.registryConfig, false, false),
      meta(nameAccount, false, false),
      meta(offerAccount, false, true),
      meta(SYSTEM_PROGRAM_ID, false, false),
    ],
    data: encodeInstruction({
      kind: "MakeOffer",
      nameHash: hash,
      currency: params.currency,
      price: params.price,
    }),
  };
}

export function buildCancelOfferInstruction(params: {
  programId: ArchAddress;
  buyer: ArchAddress;
  registryConfig: ArchAddress;
  namespace: string;
  name: string;
}): BuiltInstruction {
  const hash = nameHash(params.name);
  const offerAccount = deriveOfferAddress(
    params.programId,
    params.namespace,
    hash,
    params.buyer,
  );
  return {
    programId: params.programId,
    accounts: [
      meta(params.buyer, true, true),
      meta(params.registryConfig, false, false),
      meta(offerAccount, false, true),
    ],
    data: encodeInstruction({
      kind: "CancelOffer",
      nameHash: hash,
    }),
  };
}

export function buildAcceptOfferInstruction(params: {
  programId: ArchAddress;
  seller: ArchAddress;
  buyer: ArchAddress;
  registryConfig: ArchAddress;
  namespace: string;
  name: string;
  currency: QuoteCurrency;
  buyerAta?: ArchAddress;
  sellerAta?: ArchAddress;
}): BuiltInstruction {
  const hash = nameHash(params.name);
  const nameAccount = deriveNameAddress(params.programId, params.namespace, hash);
  const offerAccount = deriveOfferAddress(
    params.programId,
    params.namespace,
    hash,
    params.buyer,
  );
  const listingAccount = deriveListingAddress(params.programId, params.namespace, hash);
  const buyerIsSigner = params.currency === "Btc";
  const accounts = [
    meta(params.seller, true, true),
    meta(params.buyer, buyerIsSigner, true),
    meta(params.registryConfig, false, false),
    meta(nameAccount, false, true),
    meta(offerAccount, false, true),
    meta(listingAccount, false, true),
  ];
  if (params.currency === "Btc") {
    if (!params.buyerAta || !params.sellerAta) {
      throw new Error("BTC offer accepts require buyer and seller aBTC ATAs");
    }
    accounts.push(
      meta(params.buyerAta, false, true),
      meta(params.sellerAta, false, true),
      meta(TESTNET_ABTC_MINT, false, false),
      meta(TOKEN_PROGRAM_ID, false, false),
    );
  }
  return {
    programId: params.programId,
    accounts,
    data: encodeInstruction({
      kind: "AcceptOffer",
      nameHash: hash,
      buyer: params.buyer,
    }),
  };
}

export function buildSetRecordInstruction(params: {
  programId: ArchAddress;
  owner: ArchAddress;
  registryConfig: ArchAddress;
  namespace: string;
  name: string;
  recordType: RecordType;
  value: RecordValue;
  expectedRevision: bigint;
}): BuiltInstruction {
  const hash = nameHash(params.name);
  const nameAccount = deriveNameAddress(params.programId, params.namespace, hash);
  const textKey = params.value.kind === "Text" ? params.value.key : undefined;
  const recordAccount = deriveRecordAddressFor(
    params.programId,
    params.namespace,
    hash,
    params.recordType,
    textKey,
  );
  return {
    programId: params.programId,
    accounts: [
      meta(params.owner, true, true),
      meta(params.registryConfig, false, false),
      meta(nameAccount, false, true),
      meta(recordAccount, false, true),
      meta(SYSTEM_PROGRAM_ID, false, false),
    ],
    data: encodeInstruction({
      kind: "SetRecord",
      nameHash: hash,
      recordType: params.recordType,
      value: params.value,
      expectedRevision: params.expectedRevision,
    }),
  };
}

export function buildDeleteRecordInstruction(params: {
  programId: ArchAddress;
  owner: ArchAddress;
  registryConfig: ArchAddress;
  namespace: string;
  name: string;
  recordType: RecordType;
  textKey?: string;
  expectedRevision: bigint;
}): BuiltInstruction {
  const hash = nameHash(params.name);
  const nameAccount = deriveNameAddress(params.programId, params.namespace, hash);
  const recordAccount = deriveRecordAddressFor(
    params.programId,
    params.namespace,
    hash,
    params.recordType,
    params.textKey,
  );
  return {
    programId: params.programId,
    accounts: [
      meta(params.owner, true, true),
      meta(params.registryConfig, false, false),
      meta(nameAccount, false, false),
      meta(recordAccount, false, true),
    ],
    data: encodeInstruction({
      kind: "DeleteRecord",
      nameHash: hash,
      recordType: params.recordType,
      textKey: params.textKey ?? "",
      expectedRevision: params.expectedRevision,
    }),
  };
}

export function buildSetPrimaryInstruction(params: {
  programId: ArchAddress;
  owner: ArchAddress;
  registryConfig: ArchAddress;
  namespace: string;
  name: string;
}): BuiltInstruction {
  const hash = nameHash(params.name);
  const nameAccount = deriveNameAddress(params.programId, params.namespace, hash);
  const reverseAccount = deriveReverseAddress(
    params.programId,
    params.namespace,
    params.owner,
  );
  return {
    programId: params.programId,
    accounts: [
      meta(params.owner, true, true),
      meta(params.registryConfig, false, false),
      meta(nameAccount, false, true),
      meta(reverseAccount, false, true),
      meta(SYSTEM_PROGRAM_ID, false, false),
    ],
    data: encodeInstruction({
      kind: "SetPrimary",
      nameHash: hash,
    }),
  };
}

export function buildClearPrimaryInstruction(params: {
  programId: ArchAddress;
  owner: ArchAddress;
  namespace: string;
}): BuiltInstruction {
  const reverseAccount = deriveReverseAddress(
    params.programId,
    params.namespace,
    params.owner,
  );
  return {
    programId: params.programId,
    accounts: [meta(params.owner, true, true), meta(reverseAccount, false, true)],
    data: encodeInstruction({ kind: "ClearPrimary" }),
  };
}
