import {
  DEFAULT_GRACE_PERIOD_SECS,
  MAX_REGISTRATION_YEARS,
  PERMANENT_EXPIRY,
} from "./constants.js";
import { canonicalizeLabel } from "./name.js";
import type {
  NameAccount,
  NameLifecycle,
  PricingConfig,
  RegistrationPaymentAsset,
} from "./types.js";

/** Returns the annual fee (in token base units) for a label length and asset. */
export function annualTierFee(
  pricing: PricingConfig,
  labelOrName: string,
  asset: RegistrationPaymentAsset,
): bigint {
  const trimmed = labelOrName.trim().toLowerCase();
  const bare = trimmed.endsWith(".arch") ? trimmed.slice(0, -5) : trimmed;
  const label = canonicalizeLabel(bare);
  const len = label.length;
  if (asset === "Usdt") {
    if (len === 1) return pricing.usdtFee1;
    if (len === 2) return pricing.usdtFee2;
    if (len === 3) return pricing.usdtFee3;
    if (len === 4) return pricing.usdtFee4;
    return pricing.usdtFee;
  }
  if (len === 1) return pricing.abtcFee1;
  if (len === 2) return pricing.abtcFee2;
  if (len === 3) return pricing.abtcFee3;
  if (len === 4) return pricing.abtcFee4;
  return pricing.abtcFee;
}

/** Calculates total registration or renewal fee (`annualTierFee * years`). */
export function calculateRegistrationFee(
  pricing: PricingConfig,
  labelOrName: string,
  asset: RegistrationPaymentAsset,
  years = 1,
): bigint {
  if (!Number.isInteger(years) || years < 1 || years > MAX_REGISTRATION_YEARS) {
    throw new Error(`Registration duration must be an integer between 1 and ${MAX_REGISTRATION_YEARS} years`);
  }
  if (!pricing.feesEnabled) return 0n;
  return annualTierFee(pricing, labelOrName, asset) * BigInt(years);
}

/** True when a name is grandfathered permanent (`expiresAtSlot === u64::MAX`). */
export function isPermanentName(name: Pick<NameAccount, "expiresAtSlot">): boolean {
  return name.expiresAtSlot === PERMANENT_EXPIRY;
}

/** Classifies a name's current lifecycle state at `nowSecs` (Unix seconds). */
export function getNameLifecycle(
  name: Pick<NameAccount, "expiresAtSlot">,
  gracePeriodSecs: bigint = DEFAULT_GRACE_PERIOD_SECS,
  nowSecs: bigint = BigInt(Math.floor(Date.now() / 1000)),
): NameLifecycle {
  if (isPermanentName(name)) return "permanent";
  if (nowSecs < name.expiresAtSlot) return "active";
  if (nowSecs < name.expiresAtSlot + gracePeriodSecs) return "grace";
  return "expired";
}
