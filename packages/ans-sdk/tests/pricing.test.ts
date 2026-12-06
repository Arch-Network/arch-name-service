import { describe, expect, it } from "vitest";

import {
  AnsClient,
  annualTierFee,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  calculateRegistrationFee,
  classifyNameAccountData,
  decodeInstruction,
  decodePricingConfig,
  DEFAULT_GRACE_PERIOD_SECS,
  derivePricingAddress,
  deriveTokenAta,
  encodeNameAccount,
  encodePricingConfig,
  getNameLifecycle,
  hexToBytes,
  initializedHeader,
  loadMainnetManifest,
  NAME_ACCOUNT_DISCRIMINATOR,
  nameHash,
  PERMANENT_EXPIRY,
  PRICING_CONFIG_DISCRIMINATOR,
  PRICING_STATE_VERSION_V2,
  SECONDS_PER_YEAR,
  TOKEN_PROGRAM_ID,
  type AnsTransport,
  type PricingConfig,
} from "../src/index.js";

const OWNER = new Uint8Array(32).fill(0x33);
const USDT_MINT = new Uint8Array(32).fill(0x11);
const USDT_TREASURY = new Uint8Array(32).fill(0x12);
const ABTC_MINT = new Uint8Array(32).fill(0x21);
const ABTC_TREASURY = new Uint8Array(32).fill(0x22);

function makePricing(overrides: Partial<PricingConfig> = {}): PricingConfig {
  return {
    header: initializedHeader(PRICING_CONFIG_DISCRIMINATOR, PRICING_STATE_VERSION_V2),
    networkId: 1,
    usdtMint: USDT_MINT,
    usdtTreasuryAta: USDT_TREASURY,
    usdtFee: 3_500_000n,
    abtcMint: ABTC_MINT,
    abtcTreasuryAta: ABTC_TREASURY,
    abtcFee: 5_000n,
    feesEnabled: true,
    usdtFee4: 25_000_000n,
    usdtFee3: 75_000_000n,
    usdtFee2: 250_000_000n,
    usdtFee1: 500_000_000n,
    abtcFee4: 35_000n,
    abtcFee3: 107_000n,
    abtcFee2: 357_000n,
    abtcFee1: 714_000n,
    gracePeriodSecs: DEFAULT_GRACE_PERIOD_SECS,
    ...overrides,
  };
}

function mockTransport(accounts: Map<string, { data: Uint8Array; owner: Uint8Array }>): AnsTransport {
  return {
    async readAccountInfo(pubkey) {
      const key =
        typeof pubkey === "string"
          ? pubkey
          : Buffer.from(pubkey).toString("hex");
      const found = accounts.get(key);
      if (!found) return null;
      return {
        data: found.data,
        owner: found.owner,
        lamports: 1_000_000,
        isExecutable: false,
      };
    },
    async getCurrentSlot() {
      return 100n;
    },
    async getBestBlockHash() {
      return new Uint8Array(32);
    },
    async sendTransaction() {
      return "txid";
    },
    async getProcessedTransaction() {
      return null;
    },
  };
}

describe("Registration pricing & renewal SDK support", () => {
  it("fetches null when uninitialized and decodes both v1 and v2 pricing PDAs", async () => {
    const manifest = loadMainnetManifest();
    const programId = hexToBytes(manifest.programId);
    const pricingAddr = derivePricingAddress(programId, manifest.networkId, manifest.namespace);

    const emptyClient = new AnsClient(manifest, mockTransport(new Map()));
    expect(await emptyClient.fetchPricingConfig()).toBeNull();

    // v2 tiered
    const pricingV2 = makePricing();
    const bytesV2 = encodePricingConfig(pricingV2);
    expect(bytesV2.length).toBe(232);
    const accountsV2 = new Map([
      [Buffer.from(pricingAddr).toString("hex"), { data: bytesV2, owner: programId }],
    ]);
    const clientV2 = new AnsClient(manifest, mockTransport(accountsV2));
    expect(await clientV2.fetchPricingConfig()).toEqual(pricingV2);

    // v1 flat (160B) promotes cleanly into equal tiers + default grace
    const pricingV1 = makePricing({
      header: initializedHeader(PRICING_CONFIG_DISCRIMINATOR, 1),
      usdtFee: 1_000_000n,
      abtcFee: 1_400n,
    });
    const bytesV1 = encodePricingConfig(pricingV1);
    expect(bytesV1.length).toBe(160);
    const decodedV1 = decodePricingConfig(bytesV1);
    expect(decodedV1.usdtFee).toBe(1_000_000n);
    expect(decodedV1.usdtFee4).toBe(1_000_000n);
    expect(decodedV1.usdtFee1).toBe(1_000_000n);
    expect(decodedV1.gracePeriodSecs).toBe(DEFAULT_GRACE_PERIOD_SECS);
  });

  it("resolves length-tiered annual fees and multi-year totals", () => {
    const pricing = makePricing();
    expect(annualTierFee(pricing, "a", "Usdt")).toBe(500_000_000n);
    expect(annualTierFee(pricing, "ab", "Usdt")).toBe(250_000_000n);
    expect(annualTierFee(pricing, "abc", "Usdt")).toBe(75_000_000n);
    expect(annualTierFee(pricing, "abcd", "Usdt")).toBe(25_000_000n);
    expect(annualTierFee(pricing, "alice.arch", "Usdt")).toBe(3_500_000n);
    expect(calculateRegistrationFee(pricing, "abcd", "Usdt", 3)).toBe(75_000_000n);
    expect(calculateRegistrationFee(pricing, "abc", "Abtc", 2)).toBe(214_000n);
  });

  it("builds paid Register and Renew instructions with duration years", () => {
    const manifest = loadMainnetManifest();
    const client = new AnsClient(manifest, mockTransport(new Map()));
    const pricing = makePricing();

    const regIx = client.buildRegister(OWNER, "alice", { pricing, asset: "Usdt", years: 3 });
    expect(regIx.accounts).toHaveLength(9);
    expect(regIx.accounts[4]!.pubkey).toEqual(client.pricingConfigAddress);
    expect(regIx.accounts[5]!.pubkey).toEqual(
      deriveTokenAta(OWNER, USDT_MINT, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID),
    );
    const regDecoded = decodeInstruction(regIx.data);
    expect(regDecoded).toEqual({ kind: "Register", label: "alice", durationSlots: 3n });

    const renewIx = client.buildRenew(OWNER, "alice.arch", { pricing, asset: "Abtc", years: 2 });
    expect(renewIx.accounts).toHaveLength(8);
    expect(renewIx.accounts[3]!.pubkey).toEqual(client.pricingConfigAddress);
    expect(renewIx.accounts[4]!.pubkey).toEqual(
      deriveTokenAta(OWNER, ABTC_MINT, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID),
    );
    expect(renewIx.accounts[5]!.pubkey).toEqual(ABTC_TREASURY);
    const renewDecoded = decodeInstruction(renewIx.data);
    expect(renewDecoded).toEqual({
      kind: "Renew",
      nameHash: nameHash("alice.arch"),
      durationSlots: 2n,
    });
  });

  it("omits token accounts when fees are disabled and rejects disabled rails", () => {
    const manifest = loadMainnetManifest();
    const client = new AnsClient(manifest, mockTransport(new Map()));

    const freeIx = client.buildRegister(OWNER, "alice", {
      pricing: makePricing({ feesEnabled: false }),
      asset: "Usdt",
    });
    expect(freeIx.accounts).toHaveLength(5);

    const usdtOnly = makePricing({
      abtcFee: 0n,
      abtcFee4: 0n,
      abtcFee3: 0n,
      abtcFee2: 0n,
      abtcFee1: 0n,
    });
    expect(() =>
      client.buildRegister(OWNER, "alice", { pricing: usdtOnly, asset: "Abtc" }),
    ).toThrow(/not enabled/);
  });

  it("classifies permanent, active, grace, and expired-past-grace lifecycles", () => {
    const t0 = 1_800_000_000n;
    const annual = {
      header: initializedHeader(NAME_ACCOUNT_DISCRIMINATOR),
      nameHash: nameHash("alice.arch"),
      canonicalLabel: "alice",
      owner: OWNER,
      registeredAtSlot: t0,
      expiresAtSlot: t0 + SECONDS_PER_YEAR,
      recordEpoch: 1n,
      primaryBindingNonce: 0n,
    };
    const encoded = encodeNameAccount(annual);

    expect(getNameLifecycle({ expiresAtSlot: PERMANENT_EXPIRY }, DEFAULT_GRACE_PERIOD_SECS, t0)).toBe("permanent");
    expect(getNameLifecycle(annual, DEFAULT_GRACE_PERIOD_SECS, t0 + 100n)).toBe("active");
    expect(classifyNameAccountData(encoded, { nowSecs: t0 + 100n }).availability).toBe("taken");

    const inGrace = annual.expiresAtSlot + 1000n;
    expect(getNameLifecycle(annual, DEFAULT_GRACE_PERIOD_SECS, inGrace)).toBe("grace");
    expect(classifyNameAccountData(encoded, { nowSecs: inGrace }).availability).toBe("taken");

    const pastGrace = annual.expiresAtSlot + DEFAULT_GRACE_PERIOD_SECS;
    expect(getNameLifecycle(annual, DEFAULT_GRACE_PERIOD_SECS, pastGrace)).toBe("expired");
    expect(classifyNameAccountData(encoded, { nowSecs: pastGrace }).availability).toBe("available");
  });

  it("builds SetTieredPricing instructions targeting the pricing PDA", () => {
    const manifest = loadMainnetManifest();
    const client = new AnsClient(manifest, mockTransport(new Map()));
    const ix = client.buildSetTieredPricing(OWNER, {
      usdtMint: USDT_MINT,
      usdtTreasuryAta: USDT_TREASURY,
      usdtFee5Plus: 3_500_000n,
      usdtFee4: 25_000_000n,
      usdtFee3: 75_000_000n,
      usdtFee2: 250_000_000n,
      usdtFee1: 500_000_000n,
      abtcMint: ABTC_MINT,
      abtcTreasuryAta: ABTC_TREASURY,
      abtcFee5Plus: 5_000n,
      abtcFee4: 35_000n,
      abtcFee3: 107_000n,
      abtcFee2: 357_000n,
      abtcFee1: 714_000n,
      gracePeriodSecs: DEFAULT_GRACE_PERIOD_SECS,
      feesEnabled: true,
    });
    expect(ix.accounts).toHaveLength(4);
    expect(ix.accounts[2]!.pubkey).toEqual(client.pricingConfigAddress);
    expect(ix.accounts[2]!.isWritable).toBe(true);
    const decoded = decodeInstruction(ix.data);
    expect(decoded.kind).toBe("SetTieredPricing");
    if (decoded.kind === "SetTieredPricing") {
      expect(decoded.usdtFee5Plus).toBe(3_500_000n);
      expect(decoded.usdtFee4).toBe(25_000_000n);
      expect(decoded.usdtFee3).toBe(75_000_000n);
      expect(decoded.usdtFee2).toBe(250_000_000n);
      expect(decoded.usdtFee1).toBe(500_000_000n);
      expect(decoded.gracePeriodSecs).toBe(DEFAULT_GRACE_PERIOD_SECS);
    }
  });
});
