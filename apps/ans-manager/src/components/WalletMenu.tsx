import { useEffect, useId, useRef, useState } from "react";
import { useArchWallet } from "../hooks/useArchWallet";
import { providerLabelFor } from "../lib/ans-wallet-port";
import { shortArchAddress } from "../lib/arch-identity";
import { explorerUrl } from "../lib/explorer";
import type { AnsNetwork } from "../lib/network";
import type { ConnectedAccount } from "../lib/wallet-status";

type WalletMenuProps = {
  account: ConnectedAccount;
  network: AnsNetwork;
  unsupported?: boolean;
};

export function WalletMenu({ account, network, unsupported = false }: WalletMenuProps) {
  const { disconnect, disconnecting, openWalletPicker } = useArchWallet();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const menuId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  const pillProviderLabel =
    account.providerLabel ??
    (account.providerId === "arch-extension" ? "Arch" : null);
  const menuProviderLabel =
    account.providerLabel ??
    providerLabelFor(account.providerId ?? "arch-extension");
  const accountExplorerHref = explorerUrl({
    kind: "account",
    value: account.archAddress,
    network,
  });

  // Reset copy state & close menu if account changes.
  useEffect(() => {
    setOpen(false);
    setCopied(false);
  }, [account.archAddress]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(account.archAddress);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1_400);
    } catch {
      // Clipboard API unavailable or denied.
    }
  };

  const handleSwitchWallet = () => {
    setOpen(false);
    openWalletPicker();
  };

  const handleDisconnect = () => {
    setOpen(false);
    void disconnect();
  };

  return (
    <div className="wallet-menu" ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`wallet-status-btn mono${open ? " is-open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={account.archAddress}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span
          className={`status-dot ${unsupported ? "status-dot-amber" : "status-dot-active"}`}
          aria-hidden="true"
        />
        {pillProviderLabel ? (
          <span className="wallet-status-provider">{pillProviderLabel}</span>
        ) : null}
        <span className="wallet-status-addr">
          {shortArchAddress(account.archAddress)}
        </span>
        <svg
          className="wallet-status-chevron"
          viewBox="0 0 12 12"
          width="11"
          height="11"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3 4.5 6 7.5 9 4.5" />
        </svg>
      </button>

      {open ? (
        <div
          id={menuId}
          className="wallet-menu-popover"
          role="menu"
          aria-label="Wallet actions"
        >
          <div className="wallet-menu-header">
            <div className="wallet-menu-provider-row">
              <span className="wallet-menu-provider">{menuProviderLabel}</span>
              <span
                className={`wallet-menu-state${unsupported ? " is-warning" : ""}`}
              >
                <span
                  className={`status-dot ${unsupported ? "status-dot-amber" : "status-dot-success"}`}
                  aria-hidden="true"
                />
                {unsupported ? "Watch-only" : "Connected"}
              </span>
            </div>
            <p className="wallet-menu-address mono" title={account.archAddress}>
              {account.archAddress}
            </p>
          </div>

          <div className="wallet-menu-group">
            <button
              type="button"
              role="menuitem"
              className={`wallet-menu-item${copied ? " is-copied" : ""}`}
              onClick={() => void handleCopy()}
            >
              {copied ? (
                <svg
                  viewBox="0 0 16 16"
                  width="14"
                  height="14"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                </svg>
              ) : (
                <svg
                  viewBox="0 0 16 16"
                  width="14"
                  height="14"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" />
                  <path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
                </svg>
              )}
              <span>{copied ? "Copied address" : "Copy address"}</span>
            </button>

            <a
              role="menuitem"
              className="wallet-menu-item"
              href={accountExplorerHref}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setOpen(false)}
            >
              <svg
                viewBox="0 0 16 16"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M6.5 3.5H4a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9.5" />
                <path d="M9.5 2.5h4v4" />
                <path d="M13.5 2.5 7.5 8.5" />
              </svg>
              <span>View on Explorer</span>
            </a>

            <button
              type="button"
              role="menuitem"
              className="wallet-menu-item"
              onClick={handleSwitchWallet}
            >
              <svg
                viewBox="0 0 16 16"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M2.5 5.5h11l-2.5-2.5" />
                <path d="M13.5 10.5h-11L5 13" />
              </svg>
              <span>Switch wallet</span>
            </button>
          </div>

          <div className="wallet-menu-divider" role="separator" />

          <div className="wallet-menu-group">
            <button
              type="button"
              role="menuitem"
              className="wallet-menu-item wallet-menu-item-danger"
              disabled={disconnecting}
              onClick={handleDisconnect}
            >
              <svg
                viewBox="0 0 16 16"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M6.5 2.5H4A1.5 1.5 0 0 0 2.5 4v8A1.5 1.5 0 0 0 4 13.5h2.5" />
                <path d="M10.5 11 13.5 8 10.5 5" />
                <path d="M13.5 8H6" />
              </svg>
              <span>{disconnecting ? "Disconnecting…" : "Disconnect"}</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
