import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  deriveTokenAta,
  type PricingConfig,
  type RegistrationPaymentAsset,
} from "@arch-network/ans-sdk";
import { ansClient, decodeArchAddress } from "./ans";
import { readTokenAccountAmount } from "./quote-balance";

export const USDT_DECIMALS = 6;
export const ABTC_DECIMALS = 8;

export interface RegistrationTokenBalances {
  usdt: bigint;
  abtc: bigint;
}

export function registrationAssetLabel(asset: RegistrationPaymentAsset): string {
  return asset === "Usdt" ? "USDT" : "aBTC";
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

export function registrationFeeForAsset(
  pricing: PricingConfig,
  asset: RegistrationPaymentAsset,
): bigint {
  return asset === "Usdt" ? pricing.usdtFee : pricing.abtcFee;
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
): boolean {
  if (!pricing.feesEnabled) return true;
  if (!balances) return false;
  const fee = registrationFeeForAsset(pricing, asset);
  if (fee <= 0n) return false;
  return registrationBalanceForAsset(balances, asset) >= fee;
}

/**
 * Picks the best default payment asset:
 * 1. If only one rail is enabled, pick it.
 * 2. If both are enabled and balances are loaded, prefer whichever rail covers
 *    its fee (preferring USDT when both or neither cover it).
 */
export function pickDefaultRegistrationAsset(
  pricing: PricingConfig | null,
  balances: RegistrationTokenBalances | null,
): RegistrationPaymentAsset {
  const assets = availableRegistrationAssets(pricing);
  if (assets.length === 0) return "Usdt";
  if (assets.length === 1) return assets[0]!;
  if (pricing && balances) {
    if (hasSufficientRegistrationBalance(pricing, "Usdt", balances)) return "Usdt";
    if (hasSufficientRegistrationBalance(pricing, "Abtc", balances)) return "Abtc";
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
  return `${formatScaled(baseUnits, USDT_DECIMALS, 2)} USDT`;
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
  if (asset === "Usdt") return `$${formatScaled(amount, USDT_DECIMALS, 2)} USDT`;
  return `${formatAbtcAmount(amount)} (${formatSats(amount)})`;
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
