import { describe, expect, it } from "vitest";
import {
  initializedHeader,
  PRICING_CONFIG_DISCRIMINATOR,
  type PricingConfig,
} from "@arch-network/ans-sdk";
import {
  availableRegistrationAssets,
  formatAbtcAmount,
  formatRegistrationFeeDetail,
  formatUsdtAmount,
  hasSufficientRegistrationBalance,
  pickDefaultRegistrationAsset,
} from "./registration-pricing";

function makePricing(overrides: Partial<PricingConfig> = {}): PricingConfig {
  return {
    header: initializedHeader(PRICING_CONFIG_DISCRIMINATOR),
    networkId: 1,
    usdtMint: new Uint8Array(32).fill(0x11),
    usdtTreasuryAta: new Uint8Array(32).fill(0x12),
    usdtFee: 5_000_000n,
    abtcMint: new Uint8Array(32).fill(0x21),
    abtcTreasuryAta: new Uint8Array(32).fill(0x22),
    abtcFee: 5_000n,
    feesEnabled: true,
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

  it("auto-selects whichever rail covers its fee", () => {
    const pricing = makePricing();
    expect(pickDefaultRegistrationAsset(pricing, { usdt: 0n, abtc: 5_000n })).toBe("Abtc");
    expect(pickDefaultRegistrationAsset(pricing, { usdt: 5_000_000n, abtc: 5_000n })).toBe("Usdt");
    expect(pickDefaultRegistrationAsset(pricing, { usdt: 0n, abtc: 0n })).toBe("Usdt");
    expect(pickDefaultRegistrationAsset(makePricing({ usdtFee: 0n }), null)).toBe("Abtc");
  });

  it("checks balance sufficiency accurately", () => {
    const pricing = makePricing();
    expect(hasSufficientRegistrationBalance(pricing, "Usdt", { usdt: 4_999_999n, abtc: 0n })).toBe(false);
    expect(hasSufficientRegistrationBalance(pricing, "Usdt", { usdt: 5_000_000n, abtc: 0n })).toBe(true);
    expect(hasSufficientRegistrationBalance(pricing, "Abtc", { usdt: 0n, abtc: 4_999n })).toBe(false);
    expect(hasSufficientRegistrationBalance(pricing, "Abtc", { usdt: 0n, abtc: 5_000n })).toBe(true);
    expect(hasSufficientRegistrationBalance(makePricing({ feesEnabled: false }), "Usdt", null)).toBe(true);
  });

  it("formats USDT and aBTC amounts cleanly", () => {
    expect(formatUsdtAmount(5_000_000n)).toBe("5.00 USDT");
    expect(formatUsdtAmount(1_500_000n)).toBe("1.50 USDT");
    expect(formatUsdtAmount(1_250_500n)).toBe("1.2505 USDT");
    expect(formatAbtcAmount(5_000n)).toBe("0.00005 aBTC");
    expect(formatRegistrationFeeDetail(5_000_000n, "Usdt")).toBe("$5.00 USDT");
    expect(formatRegistrationFeeDetail(5_000n, "Abtc")).toBe("0.00005 aBTC (5,000 sats)");
  });
});
