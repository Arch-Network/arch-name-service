import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  annualTierFee,
  calculateRegistrationFee,
  deriveTokenAta,
  isPermanentName,
  type NameAccount,
  type PricingConfig,
  type RegistrationPaymentAsset,
} from "@arch-network/ans-sdk";
import { ansClient, decodeArchAddress } from "./ans";
import { readTokenAccountAmount } from "./quote-balance";

export const USDT_DECIMALS = 6;
export const ABTC_DECIMALS = 8;
export const REGISTRATION_YEAR_OPTIONS = [1, 2, 3, 5] as const;

export interface RegistrationTokenBalances {
  usdt: bigint;
  abtc: bigint;
}

export function registrationAssetLabel(asset: RegistrationPaymentAsset): string {
  return asset === "Usdt" ? "aUSD" : "aBTC";
}

export function availableRegistrationAssets(
  pricing: PricingConfig | null,
): RegistrationPaymentAsset[] {
  if (!pricing?.feesEnabled) return [];
  const assets: RegistrationPaymentAsset[] = [];
  if (pricing.usdtFee > 0n) assets.push("Usdt");
  if (pricing.abtcFee > 0n) assets.push("Abtc");
  return assets;
}

/**
 * Returns the annual fee for `label` (or 5+ char default if empty/invalid).
 */
export function annualRegistrationFeeForAsset(
  pricing: PricingConfig,
  asset: RegistrationPaymentAsset,
  label?: string | null,
): bigint {
  const trimmed = label?.trim().toLowerCase() ?? "";
  const bare = trimmed.endsWith(".arch") ? trimmed.slice(0, -5) : trimmed;
  if (!bare) {
    return asset === "Usdt" ? pricing.usdtFee : pricing.abtcFee;
  }
  try {
    return annualTierFee(pricing, bare, asset);
  } catch {
    return asset === "Usdt" ? pricing.usdtFee : pricing.abtcFee;
  }
}

/**
 * Returns total registration/renewal fee for `label` over `years` (default 1).
 */
export function registrationFeeForAsset(
  pricing: PricingConfig,
  asset: RegistrationPaymentAsset,
  label?: string | null,
  years = 1,
): bigint {
  const trimmed = label?.trim().toLowerCase() ?? "";
  const bare = trimmed.endsWith(".arch") ? trimmed.slice(0, -5) : trimmed;
  if (!bare) {
    const annual = asset === "Usdt" ? pricing.usdtFee : pricing.abtcFee;
    return pricing.feesEnabled ? annual * BigInt(years) : 0n;
  }
  try {
    return calculateRegistrationFee(pricing, bare, asset, years);
  } catch {
    const annual = asset === "Usdt" ? pricing.usdtFee : pricing.abtcFee;
    return pricing.feesEnabled ? annual * BigInt(years) : 0n;
  }
}

export function registrationBalanceForAsset(
  balances: RegistrationTokenBalances,
  asset: RegistrationPaymentAsset,
): bigint {
  return asset === "Usdt" ? balances.usdt : balances.abtc;
}

export function hasSufficientRegistrationBalance(
  pricing: PricingConfig,
  asset: RegistrationPaymentAsset,
  balances: RegistrationTokenBalances | null,
  label?: string | null,
  years = 1,
): boolean {
  if (!pricing.feesEnabled) return true;
  if (!balances) return false;
  const fee = registrationFeeForAsset(pricing, asset, label, years);
  if (fee <= 0n) return false;
  return registrationBalanceForAsset(balances, asset) >= fee;
}

/**
 * Picks the best default payment asset:
 * 1. If only one rail is enabled, pick it.
 * 2. If both are enabled and balances are loaded, prefer whichever rail covers
 *    its fee (preferring aUSD when both or neither cover it).
 */
export function pickDefaultRegistrationAsset(
  pricing: PricingConfig | null,
  balances: RegistrationTokenBalances | null,
  label?: string | null,
  years = 1,
): RegistrationPaymentAsset {
  const assets = availableRegistrationAssets(pricing);
  if (assets.length === 0) return "Usdt";
  if (assets.length === 1) return assets[0]!;
  if (pricing && balances) {
    if (hasSufficientRegistrationBalance(pricing, "Usdt", balances, label, years)) {
      return "Usdt";
    }
    if (hasSufficientRegistrationBalance(pricing, "Abtc", balances, label, years)) {
      return "Abtc";
    }
  }
  return assets[0]!;
}

function formatScaled(amount: bigint, decimals: number, minFractionDigits = 0): string {
  const scale = 10n ** BigInt(decimals);
  const whole = amount / scale;
  const rawFraction = (amount % scale).toString().padStart(decimals, "0");
  const trimmed = rawFraction.replace(/0+$/, "");
  const fraction =
    trimmed.length < minFractionDigits
      ? rawFraction.slice(0, minFractionDigits)
      : trimmed;
  return fraction ? `${whole.toString()}.${fraction}` : whole.toString();
}

export function formatUsdtAmount(baseUnits: bigint): string {
  return `${formatScaled(baseUnits, USDT_DECIMALS, 2)} aUSD`;
}

export function formatAbtcAmount(baseUnits: bigint): string {
  return `${formatScaled(baseUnits, ABTC_DECIMALS)} aBTC`;
}

export function formatSats(baseUnits: bigint): string {
  return `${baseUnits.toLocaleString("en-US")} sats`;
}

export function formatRegistrationFee(
  amount: bigint,
  asset: RegistrationPaymentAsset,
): string {
  return asset === "Usdt" ? formatUsdtAmount(amount) : formatAbtcAmount(amount);
}

export function formatRegistrationFeeDetail(
  amount: bigint,
  asset: RegistrationPaymentAsset,
): string {
  if (asset === "Usdt") return `$${formatScaled(amount, USDT_DECIMALS, 2)} aUSD`;
  return `${formatAbtcAmount(amount)} (${formatSats(amount)})`;
}

export function formatAnnualPriceTag(
  pricing: PricingConfig,
  label?: string | null,
): string | null {
  if (!pricing.feesEnabled) return null;
  if (pricing.usdtFee > 0n) {
    const fee = annualRegistrationFeeForAsset(pricing, "Usdt", label);
    return `$${formatScaled(fee, USDT_DECIMALS, 2)}/yr`;
  }
  if (pricing.abtcFee > 0n) {
    const fee = annualRegistrationFeeForAsset(pricing, "Abtc", label);
    return `${formatAbtcAmount(fee)}/yr`;
  }
  return null;
}

export function formatExpiryDate(expiresAtSecs: bigint): string {
  const date = new Date(Number(expiresAtSecs) * 1000);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function formatRegistrationStatus(
  account: Pick<NameAccount, "expiresAtSlot">,
): string {
  if (isPermanentName(account)) return "Permanent";
  const nowSecs = BigInt(Math.floor(Date.now() / 1000));
  if (nowSecs < account.expiresAtSlot) {
    return `Expires ${formatExpiryDate(account.expiresAtSlot)}`;
  }
  return `Grace period (expired ${formatExpiryDate(account.expiresAtSlot)})`;
}

export async function fetchRegistrationTokenBalances(
  ownerArchAddress: string,
  pricing: PricingConfig,
): Promise<RegistrationTokenBalances> {
  const owner = decodeArchAddress(ownerArchAddress);
  const usdtEnabled = pricing.usdtFee > 0n;
  const abtcEnabled = pricing.abtcFee > 0n;

  const queries: Array<{ asset: RegistrationPaymentAsset; ata: Uint8Array }> = [];
  if (usdtEnabled) {
    queries.push({
      asset: "Usdt",
      ata: deriveTokenAta(
        owner,
        pricing.usdtMint,
        TOKEN_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID,
      ),
    });
  }
  if (abtcEnabled) {
    queries.push({
      asset: "Abtc",
      ata: deriveTokenAta(
        owner,
        pricing.abtcMint,
        TOKEN_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID,
      ),
    });
  }
  if (queries.length === 0) return { usdt: 0n, abtc: 0n };

  const transport = ansClient.transport;
  const accounts = transport.getMultipleAccounts
    ? await transport.getMultipleAccounts(queries.map((q) => q.ata))
    : await Promise.all(queries.map((q) => transport.readAccountInfo(q.ata)));

  let usdt = 0n;
  let abtc = 0n;
  queries.forEach((query, index) => {
    const info = accounts[index];
    const amount = info?.data ? readTokenAccountAmount(info.data) : 0n;
    if (query.asset === "Usdt") usdt = amount;
    else abtc = amount;
  });
  return { usdt, abtc };
}
