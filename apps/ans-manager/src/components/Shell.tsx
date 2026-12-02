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
import { StatusNotice } from "./StatusNotice";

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
    (reportedAccount?.providerId === "arch-extension" ? "Arch Wallet" : null);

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
        <div className="topbar-main">
          <Link className="brand" to="/" aria-label="Arch ID home">
            <ArchLogo height={16} />
            <span className="brand-name">Arch ID</span>
          </Link>
          <nav className="nav" aria-label="ANS navigation">
            <NavLink to="/" end>Discover</NavLink>
            <NavLink to="/explore">Marketplace</NavLink>
            <NavLink to="/manage">Manage</NavLink>
            <NavLink to="/names">My names</NavLink>
          </nav>
          <div className="header-actions">
            <div className="network-switcher" role="group" aria-label="Network">
              <button
                type="button"
                className={`network-switcher-btn${network === "mainnet" ? " is-active" : ""}`}
                aria-pressed={network === "mainnet"}
                onClick={() => setActiveNetwork("mainnet")}
              >
                {network === "mainnet" ? (
                  <span
                    className={`network-dot${!registryStatus.deployed ? " is-pending" : ""}`}
                    aria-hidden="true"
                  />
                ) : null}
                Mainnet
              </button>
              <button
                type="button"
                className={`network-switcher-btn${network === "testnet" ? " is-active" : ""}`}
                aria-pressed={network === "testnet"}
                onClick={() => setActiveNetwork("testnet")}
              >
                {network === "testnet" ? (
                  <span className="network-dot" aria-hidden="true" />
                ) : null}
                Testnet
              </button>
            </div>
            {reportedAccount ? (
              <ExplorerLink
                kind="account"
                value={reportedAccount.archAddress}
                className="address-chip mono"
              >
                {providerLabel ? (
                  <span className="address-chip-provider">{providerLabel}</span>
                ) : null}
                <span className="address-chip-addr">
                  {shortArchAddress(reportedAccount.archAddress)}
                </span>
              </ExplorerLink>
            ) : !cta ? null : (
              <button
                className="btn btn-primary connect-btn"
                disabled={walletCtaDisabled(status, busy)}
                onClick={runHeaderCta}
              >
                {busy && status.state !== "awaiting_wallet" ? "Waiting for wallet…" : cta.label}
              </button>
            )}
          </div>
        </div>
      </header>
      <main className="page-content">
        {!registryStatus.deployed ? (
          <div className="mainnet-pending-banner">
            <StatusNotice
              tone="info"
              title={registryStatus.message}
              message="The Arch Mainnet .arch registry program has not been deployed yet. Switch to Testnet to browse and register test names."
              action={
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  onClick={() => setActiveNetwork("testnet")}
                >
                  Switch to Testnet
                </button>
              }
            />
          </div>
        ) : null}
        {error && !cta ? (
          <p className="wallet-error" role="alert">Wallet connection failed. {error}</p>
        ) : null}
        <Outlet />
      </main>
      <footer className="site-footer">
        <p>
          <ArchLogo height={11} />
          <span>Arch ID · {networkLabel}</span>
        </p>
        <nav aria-label="Support links">
          <a href="https://terminal.arch.network" target="_blank" rel="noreferrer">
            Terminal ↗
          </a>
          <a href="https://github.com/Arch-Network/arch-name-service" target="_blank" rel="noreferrer">
            Documentation
          </a>
          <a href={explorerBaseUrl(network)} target="_blank" rel="noreferrer">
            Network status
          </a>
        </nav>
      </footer>
    </div>
  );
}
