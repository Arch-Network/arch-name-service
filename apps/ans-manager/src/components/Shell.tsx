import { Link, NavLink, Outlet } from "react-router-dom";
import { useEffect, useState } from "react";
import { useArchWallet } from "../hooks/useArchWallet";
import { useWalletRecovery } from "../hooks/useWalletRecovery";
import { shortArchAddress } from "../lib/arch-identity";
import { explorerBaseUrl } from "../lib/explorer";
import {
  getActiveNetwork,
  getActiveRegistryStatus,
  setActiveNetwork,
  subscribeActiveNetwork,
  type AnsNetwork,
} from "../lib/network";
import { walletCtaDisabled, walletStatusCta } from "../lib/wallet-status";
import { ArchLogo } from "./ArchLogo";
import { ExplorerLink } from "./ExplorerLink";

export function Shell() {
  const { status, reportedAccount, connecting, error, openWalletPicker } = useArchWallet();
  const recovery = useWalletRecovery();
  const [network, setNetwork] = useState<AnsNetwork>(() => getActiveNetwork());
  const registryStatus = getActiveRegistryStatus(network);
  const networkLabel = network === "mainnet" ? "Mainnet" : "Testnet";
  const cta = walletStatusCta(status);
  const busy = connecting || recovery.working !== null;
  const providerLabel =
    reportedAccount?.providerLabel ??
    (reportedAccount?.providerId === "arch-extension" ? "Arch" : null);

  useEffect(() => subscribeActiveNetwork(setNetwork), []);

  useEffect(() => {
    document.documentElement.dataset.theme = "dark";
  }, []);

  const runHeaderCta = () => {
    if (!cta) return;
    if (
      cta.action === "choose_wallet" ||
      cta.action === "connect" ||
      cta.action === "install"
    ) {
      openWalletPicker();
      return;
    }
    void recovery.run(cta.action);
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <Link className="brand" to="/" aria-label="Arch ID home">
            <ArchLogo height={16} />
            <span className="brand-name">Arch ID</span>
          </Link>

          <nav className="nav" aria-label="ANS navigation">
            <NavLink to="/" end>Search</NavLink>
            <NavLink to="/explore">Explore</NavLink>
            <NavLink to="/names">My Names</NavLink>
          </nav>

          <div className="header-actions">
            <div className="network-switcher" role="group" aria-label="Network">
              <button
                type="button"
                className={`network-switcher-btn${network === "mainnet" ? " is-active" : ""}`}
                aria-pressed={network === "mainnet"}
                onClick={() => setActiveNetwork("mainnet")}
              >
                Mainnet
              </button>
              <button
                type="button"
                className={`network-switcher-btn${network === "testnet" ? " is-active" : ""}`}
                aria-pressed={network === "testnet"}
                onClick={() => setActiveNetwork("testnet")}
              >
                Testnet
              </button>
            </div>

            {reportedAccount ? (
              <ExplorerLink
                kind="account"
                value={reportedAccount.archAddress}
                className="wallet-status-link mono"
              >
                <span className="status-dot status-dot-active" aria-hidden="true" />
                {providerLabel ? (
                  <span className="wallet-status-provider">{providerLabel}</span>
                ) : null}
                <span className="wallet-status-addr">
                  {shortArchAddress(reportedAccount.archAddress)}
                </span>
              </ExplorerLink>
            ) : !cta ? null : (
              <button
                type="button"
                className="topbar-connect-btn"
                disabled={walletCtaDisabled(status, busy)}
                onClick={runHeaderCta}
              >
                {busy && status.state !== "awaiting_wallet" ? "Waiting…" : cta.label}
              </button>
            )}
          </div>
        </div>
      </header>

      {!registryStatus.deployed ? (
        <div className="announcement-strip" role="status" aria-live="polite">
          <div className="announcement-strip-inner">
            <span className="status-dot status-dot-amber" aria-hidden="true" />
            <p className="announcement-strip-text">
              {registryStatus.message} — switch to Testnet to browse and register .arch names.
            </p>
            <button
              type="button"
              className="announcement-strip-link"
              onClick={() => setActiveNetwork("testnet")}
            >
              Switch to Testnet →
            </button>
          </div>
        </div>
      ) : null}

      <main className="page-content">
        {error && !cta ? (
          <p className="wallet-error" role="alert">
            Wallet connection failed. {error}
          </p>
        ) : null}
        <Outlet />
      </main>

      <footer className="site-footer">
        <div className="site-footer-inner">
          <p className="site-footer-brand">
            <ArchLogo height={11} />
            <span>Arch ID · {networkLabel}</span>
          </p>
          <nav aria-label="Support links">
            <a href="https://terminal.arch.network" target="_blank" rel="noreferrer">
              Terminal ↗
            </a>
            <a href="https://github.com/Arch-Network/arch-name-service" target="_blank" rel="noreferrer">
              Docs
            </a>
            <a href={explorerBaseUrl(network)} target="_blank" rel="noreferrer">
              Network status
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
