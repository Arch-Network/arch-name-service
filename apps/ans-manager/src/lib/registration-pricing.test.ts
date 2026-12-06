import { describe, expect, it } from "vitest";
import {
  DEFAULT_GRACE_PERIOD_SECS,
  initializedHeader,
  PRICING_CONFIG_DISCRIMINATOR,
  PRICING_STATE_VERSION_V2,
  type PricingConfig,
} from "@arch-network/ans-sdk";
import {
  availableRegistrationAssets,
  formatAbtcAmount,
  formatAnnualPriceTag,
  formatRegistrationFeeDetail,
  formatUsdtAmount,
  hasSufficientRegistrationBalance,
  pickDefaultRegistrationAsset,
  registrationFeeForAsset,
} from "./registration-pricing";

function makePricing(overrides: Partial<PricingConfig> = {}): PricingConfig {
  return {
    header: initializedHeader(PRICING_CONFIG_DISCRIMINATOR, PRICING_STATE_VERSION_V2),
    networkId: 1,
    usdtMint: new Uint8Array(32).fill(0x11),
    usdtTreasuryAta: new Uint8Array(32).fill(0x12),
    usdtFee: 3_500_000n,
    abtcMint: new Uint8Array(32).fill(0x21),
    abtcTreasuryAta: new Uint8Array(32).fill(0x22),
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

describe("registration pricing helpers", () => {
  it("lists enabled payment rails only when fees are enabled", () => {
    expect(availableRegistrationAssets(null)).toEqual([]);
    expect(availableRegistrationAssets(makePricing({ feesEnabled: false }))).toEqual([]);
    expect(availableRegistrationAssets(makePricing())).toEqual(["Usdt", "Abtc"]);
    expect(availableRegistrationAssets(makePricing({ abtcFee: 0n }))).toEqual(["Usdt"]);
    expect(availableRegistrationAssets(makePricing({ usdtFee: 0n }))).toEqual(["Abtc"]);
  });

  it("computes tiered annual fees and multi-year totals", () => {
    const pricing = makePricing();
    expect(registrationFeeForAsset(pricing, "Usdt", "alice", 1)).toBe(3_500_000n);
    expect(registrationFeeForAsset(pricing, "Usdt", "alice", 3)).toBe(10_500_000n);
    expect(registrationFeeForAsset(pricing, "Usdt", "arch", 1)).toBe(25_000_000n);
    expect(registrationFeeForAsset(pricing, "Usdt", "btc", 2)).toBe(150_000_000n);
    expect(registrationFeeForAsset(pricing, "Usdt", "ox", 1)).toBe(250_000_000n);
    expect(registrationFeeForAsset(pricing, "Usdt", "x", 1)).toBe(500_000_000n);
    expect(formatAnnualPriceTag(pricing, "alice.arch")).toBe("$3.50/yr");
    expect(formatAnnualPriceTag(pricing, "arch.arch")).toBe("$25.00/yr");
    expect(formatAnnualPriceTag(pricing, "btc.arch")).toBe("$75.00/yr");
  });

  it("auto-selects whichever rail covers its tiered fee", () => {
    const pricing = makePricing();
    expect(pickDefaultRegistrationAsset(pricing, { usdt: 0n, abtc: 5_000n }, "alice", 1)).toBe("Abtc");
    expect(pickDefaultRegistrationAsset(pricing, { usdt: 3_500_000n, abtc: 5_000n }, "alice", 1)).toBe("Usdt");
    expect(pickDefaultRegistrationAsset(pricing, { usdt: 0n, abtc: 0n }, "alice", 1)).toBe("Usdt");
    expect(pickDefaultRegistrationAsset(makePricing({ usdtFee: 0n }), null)).toBe("Abtc");
  });

  it("checks balance sufficiency accurately for length tier and duration", () => {
    const pricing = makePricing();
    expect(hasSufficientRegistrationBalance(pricing, "Usdt", { usdt: 3_499_999n, abtc: 0n }, "alice", 1)).toBe(false);
    expect(hasSufficientRegistrationBalance(pricing, "Usdt", { usdt: 3_500_000n, abtc: 0n }, "alice", 1)).toBe(true);
    expect(hasSufficientRegistrationBalance(pricing, "Usdt", { usdt: 3_500_000n, abtc: 0n }, "alice", 2)).toBe(false);
    expect(hasSufficientRegistrationBalance(pricing, "Usdt", { usdt: 25_000_000n, abtc: 0n }, "arch", 1)).toBe(true);
    expect(hasSufficientRegistrationBalance(pricing, "Abtc", { usdt: 0n, abtc: 4_999n }, "alice", 1)).toBe(false);
    expect(hasSufficientRegistrationBalance(pricing, "Abtc", { usdt: 0n, abtc: 5_000n }, "alice", 1)).toBe(true);
    expect(hasSufficientRegistrationBalance(makePricing({ feesEnabled: false }), "Usdt", null)).toBe(true);
  });

  it("formats aUSD and aBTC amounts cleanly", () => {
    expect(formatUsdtAmount(3_500_000n)).toBe("3.50 aUSD");
    expect(formatUsdtAmount(25_000_000n)).toBe("25.00 aUSD");
    expect(formatUsdtAmount(1_250_500n)).toBe("1.2505 aUSD");
    expect(formatAbtcAmount(5_000n)).toBe("0.00005 aBTC");
    expect(formatRegistrationFeeDetail(3_500_000n, "Usdt")).toBe("$3.50 aUSD");
    expect(formatRegistrationFeeDetail(5_000n, "Abtc")).toBe("0.00005 aBTC (5,000 sats)");
  });
});
