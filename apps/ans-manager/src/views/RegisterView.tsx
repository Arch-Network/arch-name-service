import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  canonicalizeName,
  validateLabel,
  type PricingConfig,
  type RegistrationPaymentAsset,
} from "@arch-network/ans-sdk";
import { ExplorerLink } from "../components/ExplorerLink";
import { FundingGuide } from "../components/FundingGuide";
import { StatusNotice } from "../components/StatusNotice";
import { WalletRecoveryActions } from "../components/WalletRecoveryActions";
import { WalletStatusNotice } from "../components/WalletStatusNotice";
import { useArchWallet } from "../hooks/useArchWallet";
import { useWalletRecovery } from "../hooks/useWalletRecovery";
import {
  accountMismatchFromError,
  ansClient,
  confirmingNotice,
  decodeArchAddress,
  formatAnsMutationError,
  getActiveNetwork,
  MANAGE_ACTIONS,
  mutationRetryLabel,
  pendingConfirmationMessage,
  signerMismatchFromError,
  submitFailureTitle,
  submitWithWindowArch,
  subscribeActiveNetwork,
  type AnsNetwork,
  type SubmitProgress,
} from "../lib/ans";
import { shortArchAddress } from "../lib/arch-identity";
import { nameRegisteredTo } from "../lib/confirm-effects";
import {
  REGISTRATION_YEAR_OPTIONS,
  annualRegistrationFeeForAsset,
  availableRegistrationAssets,
  fetchRegistrationTokenBalances,
  formatRegistrationFee,
  formatRegistrationFeeDetail,
  hasSufficientRegistrationBalance,
  pickDefaultRegistrationAsset,
  registrationAssetLabel,
  registrationBalanceForAsset,
  registrationFeeForAsset,
  type RegistrationTokenBalances,
} from "../lib/registration-pricing";
import {
  classifyWalletBlocker,
  walletBlockerNotice,
  type WalletBlockerKind,
} from "../lib/wallet-state";
import {
  walletStatusCta,
  walletStatusError,
  type WalletStatusAction,
} from "../lib/wallet-status";
import { parseRegisterLabelParam } from "../lib/register-handoff";
import { registrationApprovalCopy } from "../lib/register-approvals";

function previewCanonical(label: string): string | null {
  const trimmed = label.trim().toLowerCase();
  if (!trimmed) return null;
  try {
    validateLabel(trimmed);
    return canonicalizeName(`${trimmed}.arch`);
  } catch {
    return null;
  }
}

export function RegisterView() {
  const { status, account, connecting, refresh, connectEpoch } = useArchWallet();
  const [searchParams] = useSearchParams();
  const labelParam = searchParams.get("label");
  const handoffLabel = parseRegisterLabelParam(labelParam);
  const [label, setLabel] = useState(handoffLabel ?? "");
  const [txid, setTxid] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [actor, setActor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failedError, setFailedError] = useState<unknown>(null);
  const [blocker, setBlocker] = useState<WalletBlockerKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusInfo, setStatusInfo] = useState<string | null>(null);
  const [progress, setProgress] = useState<SubmitProgress | null>(null);
  const recovery = useWalletRecovery();
  const [step, setStep] = useState<"connect" | "setup" | "approve" | "complete">("connect");
  const prevAccountRef = useRef<string | null>(account?.archAddress ?? null);

  const [network, setNetwork] = useState<AnsNetwork>(() => getActiveNetwork());
  const [pricing, setPricing] = useState<PricingConfig | null>(null);
  const [pricingLoading, setPricingLoading] = useState(true);
  const [years, setYears] = useState<number>(1);
  const [selectedAsset, setSelectedAsset] = useState<RegistrationPaymentAsset>("Usdt");
  const userPickedAssetRef = useRef(false);
  const [balances, setBalances] = useState<RegistrationTokenBalances | null>(null);
  const [balancesLoading, setBalancesLoading] = useState(false);

  const cta = walletStatusCta(status);
  const ready = cta === null;
  const progressStep = busy || step === "complete" ? step : ready ? "approve" : "connect";
  const registerAction = MANAGE_ACTIONS.register;

  useEffect(() => subscribeActiveNetwork(setNetwork), []);

  useEffect(() => {
    let cancelled = false;
    setPricingLoading(true);
    setPricing(null);
    setBalances(null);
    userPickedAssetRef.current = false;
    ansClient
      .fetchPricingConfig()
      .then((loaded) => {
        if (cancelled) return;
        setPricing(loaded);
        if (loaded?.feesEnabled) {
          setSelectedAsset(pickDefaultRegistrationAsset(loaded, null));
        }
      })
      .catch(() => {
        if (!cancelled) setPricing(null);
      })
      .finally(() => {
        if (!cancelled) setPricingLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [network]);

  const loadBalances = useCallback(async () => {
    if (!pricing?.feesEnabled || !account?.archAddress) {
      setBalances(null);
      return;
    }
    setBalancesLoading(true);
    try {
      const fetched = await fetchRegistrationTokenBalances(account.archAddress, pricing);
      setBalances(fetched);
      if (!userPickedAssetRef.current) {
        setSelectedAsset(pickDefaultRegistrationAsset(pricing, fetched, label, years));
      }
    } catch {
      setBalances(null);
    } finally {
      setBalancesLoading(false);
    }
  }, [account?.archAddress, label, pricing, years]);

  useEffect(() => {
    void loadBalances();
  }, [loadBalances]);

  useEffect(() => {
    if (labelParam == null) return;
    setLabel(handoffLabel ?? "");
  }, [labelParam, handoffLabel]);

  useEffect(() => {
    if (connectEpoch === 0) return;
    setError(null);
    setBlocker(null);
  }, [connectEpoch]);

  useEffect(() => {
    const prev = prevAccountRef.current;
    const next = account?.archAddress ?? null;
    prevAccountRef.current = next;
    if (!prev && next) {
      setError(null);
      setBlocker(null);
    }
    if (prev !== next) {
      userPickedAssetRef.current = false;
    }
  }, [account?.archAddress]);

  useEffect(() => {
    setError(null);
    setBlocker(null);
    setTxid(null);
    setUnconfirmed(false);
    setStatusInfo(null);
  }, [label]);

  const fullName = previewCanonical(label);
  const trimmedLabel = label.trim().toLowerCase();
  const paymentAssets = availableRegistrationAssets(pricing);
  const feesEnabled = Boolean(pricing?.feesEnabled && paymentAssets.length > 0);
  const effectiveAsset: RegistrationPaymentAsset = paymentAssets.includes(selectedAsset)
    ? selectedAsset
    : (paymentAssets[0] ?? "Usdt");
  const annualFee =
    feesEnabled && pricing
      ? annualRegistrationFeeForAsset(pricing, effectiveAsset, trimmedLabel)
      : 0n;
  const activeFee =
    feesEnabled && pricing
      ? registrationFeeForAsset(pricing, effectiveAsset, trimmedLabel, years)
      : 0n;
  const activeBalance = balances ? registrationBalanceForAsset(balances, effectiveAsset) : null;
  const insufficientBalance =
    feesEnabled &&
    ready &&
    pricing !== null &&
    balances !== null &&
    !balancesLoading &&
    !hasSufficientRegistrationBalance(pricing, effectiveAsset, balances, trimmedLabel, years);
  const alternateFundedAsset: RegistrationPaymentAsset | null =
    insufficientBalance && pricing && balances
      ? (paymentAssets.find(
          (asset) =>
            asset !== effectiveAsset &&
            hasSufficientRegistrationBalance(pricing, asset, balances, trimmedLabel, years),
        ) ?? null)
      : null;

  function handleSelectAsset(asset: RegistrationPaymentAsset) {
    userPickedAssetRef.current = true;
    setSelectedAsset(asset);
  }

  async function handleRecovery(action: WalletStatusAction) {
    setError(null);
    setBlocker(null);
    const result = await recovery.run(action);
    if (result.ok) {
      setStep("approve");
      if (action === "adopt") {
        setStatusInfo(null);
        await runRegister();
        return;
      }
      setStatusInfo(`Wallet ready — ${mutationRetryLabel(registerAction)} again.`);
      return;
    }
    setStatusInfo(null);
    setBlocker(classifyWalletBlocker(result.error));
    setError(formatAnsMutationError(result.error));
  }

  function onRegister(event: React.FormEvent) {
    event.preventDefault();
    if (cta) {
      void handleRecovery(cta.action);
      return;
    }
    void runRegister();
  }

  async function runRegister() {
    setError(null);
    setFailedError(null);
    setBlocker(null);
    setTxid(null);
    setUnconfirmed(false);
    setActor(null);
    setStatusInfo(null);
    setProgress(null);
    try {
      validateLabel(label.trim().toLowerCase());
      const canonical = canonicalizeName(`${label.trim().toLowerCase()}.arch`);
      setBusy(true);
      setStep("connect");
      const current = await refresh();
      if (current.state !== "connected") throw walletStatusError(current);
      const existing = await ansClient.fetchNameAccount(canonical);
      if (existing) throw new Error(`${canonical} is already registered`);
      const livePricing = pricing ?? (await ansClient.fetchPricingConfig());
      const payment =
        livePricing?.feesEnabled
          ? { pricing: livePricing, asset: effectiveAsset, years }
          : undefined;
      setStep("setup");
      const outcome = await submitWithWindowArch(
        (actorAddress) =>
          ansClient.buildRegister(
            decodeArchAddress(actorAddress),
            label.trim().toLowerCase(),
            payment,
            { years },
          ),
        (next) => {
          setProgress(next);
          setStep(next.phase === "account-setup" ? "setup" : "approve");
        },
        nameRegisteredTo(canonical),
      );
      setTxid(outcome.txid);
      setUnconfirmed(!outcome.confirmed);
      setActor(outcome.adopted ? outcome.actorArchAddress : null);
      setStep("complete");
      void loadBalances();
    } catch (err) {
      const kind = classifyWalletBlocker(err);
      setBlocker(kind);
      setFailedError(err);
      void refresh();
      setStep(account ? "approve" : "connect");
      setError(formatAnsMutationError(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  const mismatch = accountMismatchFromError(failedError);
  const signerMismatch = signerMismatchFromError(failedError);
  const noticeContext =
    mismatch ??
    (signerMismatch
      ? {
          pinnedShort: signerMismatch.payerShort,
          currentShort: signerMismatch.signerShort ?? "an unknown account",
          signerShort: signerMismatch.signerShort,
        }
      : undefined);
  const notice = blocker
    ? walletBlockerNotice(blocker, mutationRetryLabel(registerAction), noticeContext)
    : null;
  const errorTitle = notice?.title ?? submitFailureTitle(failedError, registerAction);
  const errorMessage =
    notice?.message ?? "The name was not registered. Review the details or try again.";
  const confirming = confirmingNotice(progress, "registration");
  const approval = registrationApprovalCopy(confirming ? null : progress, fullName);

  return (
    <section className="checkout-page">
      <nav className="breadcrumb" aria-label="Back navigation">
        <Link className="breadcrumb-link" to="/">
          ← Search
        </Link>
      </nav>

      <header className="checkout-header">
        <p className="hig-section-title">Register</p>
        <h1 className={`checkout-title${fullName ? " mono" : ""}`}>
          {fullName ?? "Register a .arch name"}
        </h1>
        <p className="checkout-subtitle">
          {feesEnabled && pricing
            ? "Annual on-chain registration on Arch with a 90-day renewal grace period. Pay with aUSD or aBTC."
            : network === "testnet"
              ? "Annual registration on Arch Testnet with a 90-day grace period. Review your name and approve in your wallet."
              : "Annual on-chain registration on Arch Mainnet."}
        </p>

        <ol className="checkout-steps" aria-label="Registration progress">
          <li className={progressStep === "connect" ? "is-current" : ""}>1. Connect</li>
          <li aria-hidden="true" className="checkout-step-sep">·</li>
          <li className={progressStep === "setup" ? "is-current" : ""}>2. Account setup</li>
          <li aria-hidden="true" className="checkout-step-sep">·</li>
          <li className={progressStep === "approve" || progressStep === "complete" ? "is-current" : ""}>
            3. Register
          </li>
        </ol>
      </header>

      {error ? null : (
        <WalletStatusNotice
          status={status}
          working={recovery.working}
          disabled={busy}
          onRun={(next) => void handleRecovery(next)}
        />
      )}

      <form className="checkout-form" onSubmit={(e) => void onRegister(e)}>
        <div className="hig-group">
          <div className="hig-form-row">
            <label className="hig-kv-label" htmlFor="label">
              Name
            </label>
            <div className="checkout-label-control">
              <div className="checkout-label-input-wrap">
                <input
                  id="label"
                  className="input mono checkout-label-input"
                  placeholder="alice"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={Boolean(label.trim()) && !fullName}
                  aria-describedby="label-help"
                />
                <span className="checkout-label-suffix mono" aria-hidden="true">.arch</span>
              </div>
              {label.trim() && !fullName ? (
                <p className="field-help record-validation" id="label-help">
                  Use letters, numbers, or single hyphens without .arch.
                </p>
              ) : (
                <p className="sr-only" id="label-help">
                  Your name will end in .arch.
                </p>
              )}
            </div>
          </div>

          <div className="hig-kv-row">
            <span className="hig-kv-label">Network</span>
            <span className="hig-kv-value">
              <span className="hig-kv-text">
                {network === "testnet" ? "Arch Testnet" : "Arch Mainnet"}
              </span>
            </span>
          </div>

          <div className="hig-kv-row checkout-payment-row">
            <span className="hig-kv-label">Duration</span>
            <div className="checkout-payment-control">
              <div className="segmented-control" role="group" aria-label="Registration duration">
                {REGISTRATION_YEAR_OPTIONS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={
                      years === option
                        ? "segmented-option is-active"
                        : "segmented-option"
                    }
                    aria-pressed={years === option}
                    onClick={() => setYears(option)}
                  >
                    {option} {option === 1 ? "yr" : "yrs"}
                  </button>
                ))}
              </div>
              {feesEnabled && pricing ? (
                <span className="checkout-balance-line mono">
                  {formatRegistrationFeeDetail(annualFee, effectiveAsset)}/yr · 90-day grace
                </span>
              ) : (
                <span className="checkout-balance-line">
                  {years} {years === 1 ? "year" : "years"} · 90-day renewal grace
                </span>
              )}
            </div>
          </div>

          {feesEnabled && pricing ? (
            <div className="hig-kv-row checkout-payment-row">
              <span className="hig-kv-label">Pay with</span>
              <div className="checkout-payment-control">
                {paymentAssets.length > 1 ? (
                  <div className="segmented-control" role="group" aria-label="Payment token">
                    {paymentAssets.map((asset) => (
                      <button
                        key={asset}
                        type="button"
                        className={
                          effectiveAsset === asset
                            ? "segmented-option is-active"
                            : "segmented-option"
                        }
                        aria-pressed={effectiveAsset === asset}
                        onClick={() => handleSelectAsset(asset)}
                      >
                        {registrationAssetLabel(asset)}
                      </button>
                    ))}
                  </div>
                ) : (
                  <span className="mono hig-kv-text">
                    {registrationAssetLabel(effectiveAsset)}
                  </span>
                )}
                {ready ? (
                  <span
                    className={`checkout-balance-line mono${insufficientBalance ? " is-short" : ""}`}
                  >
                    {balancesLoading
                      ? "Checking balance…"
                      : activeBalance !== null
                        ? `Balance: ${formatRegistrationFee(activeBalance, effectiveAsset)}`
                        : "Balance unavailable"}
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="hig-kv-row">
            <span className="hig-kv-label">Account setup</span>
            <span className="hig-kv-value">
              <span className="hig-kv-text">{approval.heading}</span>
            </span>
          </div>

          <div className="hig-kv-row checkout-total-row">
            <span className="hig-kv-label">Total</span>
            <span className="hig-kv-value">
              <span className="mono hig-kv-strong">
                {pricingLoading
                  ? "Loading price…"
                  : feesEnabled
                    ? formatRegistrationFeeDetail(activeFee, effectiveAsset)
                    : network === "testnet"
                      ? "Free (0 ARCH)"
                      : "Network fee only"}
              </span>
            </span>
          </div>
        </div>

        {feesEnabled && pricing ? (
          <FundingGuide
            pricing={pricing}
            selectedAsset={effectiveAsset}
            label={trimmedLabel}
            years={years}
            insufficient={insufficientBalance}
            alternateFundedAsset={alternateFundedAsset}
            onSelectAsset={handleSelectAsset}
            archAddress={account?.archAddress ?? null}
            refreshing={balancesLoading}
            onRefreshBalances={ready ? () => void loadBalances() : undefined}
          />
        ) : null}

        <button
          type="submit"
          className="btn btn-primary btn-full checkout-submit"
          disabled={
            busy ||
            pricingLoading ||
            recovery.working !== null ||
            status.state === "detecting" ||
            (ready && !fullName) ||
            insufficientBalance
          }
        >
          {recovery.working === "unlock"
            ? "Waiting for wallet…"
            : (busy && step === "connect") || connecting
              ? "Connecting…"
            : busy && confirming
              ? "Confirming on Arch…"
            : busy && progress
              ? `${approval.heading}…`
            : busy && step === "setup"
              ? "Checking account setup…"
            : busy && step === "approve"
              ? "Waiting for approval…"
            : cta
              ? cta.label
            : insufficientBalance
              ? `Insufficient ${registrationAssetLabel(effectiveAsset)} balance`
            : fullName
              ? `Register ${fullName}`
              : "Register name"}
        </button>

        <p className="checkout-caption">{approval.detail}</p>
      </form>

      {txid ? (
        <StatusNotice
          tone="success"
          title={unconfirmed ? "Submitted — awaiting confirmation" : "Name registered"}
          message={
            unconfirmed
              ? pendingConfirmationMessage("registration")
              : actor
                ? `Signed by ${shortArchAddress(actor)} (the active wallet account), which now owns this name.`
                : "Your registration transaction was submitted."
          }
          metadata={
            <>
              Explorer: <ExplorerLink kind="tx" value={txid} className="mono" />
            </>
          }
          action={
            fullName ? (
              <Link className="btn btn-primary btn-small" to={`/manage?name=${encodeURIComponent(fullName)}`}>
                Manage {fullName}
              </Link>
            ) : undefined
          }
        />
      ) : null}

      {confirming ? (
        <StatusNotice tone="info" title={confirming.title} message={confirming.message} />
      ) : null}
      {statusInfo && !error ? (
        <StatusNotice tone="info" title="Ready to continue" message={statusInfo} />
      ) : null}
      {error ? (
        <StatusNotice
          tone="error"
          title={errorTitle}
          message={errorMessage}
          detail={error}
          detailOpen={!notice}
          action={
            notice?.action ? (
              <WalletRecoveryActions
                action={notice.action}
                label={notice.actionLabel}
                secondaryAction={notice.secondaryAction}
                secondaryLabel={notice.secondaryActionLabel}
                working={recovery.working}
                disabled={busy}
                onRun={(next) => void handleRecovery(next)}
              />
            ) : undefined
          }
        />
      ) : null}
    </section>
  );
}
