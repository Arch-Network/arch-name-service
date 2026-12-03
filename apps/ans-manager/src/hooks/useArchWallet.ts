import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  selectConnectionIdentity,
  useWallet,
  walletKitStore,
} from "@arch-network/wallet-connect-kit";
import { useStore } from "zustand";
import {
  providerLabelFor,
  resolveKitLaserEyesProviderId,
} from "../lib/ans-wallet-port";
import { setActiveAnsWalletPort } from "../lib/ans-wallet-session";
import {
  clearPersistedWalletKeys,
  clearWalletDisconnected,
  disconnectExternalProvider,
  isWalletDisconnected,
  markWalletDisconnected,
} from "../lib/wallet-disconnect";
import {
  hasArchProvider,
  isCurrentWalletPrompt,
  walletRequest,
} from "../lib/wallet-gateway";
import {
  probeWalletStatus,
  REPROMPT_AFTER_MS,
  startWalletConnect,
  statusAccount,
  walletStatusError,
  type ConnectedAccount,
  type WalletPromptIntent,
  type WalletStatus,
} from "../lib/wallet-status";
import {
  isBlockedWalletStatus,
  nextPollDelay,
  sameWalletStatus,
  shouldAdoptProbe,
  WALLET_POLL_ATTEMPTS,
} from "../lib/wallet-watch";

export type { ConnectedAccount };

/** How long to wait for the extension to inject its provider, at 250ms. */
const DETECT_ATTEMPTS = 40;

type ArchWalletContextValue = {
  /** Effective wallet state (Arch extension or kit LaserEyes). */
  status: WalletStatus;
  /** Set only while a usable, signable account is connected. */
  account: ConnectedAccount | null;
  /** Reported account — safe to display. */
  reportedAccount: ConnectedAccount | null;
  available: boolean;
  detecting: boolean;
  /** Opens the Arch Wallet approval window. `intent` only changes the copy. */
  connect: (intent?: WalletPromptIntent) => Promise<ConnectedAccount>;
  /** Clears the active wallet session (Arch extension + kit/LaserEyes) and suppresses auto-reconnect. */
  disconnect: () => Promise<void>;
  /** Opens the multi-wallet picker (Arch + LaserEyes). */
  openWalletPicker: () => void;
  closeWalletPicker: () => void;
  walletPickerOpen: boolean;
  connecting: boolean;
  disconnecting: boolean;
  error: string | null;
  refresh: () => Promise<WalletStatus>;
  /** Increments when the user starts Connect / reconnect so views can clear stale notices. */
  connectEpoch: number;
  bumpConnectEpoch: () => void;
};

const ArchWalletContext = createContext<ArchWalletContextValue | null>(null);

function kitLaserEyesAccount(
  kitWallet: { address: string; pubkey: string; archAddress: string; isConnected: boolean } | null,
  connectionProviderId: string | null | undefined,
  laserEyesProvider: string | null | undefined,
): ConnectedAccount | null {
  if (!kitWallet?.isConnected) return null;
  const providerId = resolveKitLaserEyesProviderId(
    connectionProviderId,
    laserEyesProvider,
  );
  if (!providerId) return null;
  return {
    address: kitWallet.address,
    publicKey: kitWallet.pubkey,
    archAddress: kitWallet.archAddress,
    providerId,
    providerLabel: providerLabelFor(providerId),
  };
}

/**
 * Holds the wallet status and keeps it honest.
 *
 * Kit LaserEyes sessions (Xverse / UniSat / …) override the Arch extension
 * probe when connected — fee payer identity comes from the kit store.
 */
export function ArchWalletProvider({ children }: { children: ReactNode }) {
  const [userDisconnected, setUserDisconnected] = useState<boolean>(() =>
    isWalletDisconnected(),
  );
  const userDisconnectedRef = useRef<boolean>(userDisconnected);
  userDisconnectedRef.current = userDisconnected;

  const [archStatus, setArchStatus] = useState<WalletStatus>(() =>
    isWalletDisconnected()
      ? hasArchProvider()
        ? { state: "not_connected" }
        : { state: "no_extension" }
      : { state: "detecting" },
  );
  const archStatusRef = useRef<WalletStatus>(archStatus);
  archStatusRef.current = archStatus;

  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [connectEpoch, setConnectEpoch] = useState(0);
  const [walletPickerOpen, setWalletPickerOpen] = useState(false);
  const mountedRef = useRef(true);

  const { wallet: kitWallet, laserEyes, handleDisconnect } = useWallet();
  const laserEyesRef = useRef(laserEyes);
  laserEyesRef.current = laserEyes;
  const handleDisconnectRef = useRef(handleDisconnect);
  handleDisconnectRef.current = handleDisconnect;
  const connectionIdentity = useStore(walletKitStore, selectConnectionIdentity);
  const kitAccount = useMemo(
    () =>
      kitLaserEyesAccount(
        kitWallet,
        connectionIdentity?.providerId,
        laserEyes?.provider,
      ),
    [kitWallet, connectionIdentity, laserEyes?.provider],
  );
  const kitAccountRef = useRef<ConnectedAccount | null>(kitAccount);
  kitAccountRef.current = kitAccount;

  const status: WalletStatus = kitAccount
    ? { state: "connected", account: kitAccount }
    : archStatus;

  useEffect(() => {
    if (!kitAccount) return;
    if (userDisconnectedRef.current) {
      userDisconnectedRef.current = false;
      setUserDisconnected(false);
      clearWalletDisconnected();
    }
  }, [kitAccount]);

  const bumpConnectEpoch = useCallback(() => {
    setConnectEpoch((n) => n + 1);
  }, []);

  const openWalletPicker = useCallback(() => {
    bumpConnectEpoch();
    setError(null);
    setWalletPickerOpen(true);
  }, [bumpConnectEpoch]);

  const closeWalletPicker = useCallback(() => {
    setWalletPickerOpen(false);
  }, []);

  const refresh = useCallback(async (): Promise<WalletStatus> => {
    // LaserEyes / kit wallets (Xverse, UniSat, Leather, Phantom) own the active
    // session directly — never fall through to `probeWalletStatus()`, which only
    // inspects `window.arch` and throws "Arch Wallet is not available" on mobile
    // or any browser without the Arch Chrome extension.
    if (kitAccountRef.current) {
      return { state: "connected", account: kitAccountRef.current };
    }
    if (userDisconnectedRef.current) {
      const next: WalletStatus = hasArchProvider()
        ? { state: "not_connected" }
        : { state: "no_extension" };
      if (mountedRef.current) {
        setArchStatus((current) => (sameWalletStatus(current, next) ? current : next));
      }
      return next;
    }
    const next = await probeWalletStatus();
    if (!mountedRef.current) return next;
    // User explicitly disconnected while `probeWalletStatus()` was in flight.
    if (userDisconnectedRef.current) {
      return hasArchProvider() ? { state: "not_connected" } : { state: "no_extension" };
    }
    setArchStatus((current) => {
      if (!shouldAdoptProbe(current, next)) return current;
      return sameWalletStatus(current, next) ? current : next;
    });
    return next;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (kitAccount) return;
    if (userDisconnected) {
      const syncDisconnected = () => {
        if (!mountedRef.current) return;
        const next: WalletStatus = hasArchProvider()
          ? { state: "not_connected" }
          : { state: "no_extension" };
        setArchStatus((current) => (sameWalletStatus(current, next) ? current : next));
      };
      syncDisconnected();
      window.addEventListener("arch-wallet#initialized", syncDisconnected);
      return () => {
        window.removeEventListener("arch-wallet#initialized", syncDisconnected);
      };
    }
    let attempts = 0;
    const probeIfPresent = () => {
      if (!hasArchProvider()) return false;
      void refresh();
      return true;
    };

    probeIfPresent();
    window.addEventListener("arch-wallet#initialized", probeIfPresent);

    const timer = window.setInterval(() => {
      attempts += 1;
      if (probeIfPresent() || attempts >= DETECT_ATTEMPTS) {
        window.clearInterval(timer);
        if (!hasArchProvider() && mountedRef.current) setArchStatus({ state: "no_extension" });
      }
    }, 250);

    return () => {
      window.removeEventListener("arch-wallet#initialized", probeIfPresent);
      window.clearInterval(timer);
    };
  }, [refresh, kitAccount, userDisconnected]);

  useEffect(() => {
    if (kitAccount || userDisconnected) return;
    const revalidate = () => {
      if (!hasArchProvider()) return;
      void refresh();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") revalidate();
    };
    window.addEventListener("focus", revalidate);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", revalidate);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refresh, kitAccount, userDisconnected]);

  const blocked = !kitAccount && !userDisconnected && isBlockedWalletStatus(archStatus);
  useEffect(() => {
    if (!blocked) return;
    let attempt = 0;
    let timer = 0;
    let disposed = false;

    const clear = () => {
      if (timer) window.clearTimeout(timer);
      timer = 0;
    };

    const schedule = () => {
      clear();
      if (disposed || attempt >= WALLET_POLL_ATTEMPTS) return;
      if (document.visibilityState === "hidden") return;
      timer = window.setTimeout(run, nextPollDelay(attempt));
    };

    const run = () => {
      timer = 0;
      attempt += 1;
      void refresh().finally(schedule);
    };

    const restart = () => {
      attempt = 0;
      schedule();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") restart();
      else clear();
    };

    window.addEventListener("focus", restart);
    window.addEventListener("pointerdown", restart, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    schedule();

    return () => {
      disposed = true;
      clear();
      window.removeEventListener("focus", restart);
      window.removeEventListener("pointerdown", restart);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [blocked, refresh]);

  const connect = useCallback(
    async (intent: WalletPromptIntent = "connect") => {
      userDisconnectedRef.current = false;
      setUserDisconnected(false);
      clearWalletDisconnected();
      bumpConnectEpoch();
      setError(null);
      const prompt = startWalletConnect(intent);
      setConnecting(true);
      setArchStatus({ state: "awaiting_wallet", intent, canReprompt: false });

      const offerReprompt = window.setTimeout(() => {
        if (!mountedRef.current || !isCurrentWalletPrompt(prompt.id)) return;
        if (userDisconnectedRef.current) return;
        setArchStatus((current) =>
          current.state === "awaiting_wallet" && !current.canReprompt
            ? { ...current, canReprompt: true }
            : current,
        );
      }, REPROMPT_AFTER_MS);

      try {
        let next = await prompt.result;
        if (!isCurrentWalletPrompt(prompt.id)) {
          throw new Error("A newer Arch Wallet request replaced this one.");
        }
        if (userDisconnectedRef.current) {
          throw walletStatusError({ state: "not_connected" });
        }
        if (next.state !== "connected") {
          const probed = await probeWalletStatus();
          if (probed.state === "connected" || probed.state === "unsupported_account") {
            next = probed;
          }
        }
        if (userDisconnectedRef.current) {
          throw walletStatusError({ state: "not_connected" });
        }
        if (mountedRef.current && isCurrentWalletPrompt(prompt.id)) setArchStatus(next);
        if (next.state !== "connected") throw walletStatusError(next);
        setWalletPickerOpen(false);
        return {
          ...next.account,
          providerId: "arch-extension",
          providerLabel: "Arch Wallet",
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (mountedRef.current && !userDisconnectedRef.current) setError(message);
        throw err;
      } finally {
        window.clearTimeout(offerReprompt);
        if (mountedRef.current && isCurrentWalletPrompt(prompt.id)) setConnecting(false);
      }
    },
    [bumpConnectEpoch],
  );

  const disconnect = useCallback(async () => {
    const activeProviderId =
      kitAccountRef.current?.providerId ??
      laserEyesRef.current?.provider ??
      statusAccount(archStatusRef.current)?.providerId ??
      null;

    // Latch explicit disconnect synchronously before tearing down provider / kit
    // state so no mount/focus/poll effect or page reload immediately reconnects.
    userDisconnectedRef.current = true;
    setUserDisconnected(true);
    markWalletDisconnected();
    clearPersistedWalletKeys();
    setActiveAnsWalletPort(null);
    bumpConnectEpoch();
    setError(null);
    setConnecting(false);
    setWalletPickerOpen(false);
    setArchStatus(
      hasArchProvider() ? { state: "not_connected" } : { state: "no_extension" },
    );

    setDisconnecting(true);
    try {
      let kitDisconnectThrew = false;
      try {
        handleDisconnectRef.current();
      } catch {
        kitDisconnectThrew = true;
      }

      if (kitDisconnectThrew) {
        try {
          laserEyesRef.current?.disconnect?.();
        } catch {
          // Best-effort fallback when kit handleDisconnect threw early.
        }
      }

      try {
        const kitState = walletKitStore.getState() as {
          wallet?: unknown;
          connectionIdentity?: unknown;
          setWallet?: (w: null) => void;
          setConnectionIdentity?: (id: null) => void;
        };
        if (kitState.wallet) kitState.setWallet?.(null);
        if (kitState.connectionIdentity) kitState.setConnectionIdentity?.(null);
      } catch {
        // Ignore store fallback errors.
      }

      // Re-clear persisted auto-reconnect keys after kit/LaserEyes teardown.
      clearPersistedWalletKeys();

      const tasks: Promise<unknown>[] = [disconnectExternalProvider(activeProviderId)];
      if (hasArchProvider() && typeof window.arch?.disconnect === "function") {
        tasks.push(
          new Promise<void>((resolve) => {
            let settled = false;
            const done = () => {
              if (settled) return;
              settled = true;
              window.clearTimeout(timer);
              resolve();
            };
            const timer = window.setTimeout(done, 1_500);
            void walletRequest("disconnect", async () => {
              try {
                await window.arch?.disconnect?.();
              } catch {
                // Disconnecting an already-disconnected extension is fine.
              }
            }).then(done, done);
          }),
        );
      }
      await Promise.allSettled(tasks);
    } finally {
      if (mountedRef.current) setDisconnecting(false);
    }
  }, [bumpConnectEpoch]);

  const value = useMemo<ArchWalletContextValue>(
    () => ({
      status,
      account: status.state === "connected" ? status.account : null,
      reportedAccount: statusAccount(status),
      available:
        Boolean(kitAccount) ||
        (status.state !== "detecting" && status.state !== "no_extension"),
      detecting: !kitAccount && status.state === "detecting",
      connect,
      disconnect,
      openWalletPicker,
      closeWalletPicker,
      walletPickerOpen,
      connecting,
      disconnecting,
      error,
      refresh,
      connectEpoch,
      bumpConnectEpoch,
    }),
    [
      status,
      kitAccount,
      connect,
      disconnect,
      openWalletPicker,
      closeWalletPicker,
      walletPickerOpen,
      connecting,
      disconnecting,
      error,
      refresh,
      connectEpoch,
      bumpConnectEpoch,
    ],
  );

  return createElement(ArchWalletContext.Provider, { value }, children);
}

export function useArchWallet(): ArchWalletContextValue {
  const ctx = useContext(ArchWalletContext);
  if (!ctx) {
    throw new Error("useArchWallet must be used within ArchWalletProvider");
  }
  return ctx;
}
