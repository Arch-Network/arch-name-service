import { useEffect, useMemo, useRef, useState } from "react";
import {
  canonicalizeName,
  parseTaprootAddress,
  type QuoteCurrency,
} from "@arch-network/ans-sdk";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ExplorerLink } from "../components/ExplorerLink";
import { ProfileRecords } from "../components/ProfileRecords";
import { QuoteAmountSelector } from "../components/QuoteAmountSelector";
import { ResolutionSummary } from "../components/ResolutionSummary";
import { StatusNotice } from "../components/StatusNotice";
import { WalletRecoveryActions } from "../components/WalletRecoveryActions";
import { WalletStatusNotice } from "../components/WalletStatusNotice";
import { useArchWallet } from "../hooks/useArchWallet";
import { useWalletRecovery } from "../hooks/useWalletRecovery";
import {
  accountMismatchFromError,
  actingArchAddress,
  allowedListingCurrencies,
  ansClient,
  archAddressesEqual,
  confirmingNotice,
  decodeArchAddress,
  approvalNotice,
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
import {
  nameOwnedBy,
  primaryNameCleared,
  primaryNameIs,
  recordRevisionPast,
  type ConfirmEffect,
} from "../lib/confirm-effects";
import {
  invalidateNameProfile,
  loadNameProfile,
  type LoadedProfile,
} from "../lib/name-profile";
import { formatQuoteAmount } from "../lib/domain-profile";
import { parseQuoteAmount } from "../lib/quote-amount";
import {
  buildProfileRows,
  groupProfileRows,
  validateDraft,
  type ProfileRecordRow,
} from "../lib/records";
import { viewPathForName } from "../lib/register-handoff";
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

type ManagePane = "identity" | "records" | "marketplace" | "ownership";

const SETTINGS_PANES: ReadonlyArray<{ id: ManagePane; label: string }> = [
  { id: "identity", label: "Identity" },
  { id: "records", label: "Addresses & Records" },
  { id: "marketplace", label: "Marketplace" },
  { id: "ownership", label: "Ownership" },
];

export function ManageView() {
  const { status, account, refresh, connectEpoch } = useArchWallet();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const nameParam = searchParams.get("name");
  const [name, setName] = useState(nameParam ?? "");
  const [activePane, setActivePane] = useState<ManagePane>("identity");
  const [transferTo, setTransferTo] = useState("");
  const [listPrice, setListPrice] = useState("");
  const [listCurrency, setListCurrency] = useState<QuoteCurrency>("Arch");
  const [usdListingAvailable, setUsdListingAvailable] = useState(true);
  const [activeListing, setActiveListing] = useState<{
    currency: QuoteCurrency;
    price: bigint;
  } | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [profile, setProfile] = useState<LoadedProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [txid, setTxid] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocker, setBlocker] = useState<WalletBlockerKind | null>(null);
  const [failedAction, setFailedAction] = useState<string | null>(null);
  const [failedError, setFailedError] = useState<unknown>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusInfo, setStatusInfo] = useState<string | null>(null);
  const [progress, setProgress] = useState<SubmitProgress | null>(null);
  const recovery = useWalletRecovery();
  const prevAccountRef = useRef<string | null>(account?.archAddress ?? null);
  const lastRunRef = useRef<{
    action: string;
    build: (archAddress: string) => Promise<unknown> | unknown;
    confirmEffect?: ConfirmEffect;
  } | null>(null);
  const cta = walletStatusCta(status);
  const ready = cta === null;
  const busy = busyAction !== null;

  const canonicalName = useMemo(() => {
    if (!name.trim()) return null;
    try {
      return canonicalizeName(name.includes(".") ? name : `${name}.arch`);
    } catch {
      return null;
    }
  }, [name]);

  const validTransferAddress = useMemo(() => {
    if (!transferTo.trim()) return false;
    try {
      return decodeArchAddress(transferTo).length === 32;
    } catch {
      return false;
    }
  }, [transferTo]);

  useEffect(() => {
    if (nameParam != null) setName(nameParam);
  }, [nameParam]);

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
    setFailedAction(null);
    setTxid(null);
    setUnconfirmed(false);
    setStatusInfo(null);
    setDrafts({});
    setProfile(null);
    setProfileError(null);
    setActiveListing(null);
  }, [canonicalName]);

  useEffect(() => {
    if (!canonicalName) return;
    let cancelled = false;
    setProfileLoading(true);
    setProfileError(null);
    void (async () => {
      try {
        if (txid) invalidateNameProfile(canonicalName);
        const { profile: next, error: loadError } = await loadNameProfile(
          canonicalName,
          account?.archAddress ?? null,
        );
        if (cancelled) return;
        if (loadError || !next) {
          setProfile(null);
          setProfileError(loadError ?? `${canonicalName} is not registered.`);
          return;
        }
        setProfile(next);
        setDrafts((prev) => ({
          ...prev,
          "bitcoin-taproot": prev["bitcoin-taproot"] ?? next.taprootDisplay ?? "",
          ...Object.fromEntries(
            Object.entries(next.textByKey).map(([key, value]) => [
              `text:${key}`,
              prev[`text:${key}`] ?? value?.value ?? "",
            ]),
          ),
        }));
        const [listing, pricing] = await Promise.all([
          ansClient.fetchListing(canonicalName),
          ansClient.fetchPricingConfig().catch(() => null),
        ]);
        if (!cancelled) {
          setUsdListingAvailable(
            Boolean(pricing && pricing.usdtMint.some((b) => b !== 0)),
          );
          setActiveListing(
            listing
              ? { currency: listing.currency, price: listing.price }
              : null,
          );
        }
      } catch (err) {
        if (!cancelled) {
          setProfileError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setProfileLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canonicalName, account?.archAddress, txid]);

  // Connected non-owners should use the read-only view page.
  useEffect(() => {
    if (!canonicalName || profileLoading || !profile?.ownerDisplay) return;
    const viewer = account?.archAddress;
    if (!viewer) return;
    if (archAddressesEqual(profile.ownerDisplay, viewer)) return;
    navigate(viewPathForName(canonicalName), { replace: true });
  }, [
    account?.archAddress,
    canonicalName,
    navigate,
    profile,
    profileLoading,
  ]);

  const rows = useMemo(() => {
    if (!profile || !canonicalName) return [];
    return buildProfileRows({
      ownerDisplay: profile.ownerDisplay,
      primaryName: profile.primaryName,
      canonicalName,
      archOwnerRevision: profile.archOwnerRevision,
      taprootDisplay: profile.taprootDisplay,
      taprootRevision: profile.taprootRevision,
      textByKey: profile.textByKey,
    });
  }, [profile, canonicalName]);

  const groups = useMemo(() => groupProfileRows(rows), [rows]);
  const identityGroups = useMemo(
    () => groups.filter((g) => g.id === "priority"),
    [groups],
  );
  const recordGroups = useMemo(
    () => groups.filter((g) => g.id !== "priority"),
    [groups],
  );

  async function handleRecovery(action: WalletStatusAction) {
    setError(null);
    setBlocker(null);
    setTxid(null);
    const result = await recovery.run(action);
    if (result.ok) {
      const retry = lastRunRef.current;
      if (action === "adopt" && retry) {
        setStatusInfo(null);
        await run(retry.action, retry.build, retry.confirmEffect);
        return;
      }
      setStatusInfo(
        failedAction
          ? `Wallet ready — ${mutationRetryLabel(failedAction)} again.`
          : "Wallet ready — try your action again.",
      );
      return;
    }
    setStatusInfo(null);
    setBlocker(classifyWalletBlocker(result.error));
    setError(formatAnsMutationError(result.error));
  }

  async function run(
    action: string,
    build: (archAddress: string) => Promise<unknown> | unknown,
    confirmEffect?: ConfirmEffect,
  ) {
    lastRunRef.current = { action, build, confirmEffect };
    setBusyAction(action);
    setError(null);
    setBlocker(null);
    setFailedAction(null);
    setFailedError(null);
    setTxid(null);
    setUnconfirmed(false);
    setStatusInfo(null);
    setProgress(null);
    try {
      const current = await refresh();
      if (current.state !== "connected") throw walletStatusError(current);
      if (!canonicalName) throw new Error("Enter a valid .arch name.");
      const outcome = await submitWithWindowArch(
        async (actor) =>
          (await build(actor)) as ReturnType<typeof ansClient.buildSetPrimary>,
        setProgress,
        confirmEffect,
      );
      setTxid(outcome.txid);
      setUnconfirmed(!outcome.confirmed);
    } catch (err) {
      setFailedAction(action);
      setFailedError(err);
      const kind = classifyWalletBlocker(err);
      setBlocker(kind);
      void refresh();
      setError(formatAnsMutationError(err));
    } finally {
      setBusyAction(null);
      setProgress(null);
    }
  }

  function setDraft(id: string, value: string) {
    setDrafts((prev) => ({ ...prev, [id]: value }));
  }

  async function saveRow(row: ProfileRecordRow) {
    const draft = (drafts[row.id] ?? "").trim();
    const validation = validateDraft(row, draft);
    if (validation) {
      setError(validation);
      return;
    }
    let builtAgainstRevision = 0n;
    if (row.kind === "arch-owner") {
      await run(
        MANAGE_ACTIONS.setArchOwner,
        async (archAddress) => {
          const owner = decodeArchAddress(archAddress);
          const existing = await ansClient.fetchRecord(canonicalName!, "ArchOwner");
          builtAgainstRevision = existing?.revision ?? 0n;
          return ansClient.buildSetRecord(
            owner,
            canonicalName!,
            "ArchOwner",
            { kind: "ArchOwner", owner },
            builtAgainstRevision,
          );
        },
        (actor) =>
          recordRevisionPast(canonicalName!, "ArchOwner", builtAgainstRevision)(actor),
      );
      return;
    }
    if (row.kind === "bitcoin-taproot") {
      await run(
        MANAGE_ACTIONS.setTaproot,
        async (archAddress) => {
          const value = parseTaprootAddress(draft, getActiveNetwork());
          const existing = await ansClient.fetchRecord(canonicalName!, "BitcoinTaproot");
          builtAgainstRevision = existing?.revision ?? 0n;
          return ansClient.buildSetRecord(
            decodeArchAddress(archAddress),
            canonicalName!,
            "BitcoinTaproot",
            value,
            builtAgainstRevision,
          );
        },
        (actor) =>
          recordRevisionPast(canonicalName!, "BitcoinTaproot", builtAgainstRevision)(actor),
      );
      return;
    }
    if (row.kind === "text" && row.textKey) {
      const action = `Updated ${row.label} record`;
      await run(
        action,
        async (archAddress) => {
          const existing = await ansClient.fetchRecord(canonicalName!, "Text", row.textKey);
          builtAgainstRevision = existing?.revision ?? 0n;
          return ansClient.buildSetRecord(
            decodeArchAddress(archAddress),
            canonicalName!,
            "Text",
            { kind: "Text", key: row.textKey!, value: draft },
            builtAgainstRevision,
          );
        },
        (actor) =>
          recordRevisionPast(
            canonicalName!,
            "Text",
            builtAgainstRevision,
            row.textKey,
          )(actor),
      );
    }
  }

  const acting = actingArchAddress(account?.archAddress);
  const ownerMismatch =
    profile?.ownerDisplay && acting && !archAddressesEqual(profile.ownerDisplay, acting)
      ? { owner: profile.ownerDisplay, acting }
      : null;

  const listingCurrencies = useMemo(() => {
    const allowed = allowedListingCurrencies();
    return usdListingAvailable
      ? allowed
      : allowed.filter((currency) => currency !== "Usd");
  }, [usdListingAvailable]);
  const effectiveListCurrency: QuoteCurrency = listingCurrencies.includes(listCurrency)
    ? listCurrency
    : (listingCurrencies[0] ?? "Arch");

  const approval = approvalNotice(progress, "update");
  const confirming = confirmingNotice(progress, "update");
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
    ? walletBlockerNotice(blocker, mutationRetryLabel(failedAction), noticeContext)
    : null;
  const errorTitle = notice?.title ?? submitFailureTitle(failedError, failedAction);
  const errorMessage =
    notice?.message ?? "No change was made. Review the details or try again.";

  return (
    <section className="page-wide settings-page">
      <nav className="breadcrumb" aria-label="Back navigation">
        {canonicalName ? (
          <Link className="breadcrumb-link" to={viewPathForName(canonicalName)}>
            ← Back to {canonicalName}
          </Link>
        ) : (
          <Link className="breadcrumb-link" to="/names">
            ← My Names
          </Link>
        )}
      </nav>

      <header className="open-page-header">
        <div>
          <h1 className="page-title">
            {canonicalName ? (
              <>
                Manage <span className="mono">{canonicalName}</span>
              </>
            ) : (
              "Manage a name"
            )}
          </h1>
          <p className="page-subtitle">
            Configure resolution records, marketplace listings, and ownership settings.
          </p>
        </div>
      </header>

      {error ? null : (
        <WalletStatusNotice
          status={status}
          working={recovery.working}
          disabled={busy}
          onRun={(next) => void handleRecovery(next)}
        />
      )}

      <div className="settings-layout">
        <aside className="settings-sidebar" aria-label="Manage settings">
          <div className="settings-name-picker">
            <label className="hig-section-title" htmlFor="manage-name">
              Active Name
            </label>
            <input
              id="manage-name"
              className="input input-compact mono"
              placeholder="alice.arch"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
              aria-invalid={Boolean(name.trim()) && !canonicalName}
            />
            {canonicalName ? (
              <p className="settings-name-meta mono">
                {profileLoading
                  ? "Loading…"
                  : profile?.ownerDisplay
                    ? `Owner ${shortArchAddress(profile.ownerDisplay)}`
                    : "Not loaded"}
              </p>
            ) : null}
          </div>

          <nav className="settings-nav" aria-label="Settings sections">
            {SETTINGS_PANES.map((pane) => (
              <button
                key={pane.id}
                type="button"
                className={`settings-nav-item${activePane === pane.id ? " is-active" : ""}`}
                aria-current={activePane === pane.id ? "page" : undefined}
                onClick={() => setActivePane(pane.id)}
              >
                {pane.label}
              </button>
            ))}
          </nav>
        </aside>

        <div className="settings-detail">
          {profileError ? (
            <StatusNotice tone="warning" title="Name not ready" message={profileError} />
          ) : null}

          {ownerMismatch ? (
            <StatusNotice
              tone="warning"
              title="A different account owns this name"
              message={
                `${canonicalName} is owned by ${shortArchAddress(ownerMismatch.owner)}, ` +
                `but your wallet is signing as ${shortArchAddress(ownerMismatch.acting)}. ` +
                `Switch active accounts in your wallet to update this name.`
              }
            />
          ) : null}

          {!canonicalName ? (
            <div className="open-empty-state open-empty-state-left">
              <p className="open-empty-title">Select a .arch name to manage</p>
              <p className="open-empty-copy">
                Enter a name you own in the sidebar, or open one from My Names.
              </p>
              <Link className="btn btn-secondary btn-small" to="/names">
                Open My Names
              </Link>
            </div>
          ) : null}

          {canonicalName && activePane === "identity" ? (
            <div className="settings-pane-stack">
              {profile ? (
                <>
                  <ResolutionSummary rows={rows} />
                  <ProfileRecords
                    key={`${canonicalName}-identity`}
                    groups={identityGroups}
                    drafts={drafts}
                    busy={busy}
                    busyAction={busyAction}
                    ready={ready && Boolean(canonicalName)}
                    onDraftChange={setDraft}
                    onSave={(row) => void saveRow(row)}
                    onSetPrimary={() =>
                      void run(
                        MANAGE_ACTIONS.setPrimary,
                        (archAddress) =>
                          ansClient.buildSetPrimary(decodeArchAddress(archAddress), canonicalName!),
                        primaryNameIs(canonicalName!),
                      )
                    }
                    onClearPrimary={() =>
                      void run(
                        MANAGE_ACTIONS.clearPrimary,
                        (archAddress) =>
                          ansClient.buildClearPrimary(decodeArchAddress(archAddress)),
                        primaryNameCleared(),
                      )
                    }
                    onUseConnectedWallet={(row) => void saveRow(row)}
                  />
                </>
              ) : profileLoading ? (
                <p className="open-loading-text">Loading identity profile…</p>
              ) : null}
            </div>
          ) : null}

          {canonicalName && activePane === "records" ? (
            <div className="settings-pane-stack">
              {profile ? (
                <ProfileRecords
                  key={`${canonicalName}-records`}
                  groups={recordGroups}
                  drafts={drafts}
                  busy={busy}
                  busyAction={busyAction}
                  ready={ready && Boolean(canonicalName)}
                  onDraftChange={setDraft}
                  onSave={(row) => void saveRow(row)}
                  onSetPrimary={() =>
                    void run(
                      MANAGE_ACTIONS.setPrimary,
                      (archAddress) =>
                        ansClient.buildSetPrimary(decodeArchAddress(archAddress), canonicalName!),
                      primaryNameIs(canonicalName!),
                    )
                  }
                  onClearPrimary={() =>
                    void run(
                      MANAGE_ACTIONS.clearPrimary,
                      (archAddress) =>
                        ansClient.buildClearPrimary(decodeArchAddress(archAddress)),
                      primaryNameCleared(),
                    )
                  }
                  onUseConnectedWallet={(row) => void saveRow(row)}
                />
              ) : profileLoading ? (
                <p className="open-loading-text">Loading records…</p>
              ) : null}
            </div>
          ) : null}

          {canonicalName && activePane === "marketplace" ? (
            <section className="hig-section">
              <div className="hig-section-header">
                <h2 className="hig-section-title">Marketplace Listing</h2>
              </div>
              <div className="hig-group">
                {activeListing ? (
                  <>
                    <div className="hig-kv-row">
                      <span className="hig-kv-label">Status</span>
                      <span className="hig-kv-value">
                        <span className="status-dot status-dot-success" aria-hidden="true" />
                        <span className="hig-kv-text">Active listing</span>
                      </span>
                    </div>
                    <div className="hig-kv-row">
                      <span className="hig-kv-label">Asking price</span>
                      <span className="hig-kv-value">
                        <span className="mono hig-kv-strong">
                          {formatQuoteAmount(activeListing.price, activeListing.currency)}
                        </span>
                      </span>
                    </div>
                    <div className="hig-group-footer">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={busy || !ready || !canonicalName}
                        onClick={() =>
                          void run(
                            MANAGE_ACTIONS.cancelListing,
                            (archAddress) =>
                              ansClient.buildCancelListing(
                                decodeArchAddress(archAddress),
                                canonicalName!,
                              ),
                            async () => (await ansClient.fetchListing(canonicalName!)) == null,
                          )
                        }
                      >
                        {busyAction === MANAGE_ACTIONS.cancelListing
                          ? "Waiting for approval…"
                          : "Cancel listing"}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <QuoteAmountSelector
                      amount={listPrice}
                      currency={effectiveListCurrency}
                      allowedCurrencies={listingCurrencies}
                      label="Listing price"
                      onAmountChange={setListPrice}
                      onCurrencyChange={setListCurrency}
                    />
                    <div className="hig-group-footer">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={
                          busy ||
                          !ready ||
                          !canonicalName ||
                          (parseQuoteAmount(listPrice, effectiveListCurrency) ?? 0n) <= 0n
                        }
                        onClick={() => {
                          const currency = effectiveListCurrency;
                          const price = parseQuoteAmount(listPrice, currency);
                          if (price === null || price <= 0n) return;
                          void run(
                            MANAGE_ACTIONS.list,
                            (archAddress) =>
                              ansClient.buildListName(
                                decodeArchAddress(archAddress),
                                canonicalName!,
                                currency,
                                price,
                              ),
                            async () => {
                              const listing = await ansClient.fetchListing(canonicalName!);
                              return (
                                !!listing &&
                                listing.currency === currency &&
                                listing.price === price
                              );
                            },
                          );
                        }}
                      >
                        {busyAction === MANAGE_ACTIONS.list
                          ? "Waiting for approval…"
                          : "List for sale"}
                      </button>
                    </div>
                  </>
                )}
              </div>
              <p className="hig-section-caption">
                Fixed-price listings settle on-chain. While listed, transfers are locked until you cancel or the name sells.
              </p>
            </section>
          ) : null}

          {canonicalName && activePane === "ownership" ? (
            <section className="hig-section">
              <div className="hig-section-header">
                <h2 className="hig-section-title">Transfer Ownership</h2>
              </div>
              <div className="hig-group">
                <div className="hig-form-row">
                  <label className="hig-kv-label" htmlFor="transfer-owner">
                    New owner address
                  </label>
                  <div className="hig-form-control">
                    <input
                      id="transfer-owner"
                      className="input mono"
                      placeholder="Arch address (base58 or hex)"
                      value={transferTo}
                      onChange={(e) => setTransferTo(e.target.value)}
                      autoComplete="off"
                      aria-invalid={Boolean(transferTo.trim()) && !validTransferAddress}
                      aria-describedby="transfer-owner-help"
                    />
                    <p className="field-help mono" id="transfer-owner-help">
                      {transferTo.trim() && !validTransferAddress
                        ? "Enter a valid 32-byte Arch account address."
                        : transferTo || "Full destination is confirmed in your wallet before signing."}
                    </p>
                  </div>
                </div>
                <div className="hig-group-footer">
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={busy || !ready || !canonicalName || !validTransferAddress}
                    onClick={() => {
                      if (
                        !window.confirm(
                          `Transfer ${canonicalName} to ${transferTo}? This cannot be undone.`,
                        )
                      ) {
                        return;
                      }
                      void run(
                        MANAGE_ACTIONS.transfer,
                        (archAddress) =>
                          ansClient.buildTransfer(
                            decodeArchAddress(archAddress),
                            canonicalName!,
                            decodeArchAddress(transferTo),
                          ),
                        nameOwnedBy(canonicalName!, transferTo),
                      );
                    }}
                  >
                    {busyAction === MANAGE_ACTIONS.transfer
                      ? "Waiting for approval…"
                      : "Transfer ownership"}
                  </button>
                </div>
              </div>
              <p className="hig-section-caption is-danger">
                Irreversible. The recipient must republish resolution records and your existing primary-name link will stop resolving.
              </p>
            </section>
          ) : null}

          {txid ? (
            <StatusNotice
              tone="success"
              title={unconfirmed ? "Submitted — awaiting confirmation" : "Transaction submitted"}
              message={
                unconfirmed
                  ? pendingConfirmationMessage("update")
                  : "Your update has been submitted to Arch Network."
              }
              metadata={
                <>
                  Explorer: <ExplorerLink kind="tx" value={txid} className="mono" />
                </>
              }
            />
          ) : null}

          {approval ? (
            <StatusNotice tone="info" title={approval.title} message={approval.message} />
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
        </div>
      </div>
    </section>
  );
}
