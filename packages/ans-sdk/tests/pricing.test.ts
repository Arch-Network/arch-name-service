import { describe, expect, it } from "vitest";

import {
  AnsClient,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  decodeInstruction,
  derivePricingAddress,
  deriveTokenAta,
  encodePricingConfig,
  hexToBytes,
  initializedHeader,
  loadMainnetManifest,
  PRICING_CONFIG_DISCRIMINATOR,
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
    header: initializedHeader(PRICING_CONFIG_DISCRIMINATOR),
    networkId: 1,
    usdtMint: USDT_MINT,
    usdtTreasuryAta: USDT_TREASURY,
    usdtFee: 5_000_000n,
    abtcMint: ABTC_MINT,
    abtcTreasuryAta: ABTC_TREASURY,
    abtcFee: 5_000n,
    feesEnabled: true,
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

describe("Registration pricing SDK support", () => {
  it("fetches null when pricing PDA is uninitialized and decodes when initialized", async () => {
    const manifest = loadMainnetManifest();
    const programId = hexToBytes(manifest.programId);
    const pricingAddr = derivePricingAddress(programId, manifest.networkId, manifest.namespace);

    const emptyClient = new AnsClient(manifest, mockTransport(new Map()));
    expect(await emptyClient.fetchPricingConfig()).toBeNull();

    const pricing = makePricing();
    const accounts = new Map([
      [
        Buffer.from(pricingAddr).toString("hex"),
        { data: encodePricingConfig(pricing), owner: programId },
      ],
    ]);
    const fundedClient = new AnsClient(manifest, mockTransport(accounts));
    expect(await fundedClient.fetchPricingConfig()).toEqual(pricing);
  });

  it("builds paid Register instructions for USDT and aBTC with derived payer ATAs", () => {
    const manifest = loadMainnetManifest();
    const client = new AnsClient(manifest, mockTransport(new Map()));
    const pricing = makePricing();

    const usdtIx = client.buildRegister(OWNER, "alice", { pricing, asset: "Usdt" });
    expect(usdtIx.accounts).toHaveLength(9);
    expect(usdtIx.accounts[4]!.pubkey).toEqual(client.pricingConfigAddress);
    expect(usdtIx.accounts[5]!.pubkey).toEqual(
      deriveTokenAta(OWNER, USDT_MINT, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID),
    );
    expect(usdtIx.accounts[6]!.pubkey).toEqual(USDT_TREASURY);
    expect(usdtIx.accounts[7]!.pubkey).toEqual(USDT_MINT);
    expect(usdtIx.accounts[8]!.pubkey).toEqual(TOKEN_PROGRAM_ID);

    const abtcIx = client.buildRegister(OWNER, "alice", { pricing, asset: "Abtc" });
    expect(abtcIx.accounts).toHaveLength(9);
    expect(abtcIx.accounts[5]!.pubkey).toEqual(
      deriveTokenAta(OWNER, ABTC_MINT, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID),
    );
    expect(abtcIx.accounts[6]!.pubkey).toEqual(ABTC_TREASURY);
    expect(abtcIx.accounts[7]!.pubkey).toEqual(ABTC_MINT);
    expect(abtcIx.accounts[8]!.pubkey).toEqual(TOKEN_PROGRAM_ID);
  });

  it("omits token accounts when fees are disabled and rejects disabled rails", () => {
    const manifest = loadMainnetManifest();
    const client = new AnsClient(manifest, mockTransport(new Map()));

    const freeIx = client.buildRegister(OWNER, "alice", {
      pricing: makePricing({ feesEnabled: false }),
      asset: "Usdt",
    });
    expect(freeIx.accounts).toHaveLength(5);
    expect(freeIx.accounts[4]!.pubkey).toEqual(client.pricingConfigAddress);

    const usdtOnly = makePricing({ abtcFee: 0n });
    expect(() =>
      client.buildRegister(OWNER, "alice", { pricing: usdtOnly, asset: "Abtc" }),
    ).toThrow(/not enabled/);
  });

  it("builds SetPricing instructions targeting the pricing PDA", () => {
    const manifest = loadMainnetManifest();
    const client = new AnsClient(manifest, mockTransport(new Map()));
    const ix = client.buildSetPricing(OWNER, {
      usdtMint: USDT_MINT,
      usdtTreasuryAta: USDT_TREASURY,
      usdtFee: 5_000_000n,
      abtcMint: ABTC_MINT,
      abtcTreasuryAta: ABTC_TREASURY,
      abtcFee: 5_000n,
      feesEnabled: true,
    });
    expect(ix.accounts).toHaveLength(4);
    expect(ix.accounts[2]!.pubkey).toEqual(client.pricingConfigAddress);
    expect(ix.accounts[2]!.isWritable).toBe(true);
    const decoded = decodeInstruction(ix.data);
    expect(decoded.kind).toBe("SetPricing");
    if (decoded.kind === "SetPricing") {
      expect(decoded.usdtFee).toBe(5_000_000n);
      expect(decoded.abtcFee).toBe(5_000n);
      expect(decoded.feesEnabled).toBe(true);
    }
  });
});
