import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { canonicalizeName, validateLabel } from "@arch-network/ans-sdk";
import { ExplorerLink } from "../components/ExplorerLink";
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
  type SubmitProgress,
} from "../lib/ans";
import { shortArchAddress } from "../lib/arch-identity";
import { nameRegisteredTo } from "../lib/confirm-effects";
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

  const network = getActiveNetwork();
  const cta = walletStatusCta(status);
  const ready = cta === null;
  const needsWallet = status.state === "no_extension";
  const progressStep = busy || step === "complete" ? step : ready ? "approve" : "connect";
  const registerAction = MANAGE_ACTIONS.register;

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
  }, [account?.archAddress]);

  useEffect(() => {
    setError(null);
    setBlocker(null);
    setTxid(null);
    setUnconfirmed(false);
    setStatusInfo(null);
  }, [label]);

  const fullName = previewCanonical(label);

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
      setStep("setup");
      const outcome = await submitWithWindowArch(
        (actor) =>
          ansClient.buildRegister(decodeArchAddress(actor), label.trim().toLowerCase()),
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
          {network === "testnet"
            ? "Free on testnet with permanent ownership. Review your name and approve in your wallet."
            : "Permanent on-chain ownership on Arch Mainnet."}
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

          <div className="hig-kv-row">
            <span className="hig-kv-label">Duration</span>
            <span className="hig-kv-value">
              <span className="hig-kv-text">Permanent</span>
            </span>
          </div>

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
                {network === "testnet" ? "Free (0 ARCH)" : "Network fee only"}
              </span>
            </span>
          </div>
        </div>

        <button
          type="submit"
          className="btn btn-primary btn-full checkout-submit"
          disabled={
            busy ||
            recovery.working !== null ||
            needsWallet ||
            status.state === "detecting" ||
            (ready && !fullName)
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
            : needsWallet
              ? "Install Arch Wallet to register"
            : cta
              ? cta.label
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
