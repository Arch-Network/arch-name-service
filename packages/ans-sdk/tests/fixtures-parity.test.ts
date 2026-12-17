import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  assertManifestConsistency,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  buildBuyNameInstruction,
  buildCreateAssociatedTokenAccountIdempotentInstruction,
  buildListNameInstruction,
  canonicalizeName,
  decodeInstruction,
  decodeListingAccount,
  decodeNameAccount,
  decodePricingConfig,
  decodeRecordAccount,
  decodeRegistryConfig,
  decodeReverseAccount,
  deriveConfigAddress,
  deriveNameAddress,
  derivePricingAddress,
  deriveRecordAddress,
  deriveReverseAddress,
  deriveTokenAta,
  encodeInstruction,
  encodeListingAccount,
  encodeNameAccount,
  encodePricingConfig,
  encodeRecordAccount,
  encodeRegistryConfig,
  encodeReverseAccount,
  encodeTaprootAddress,
  hexToBytes,
  MAINNET_MANIFEST,
  loadMainnetManifest,
  loadTestnetManifest,
  nameHash,
  resolveOwner,
  resolvePrimary,
  resolveRecord,
  SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "../src/index.js";
import { namespaceHash as hashNamespace } from "../src/hash.js";

const fixtures = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../fixtures/protocol.json"),
    "utf8",
  ),
) as {
  program_id: string;
  owner: string;
  names: { canonical: string; name_hash: string; namespace_hash: string };
  derivations: {
    config: string;
    pricing: string;
    name: string;
    record_arch_owner: string;
    reverse: string;
    token_ata: string;
  };
  accounts: {
    registry_config: string;
    pricing_config: string;
    pricing_config_v2: string;
    name_account: string;
    record_account: string;
    reverse_account: string;
    listing_account_usd: string;
  };
  instructions: Record<string, string>;
  resolution: {
    owner_active_ok: boolean;
    owner_inactive_error: string;
    stale_record_error: string;
    primary_ok: string;
  };
  taproot: { witness_program: string; testnet_address: string };
};

describe("Rust fixture parity", () => {
  const programId = hexToBytes(fixtures.program_id);
  const owner = hexToBytes(fixtures.owner);

  it("matches name hashing and canonicalization", () => {
    expect(canonicalizeName("alice.arch")).toBe(fixtures.names.canonical);
    expect(Buffer.from(nameHash("alice.arch")).toString("hex")).toBe(
      fixtures.names.name_hash,
    );
    expect(Buffer.from(hashNamespace(".arch")).toString("hex")).toBe(
      fixtures.names.namespace_hash,
    );
  });

  it("matches PDA derivations", () => {
    const config = decodeRegistryConfig(hexToBytes(fixtures.accounts.registry_config));
    const hash = nameHash("alice.arch");
    expect(
      Buffer.from(
        deriveConfigAddress(programId, config.networkId, config.namespace),
      ).toString("hex"),
    ).toBe(fixtures.derivations.config);
    expect(
      Buffer.from(
        derivePricingAddress(programId, config.networkId, config.namespace),
      ).toString("hex"),
    ).toBe(fixtures.derivations.pricing);
    expect(
      Buffer.from(deriveNameAddress(programId, ".arch", hash)).toString("hex"),
    ).toBe(fixtures.derivations.name);
    expect(
      Buffer.from(
        deriveRecordAddress(programId, ".arch", hash, "ArchOwner"),
      ).toString("hex"),
    ).toBe(fixtures.derivations.record_arch_owner);
    expect(
      Buffer.from(deriveReverseAddress(programId, ".arch", owner)).toString("hex"),
    ).toBe(fixtures.derivations.reverse);
    expect(
      Buffer.from(
        deriveTokenAta(owner, hexToBytes("03".repeat(32)), hexToBytes("02".repeat(32)), hexToBytes("04".repeat(32))),
      ).toString("hex"),
    ).toBe(fixtures.derivations.token_ata);
  });

  it("round-trips account codecs against Rust bytes", () => {
    const registryBytes = hexToBytes(fixtures.accounts.registry_config);
    const pricingBytes = hexToBytes(fixtures.accounts.pricing_config);
    const pricingV2Bytes = hexToBytes(fixtures.accounts.pricing_config_v2);
    const nameBytes = hexToBytes(fixtures.accounts.name_account);
    const recordBytes = hexToBytes(fixtures.accounts.record_account);
    const reverseBytes = hexToBytes(fixtures.accounts.reverse_account);
    const listingUsdBytes = hexToBytes(fixtures.accounts.listing_account_usd);

    expect(Buffer.from(encodeRegistryConfig(decodeRegistryConfig(registryBytes))).toString("hex")).toBe(
      fixtures.accounts.registry_config,
    );
    expect(Buffer.from(encodePricingConfig(decodePricingConfig(pricingBytes))).toString("hex")).toBe(
      fixtures.accounts.pricing_config,
    );
    expect(Buffer.from(encodePricingConfig(decodePricingConfig(pricingV2Bytes))).toString("hex")).toBe(
      fixtures.accounts.pricing_config_v2,
    );
    expect(Buffer.from(encodeNameAccount(decodeNameAccount(nameBytes))).toString("hex")).toBe(
      fixtures.accounts.name_account,
    );
    expect(Buffer.from(encodeRecordAccount(decodeRecordAccount(recordBytes))).toString("hex")).toBe(
      fixtures.accounts.record_account,
    );
    expect(Buffer.from(encodeReverseAccount(decodeReverseAccount(reverseBytes))).toString("hex")).toBe(
      fixtures.accounts.reverse_account,
    );
    const decodedUsdListing = decodeListingAccount(listingUsdBytes);
    expect(decodedUsdListing.currency).toBe("Usd");
    expect(decodedUsdListing.price).toBe(25_000_000n);
    expect(Buffer.from(encodeListingAccount(decodedUsdListing)).toString("hex")).toBe(
      fixtures.accounts.listing_account_usd,
    );
  });

  it("matches instruction encodings", () => {
    const hash = nameHash("alice.arch");
    expect(
      Buffer.from(
        encodeInstruction({
          kind: "InitializeRegistry",
          networkId: 2,
          namespaceAuthority: hexToBytes("08".repeat(32)),
        }),
      ).toString("hex"),
    ).toBe(fixtures.instructions.initialize_registry);
    expect(
      Buffer.from(
        encodeInstruction({ kind: "Register", label: "alice", durationSlots: 0n }),
      ).toString("hex"),
    ).toBe(fixtures.instructions.register);
    expect(
      Buffer.from(
        encodeInstruction({ kind: "Renew", nameHash: hash, durationSlots: 2n }),
      ).toString("hex"),
    ).toBe(fixtures.instructions.renew);
    expect(
      Buffer.from(
        encodeInstruction({
          kind: "Transfer",
          nameHash: hash,
          newOwner: hexToBytes("05".repeat(32)),
        }),
      ).toString("hex"),
    ).toBe(fixtures.instructions.transfer);
    expect(
      Buffer.from(
        encodeInstruction({
          kind: "SetRecord",
          nameHash: hash,
          recordType: "ArchOwner",
          value: { kind: "ArchOwner", owner },
          expectedRevision: 0n,
        }),
      ).toString("hex"),
    ).toBe(fixtures.instructions.set_record_arch_owner);
    expect(
      Buffer.from(encodeInstruction({ kind: "SetPrimary", nameHash: hash })).toString("hex"),
    ).toBe(fixtures.instructions.set_primary);
    expect(Buffer.from(encodeInstruction({ kind: "ClearPrimary" })).toString("hex")).toBe(
      fixtures.instructions.clear_primary,
    );
    expect(
      Buffer.from(
        encodeInstruction({
          kind: "ListName",
          nameHash: hash,
          currency: "Usd",
          price: 25_000_000n,
        }),
      ).toString("hex"),
    ).toBe(fixtures.instructions.list_name_usd);
    expect(
      Buffer.from(
        encodeInstruction({
          kind: "SetPricing",
          usdtMint: hexToBytes("11".repeat(32)),
          usdtTreasuryAta: hexToBytes("12".repeat(32)),
          usdtFee: 5_000_000n,
          abtcMint: hexToBytes("21".repeat(32)),
          abtcTreasuryAta: hexToBytes("22".repeat(32)),
          abtcFee: 5_000n,
          feesEnabled: true,
        }),
      ).toString("hex"),
    ).toBe(fixtures.instructions.set_pricing);
    expect(
      Buffer.from(
        encodeInstruction({
          kind: "SetTieredPricing",
          usdtMint: hexToBytes("11".repeat(32)),
          usdtTreasuryAta: hexToBytes("12".repeat(32)),
          usdtFee5Plus: 3_500_000n,
          usdtFee4: 25_000_000n,
          usdtFee3: 75_000_000n,
          usdtFee2: 250_000_000n,
          usdtFee1: 500_000_000n,
          abtcMint: hexToBytes("21".repeat(32)),
          abtcTreasuryAta: hexToBytes("22".repeat(32)),
          abtcFee5Plus: 5_000n,
          abtcFee4: 35_000n,
          abtcFee3: 107_000n,
          abtcFee2: 357_000n,
          abtcFee1: 714_000n,
          gracePeriodSecs: 7_776_000n,
          feesEnabled: true,
        }),
      ).toString("hex"),
    ).toBe(fixtures.instructions.set_tiered_pricing);

    for (const [key, hex] of Object.entries(fixtures.instructions)) {
      expect(decodeInstruction(hexToBytes(hex)).kind.length).toBeGreaterThan(0);
      void key;
    }
  });

  it("matches resolution predicates", () => {
    const config = {
      address: hexToBytes(fixtures.derivations.config),
      state: decodeRegistryConfig(hexToBytes(fixtures.accounts.registry_config)),
    };
    const name = {
      address: hexToBytes(fixtures.derivations.name),
      state: decodeNameAccount(hexToBytes(fixtures.accounts.name_account)),
    };
    const record = {
      address: hexToBytes(fixtures.derivations.record_arch_owner),
      state: decodeRecordAccount(hexToBytes(fixtures.accounts.record_account)),
    };
    const reverse = {
      address: hexToBytes(fixtures.derivations.reverse),
      state: decodeReverseAccount(hexToBytes(fixtures.accounts.reverse_account)),
    };

    expect(resolveOwner(programId, config, "alice.arch", name, 199n)).toEqual(owner);
    expect(() => resolveOwner(programId, config, "alice.arch", name, 200n)).toThrowError(
      /InactiveName/,
    );
    expect(() =>
      resolveRecord(programId, config, "alice.arch", name, record, "ArchOwner", 150n),
    ).toThrowError(/StaleRecord/);
    expect(resolvePrimary(programId, config, reverse, name, 150n)).toBe(
      fixtures.resolution.primary_ok,
    );
  });

  it("matches taproot encoding", () => {
    expect(
      encodeTaprootAddress(hexToBytes(fixtures.taproot.witness_program), "testnet"),
    ).toBe(fixtures.taproot.testnet_address);
  });

  it("validates the frozen testnet manifest PDA", () => {
    const manifest = loadTestnetManifest();
    expect(() => assertManifestConsistency(manifest)).not.toThrow();
  });

  it("validates the frozen mainnet manifest PDA", () => {
    const manifest = loadMainnetManifest();
    expect(() => assertManifestConsistency(manifest)).not.toThrow();
  });

  it("refuses unset all-zero mainnet placeholder IDs", () => {
    expect(() =>
      assertManifestConsistency({
        ...MAINNET_MANIFEST,
        programId: "0".repeat(64),
        registryConfig: "0".repeat(64),
      }),
    ).toThrow(/unset/);
  });

  it("builds USD listing, purchase, and idempotent ATA instructions with pricingConfig", () => {
    const configAddr = hexToBytes(fixtures.derivations.config);
    const pricingAddr = hexToBytes(fixtures.derivations.pricing);
    const buyer = hexToBytes("aa".repeat(32));
    const seller = owner;
    const mint = hexToBytes("11".repeat(32));
    const buyerAta = deriveTokenAta(buyer, mint, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID);
    const sellerAta = deriveTokenAta(seller, mint, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID);

    const archList = buildListNameInstruction({
      programId,
      seller,
      registryConfig: configAddr,
      namespace: ".arch",
      name: "alice.arch",
      currency: "Arch",
      price: 1_000_000_000n,
    });
    expect(archList.accounts).toHaveLength(5);

    const usdList = buildListNameInstruction({
      programId,
      seller,
      registryConfig: configAddr,
      pricingConfig: pricingAddr,
      namespace: ".arch",
      name: "alice.arch",
      currency: "Usd",
      price: 25_000_000n,
    });
    expect(usdList.accounts).toHaveLength(6);
    expect(usdList.accounts[5]!.pubkey).toEqual(pricingAddr);

    expect(() =>
      buildListNameInstruction({
        programId,
        seller,
        registryConfig: configAddr,
        namespace: ".arch",
        name: "alice.arch",
        currency: "Usd",
        price: 25_000_000n,
      }),
    ).toThrow(/pricingConfig/);

    const usdBuy = buildBuyNameInstruction({
      programId,
      buyer,
      seller,
      registryConfig: configAddr,
      pricingConfig: pricingAddr,
      namespace: ".arch",
      name: "alice.arch",
      currency: "Usd",
      buyerAta,
      sellerAta,
      mint,
    });
    expect(usdBuy.accounts).toHaveLength(10);
    expect(usdBuy.accounts[5]!.pubkey).toEqual(buyerAta);
    expect(usdBuy.accounts[6]!.pubkey).toEqual(sellerAta);
    expect(usdBuy.accounts[7]!.pubkey).toEqual(mint);
    expect(usdBuy.accounts[8]!.pubkey).toEqual(TOKEN_PROGRAM_ID);
    expect(usdBuy.accounts[9]!.pubkey).toEqual(pricingAddr);

    const createAta = buildCreateAssociatedTokenAccountIdempotentInstruction({
      funder: buyer,
      ata: sellerAta,
      wallet: seller,
      mint,
    });
    expect(createAta.programId).toEqual(ASSOCIATED_TOKEN_PROGRAM_ID);
    expect(createAta.accounts.map((a) => a.pubkey)).toEqual([
      buyer,
      sellerAta,
      seller,
      mint,
      SYSTEM_PROGRAM_ID,
      TOKEN_PROGRAM_ID,
    ]);
    expect(Array.from(createAta.data)).toEqual([1]);
  });
});
