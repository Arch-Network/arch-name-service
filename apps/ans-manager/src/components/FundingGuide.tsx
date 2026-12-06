import { useEffect, useState } from "react";
import type { PricingConfig, RegistrationPaymentAsset } from "@arch-network/ans-sdk";
import { CopyValue } from "./CopyValue";
import { shortArchAddress } from "../lib/arch-identity";
import {
  formatRegistrationFeeDetail,
  registrationAssetLabel,
  registrationFeeForAsset,
} from "../lib/registration-pricing";

export const ARCH_PRIME_URL = "https://app.arch.network";

type FundingGuideProps = {
  pricing: PricingConfig;
  selectedAsset: RegistrationPaymentAsset;
  /** Label or full `.arch` name whose length tier is being paid for. */
  label?: string | null;
  /** Number of registration/renewal years (default 1). */
  years?: number;
  /** Verb displayed in copy ("register" | "renew"). */
  actionVerb?: "register" | "renew";
  /** True when the connected account does not have enough of `selectedAsset`. */
  insufficient: boolean;
  /** If another enabled rail *does* have enough balance, offer a 1-click switch. */
  alternateFundedAsset?: RegistrationPaymentAsset | null;
  onSelectAsset?: (asset: RegistrationPaymentAsset) => void;
  archAddress?: string | null;
  refreshing?: boolean;
  onRefreshBalances?: () => void;
};

/**
 * Inline guide explaining how to obtain aUSD or aBTC on Arch to pay for a
 * `.arch` registration or renewal. Auto-expands when the connected wallet is
 * short on the selected payment token, and stays collapsed otherwise.
 */
export function FundingGuide({
  pricing,
  selectedAsset,
  label = null,
  years = 1,
  actionVerb = "register",
  insufficient,
  alternateFundedAsset = null,
  onSelectAsset,
  archAddress = null,
  refreshing = false,
  onRefreshBalances,
}: FundingGuideProps) {
  const [open, setOpen] = useState(insufficient);

  useEffect(() => {
    if (insufficient) setOpen(true);
  }, [insufficient]);

  const usdtEnabled = pricing.usdtFee > 0n;
  const abtcEnabled = pricing.abtcFee > 0n;
  const selectedFee = registrationFeeForAsset(pricing, selectedAsset, label, years);
  const usdtTotal = registrationFeeForAsset(pricing, "Usdt", label, years);
  const abtcTotal = registrationFeeForAsset(pricing, "Abtc", label, years);
  const selectedLabel = registrationAssetLabel(selectedAsset);

  const acceptedSummary =
    usdtEnabled && abtcEnabled
      ? `${formatRegistrationFeeDetail(usdtTotal, "Usdt")} or ${formatRegistrationFeeDetail(abtcTotal, "Abtc")}`
      : formatRegistrationFeeDetail(selectedFee, selectedAsset);

  const toggleLabel = insufficient
    ? `Need ${selectedLabel} to ${actionVerb}`
    : usdtEnabled && abtcEnabled
      ? "Need aUSD or aBTC? How to get them"
      : `Need ${selectedLabel}? How to get it`;

  return (
    <div className={`funding-guide${insufficient ? " is-insufficient" : ""}`}>
      <button
        type="button"
        className="funding-guide-toggle"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="funding-guide-toggle-title">{toggleLabel}</span>
        <span className="funding-guide-chevron" aria-hidden="true">
          {open ? "Hide" : "Show"}
        </span>
      </button>

      {open ? (
        <div className="funding-guide-body">
          {insufficient ? (
            <p className="funding-guide-lead">
              Your wallet needs at least{" "}
              <strong className="mono">
                {formatRegistrationFeeDetail(selectedFee, selectedAsset)}
              </strong>{" "}
              on Arch to {actionVerb}.
              {alternateFundedAsset && onSelectAsset ? (
                <>
                  {" "}
                  You have enough{" "}
                  <strong>{registrationAssetLabel(alternateFundedAsset)}</strong> —{" "}
                  <button
                    type="button"
                    className="funding-guide-inline-btn"
                    onClick={() => onSelectAsset(alternateFundedAsset)}
                  >
                    pay with {registrationAssetLabel(alternateFundedAsset)} instead
                  </button>
                  .
                </>
              ) : null}
            </p>
          ) : (
            <p className="funding-guide-lead">
              {years} {years === 1 ? "year" : "years"} of{" "}
              <span className="mono">.arch</span> {actionVerb === "renew" ? "renewal" : "registration"} costs{" "}
              <strong className="mono">{acceptedSummary}</strong> on Arch.
            </p>
          )}

          <ol className="funding-guide-steps">
            {abtcEnabled ? (
              <li>
                <strong>Get aBTC (Arch Bitcoin):</strong>{" "}
                <span className="mono">aBTC</span> is wrapped BTC on Arch — separate
                from your Bitcoin L1 balance. Deposit or bridge BTC on{" "}
                <a href={ARCH_PRIME_URL} target="_blank" rel="noreferrer">
                  Arch Prime
                </a>{" "}
                to receive <span className="mono">aBTC</span>.
              </li>
            ) : null}
            {usdtEnabled ? (
              <li>
                <strong>Get aUSD (Arch USD):</strong> Swap{" "}
                <span className="mono">aBTC ↔ aUSD</span> in the{" "}
                <strong>Arch Wallet</strong> Swap tab or on{" "}
                <a href={ARCH_PRIME_URL} target="_blank" rel="noreferrer">
                  Arch Prime
                </a>
                .
              </li>
            ) : null}
            <li>
              <strong>Transfer from another Arch wallet:</strong> Send{" "}
              {usdtEnabled && abtcEnabled ? (
                <>
                  <span className="mono">aUSD</span> or <span className="mono">aBTC</span>
                </>
              ) : (
                <span className="mono">{selectedLabel}</span>
              )}{" "}
              directly to your Arch address
              {archAddress ? (
                <span className="funding-guide-address">
                  <span className="mono" title={archAddress}>
                    {shortArchAddress(archAddress)}
                  </span>
                  <CopyValue value={archAddress} label="Copy address" />
                </span>
              ) : (
                " once your wallet is connected."
              )}
            </li>
          </ol>

          {onRefreshBalances ? (
            <div className="funding-guide-actions">
              <button
                type="button"
                className="btn btn-secondary btn-small"
                disabled={refreshing}
                onClick={onRefreshBalances}
              >
                {refreshing ? "Checking balances…" : "Refresh balances"}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
