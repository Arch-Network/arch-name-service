import { useEffect, useMemo, useRef, useState } from "react";
import { AnsError } from "@arch-network/ans-sdk";
import { Link } from "react-router-dom";
import { ExplorerLink } from "../components/ExplorerLink";
import { StatusNotice } from "../components/StatusNotice";
import { WalletStatusNotice } from "../components/WalletStatusNotice";
import { useArchWallet } from "../hooks/useArchWallet";
import { useWalletRecovery } from "../hooks/useWalletRecovery";
import { ansClient } from "../lib/ans";
import { archIdentitiesEqual, shortArchAddress } from "../lib/arch-identity";
import {
  connectedAccountNames,
  firstLookupError,
  loadOwnedNames,
  otherAccountNames,
  totalNameCount,
  type AccountNames,
  type OwnedName,
  type OwnedNamesResult,
} from "../lib/owned-names";
import { statusAccount, walletStatusError } from "../lib/wallet-status";

function isAccountNotFound(error: unknown): boolean {
  if (error instanceof AnsError && error.code === "AccountNotFound") return true;
  const message = (error instanceof Error ? error.message : String(error ?? "")).toLowerCase();
  return (
    message.includes("account is not in database") ||
    message.includes("account not found") ||
    /account [0-9a-f]+ not found/.test(message)
  );
}

function recordSummary(entry: OwnedName): string {
  if (entry.recordCount === null) return "Records unavailable";
  if (entry.recordCount === 0) return "No records";
  return `${entry.recordCount} record${entry.recordCount === 1 ? "" : "s"}`;
}

function OwnedNameList({ names, primary }: { names: OwnedName[]; primary: string | null }) {
  return (
    <ul className="hig-list" aria-label="Owned names">
      {names.map((entry) => (
        <li key={entry.name} className="hig-list-item">
          <Link
            className="owned-name-row"
            to={`/manage?name=${encodeURIComponent(entry.name)}`}
          >
            <span className="owned-name-left">
              <span className="owned-name-title mono">{entry.name}</span>
              {entry.name === primary ? (
                <span className="owned-primary-tag">Primary</span>
              ) : null}
            </span>
            <span className="owned-name-meta">{recordSummary(entry)}</span>
            <span className="owned-name-trailing">
              <span className="owned-manage-label">Manage</span>
              <span className="row-chevron" aria-hidden="true">›</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function OtherAccountNames({ account }: { account: AccountNames }) {
  const label = shortArchAddress(account.archAddress);
  return (
    <section className="hig-section">
      <div className="hig-section-header">
        <h2 className="hig-section-title">Other Wallet Account · {label}</h2>
        <span className="hig-section-meta mono">
          {account.names.length} {account.names.length === 1 ? "name" : "names"}
        </span>
      </div>
      <div className="hig-group">
        <OwnedNameList names={account.names} primary={account.primary} />
      </div>
      <p className="hig-section-caption">
        Owned by{" "}
        <ExplorerLink kind="account" value={account.archAddress} className="mono" />. Switch
        to this account in Arch Wallet to modify these names.
      </p>
    </section>
  );
}

export function MyNamesView() {
  const { status, reportedAccount, refresh, openWalletPicker } = useArchWallet();
  const recovery = useWalletRecovery();
  const [result, setResult] = useState<OwnedNamesResult | null>(null);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const autoLoadedAccount = useRef<string | null>(null);
  const canRead = reportedAccount !== null;

  async function load() {
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const current = await refresh();
      const account = statusAccount(current);
      if (!account) throw walletStatusError(current);
      setResult(await loadOwnedNames(ansClient, account.archAddress));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!reportedAccount) {
      autoLoadedAccount.current = null;
      setResult(null);
      setError(null);
      setFilter("");
      return;
    }
    if (
      autoLoadedAccount.current &&
      archIdentitiesEqual(autoLoadedAccount.current, reportedAccount.archAddress)
    ) {
      return;
    }
    autoLoadedAccount.current = reportedAccount.archAddress;
    void load();
  }, [reportedAccount]);

  const lookupError = result ? firstLookupError(result) : null;
  const shownError = error ?? lookupError;
  const errorMessage =
    shownError instanceof Error ? shownError.message : shownError ? String(shownError) : null;
  const missingAccount = isAccountNotFound(shownError);
  const connected = result ? connectedAccountNames(result) : null;
  const others = result ? otherAccountNames(result) : [];
  const connectedNames = connected?.names ?? [];
  const filteredNames = useMemo(
    () =>
      connectedNames.filter((entry) =>
        entry.name.toLowerCase().includes(filter.trim().toLowerCase()),
      ),
    [filter, connectedNames],
  );

  return (
    <section className="page-medium my-names-page">
      <header className="open-page-header">
        <div>
          <div className="page-title-row">
            <h1 className="page-title">My Names</h1>
            {result && !connected?.error ? (
              <span className="page-title-count mono">
                {connectedNames.length}
              </span>
            ) : null}
          </div>
          <p className="page-subtitle">
            Your .arch identities, verified directly against on-chain state.
          </p>
        </div>

        <div className="open-header-actions">
          {canRead ? (
            <button
              type="button"
              className="btn btn-secondary btn-small"
              disabled={loading}
              onClick={() => void load()}
            >
              {loading ? "Refreshing…" : "Refresh"}
            </button>
          ) : null}
          <Link
            className={`btn ${canRead ? "btn-primary" : "btn-secondary"} btn-small`}
            to="/register"
          >
            Register a name
          </Link>
        </div>
      </header>

      {canRead ? (
        <WalletStatusNotice
          status={status}
          working={recovery.working}
          disabled={loading}
          onRun={(next) => void recovery.run(next)}
        />
      ) : null}

      {errorMessage ? (
        <StatusNotice
          tone={missingAccount ? "warning" : "error"}
          title={missingAccount ? "Account not initialized" : "Names could not be loaded"}
          message={
            missingAccount
              ? "This wallet does not have an initialized Arch account on testnet yet."
              : "The ownership lookup failed, so this page cannot verify which names you own. Try again."
          }
          detail={errorMessage}
          action={
            canRead ? (
              <button
                type="button"
                className="btn btn-secondary btn-small"
                disabled={loading}
                onClick={() => void load()}
              >
                {loading ? "Retrying…" : "Try again"}
              </button>
            ) : undefined
          }
        />
      ) : null}

      {!canRead ? (
        <div className="open-empty-state">
          <svg
            className="open-empty-icon"
            viewBox="0 0 32 32"
            width="32"
            height="32"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="4" y="8" width="24" height="17" rx="3.5" />
            <path d="M21 16.5h7" />
            <circle cx="21" cy="16.5" r="1.5" />
          </svg>
          <h2 className="open-empty-title">Connect a wallet to view your names</h2>
          <p className="open-empty-copy">
            Your registered .arch identities and primary reverse-lookup name will appear here.
          </p>
          <button type="button" className="btn btn-primary" onClick={openWalletPicker}>
            Connect Wallet
          </button>
        </div>
      ) : loading ? (
        <div className="open-empty-state" role="status" aria-live="polite">
          <p className="open-empty-title">Loading your names…</p>
          <p className="open-empty-copy">Verifying ownership against Arch Network.</p>
        </div>
      ) : result ? (
        <div className="my-names-sections">
          <section className="hig-section">
            <div className="hig-section-header">
              <h2 className="hig-section-title">Primary Identity</h2>
              {connected?.primary ? (
                <Link
                  className="inline-link"
                  to={`/manage?name=${encodeURIComponent(connected.primary)}`}
                >
                  Configure →
                </Link>
              ) : null}
            </div>
            <div className="hig-group">
              <div className="hig-kv-row">
                <span className="hig-kv-label">Reverse lookup</span>
                <span className="hig-kv-value">
                  <span className={connected?.primary ? "mono hig-kv-strong" : "record-empty"}>
                    {connected?.primary ?? "Not set"}
                  </span>
                </span>
              </div>
              <div className="hig-kv-row">
                <span className="hig-kv-label">Connected account</span>
                <span className="hig-kv-value">
                  {connected?.archAddress ? (
                    <ExplorerLink
                      kind="account"
                      value={connected.archAddress}
                      truncate={{ head: 8, tail: 6 }}
                      className="record-value-link mono"
                    />
                  ) : (
                    <span className="record-empty">—</span>
                  )}
                </span>
              </div>
            </div>
          </section>

          <section className="hig-section">
            <div className="hig-section-header">
              <h2 className="hig-section-title">Owned Names</h2>
              {connectedNames.length > 1 ? (
                <input
                  id="names-filter"
                  className="input input-compact names-inline-filter"
                  type="search"
                  placeholder="Filter names"
                  aria-label="Filter names"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                />
              ) : (
                <span className="hig-section-meta mono">
                  {connected?.error
                    ? "?"
                    : `${connectedNames.length} ${connectedNames.length === 1 ? "name" : "names"}`}
                </span>
              )}
            </div>

            {connected?.error ? (
              <div className="hig-group">
                <p className="hig-empty-row">
                  Ownership for {shortArchAddress(connected.archAddress)} could not be verified.
                </p>
              </div>
            ) : connectedNames.length > 0 ? (
              <div className="hig-group">
                {filteredNames.length > 0 ? (
                  <OwnedNameList names={filteredNames} primary={connected?.primary ?? null} />
                ) : (
                  <p className="hig-empty-row">No names match “{filter}”.</p>
                )}
              </div>
            ) : (
              <div className="open-empty-state">
                <p className="open-empty-title">
                  No names on {shortArchAddress(connected?.archAddress)}
                </p>
                <p className="open-empty-copy">
                  {others.length > 0
                    ? "Your currently connected account owns no names. Names held by other accounts in this wallet appear below."
                    : "Claim your first .arch identity to map addresses and profile records."}
                </p>
                <Link className="btn btn-primary btn-small" to="/">
                  Search for a name
                </Link>
              </div>
            )}
          </section>

          {others.map((other) => (
            <OtherAccountNames key={other.archAddress} account={other} />
          ))}

          {others.length > 0 ? (
            <p className="hig-section-caption">
              {totalNameCount(result)} names total across {result.accounts.length} accounts
              reported by this wallet.
            </p>
          ) : null}
        </div>
      ) : (
        <div className="open-empty-state">
          <p className="open-empty-title">Load your names</p>
          <p className="open-empty-copy">
            Verify ownership on-chain for your connected Arch wallet.
          </p>
          <button type="button" className="btn btn-primary" onClick={() => void load()}>
            Load names
          </button>
        </div>
      )}
    </section>
  );
}
