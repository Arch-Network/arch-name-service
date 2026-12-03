/**
 * Disconnect persistence and best-effort external provider teardown.
 *
 * Keeps an explicit user disconnect from being immediately undone by:
 *   1. Kit / LaserEyes auto-reconnect on reload (`ans:last-connected-wallet`,
 *      `defaultWallet`), or
 *   2. `useArchWallet`'s mount / focus / polling `window.arch.getAccount()`
 *      probes (including when an extension lacks `disconnect()`, fails to
 *      revoke, or is installed alongside a LaserEyes wallet like Xverse).
 */

export const WALLET_DISCONNECTED_KEY = "ans:wallet-disconnected";
export const KIT_LAST_WALLET_KEY = "ans:last-connected-wallet";
export const LASEREYES_DEFAULT_WALLET_KEY = "defaultWallet";

const PROVIDER_DISCONNECT_TIMEOUT_MS = 1_500;

function safeLocalStorage(): Storage | null {
  try {
    return typeof window !== "undefined" && window.localStorage
      ? window.localStorage
      : null;
  } catch {
    return null;
  }
}

export function isWalletDisconnected(): boolean {
  try {
    return safeLocalStorage()?.getItem(WALLET_DISCONNECTED_KEY) === "1";
  } catch {
    return false;
  }
}

export function markWalletDisconnected(): void {
  try {
    safeLocalStorage()?.setItem(WALLET_DISCONNECTED_KEY, "1");
  } catch {
    // Storage unavailable (private mode / blocked); in-memory ref still holds.
  }
}

export function clearWalletDisconnected(): void {
  try {
    safeLocalStorage()?.removeItem(WALLET_DISCONNECTED_KEY);
  } catch {
    // Ignore storage failures.
  }
}

/**
 * Remove auto-reconnect keys written by `@arch-network/wallet-connect-kit`
 * and `@omnisat/lasereyes` so a page reload stays disconnected even if a
 * provider's own `disconnect()` throws before cleanup.
 */
export function clearPersistedWalletKeys(): void {
  const storage = safeLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(KIT_LAST_WALLET_KEY);
  } catch {
    // Ignore storage failures.
  }
  try {
    storage.removeItem(LASEREYES_DEFAULT_WALLET_KEY);
  } catch {
    // Ignore storage failures.
  }
}

function withTimeout(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(done, ms);
    void promise.then(done, done);
  });
}

type XverseBitcoinProvider = {
  request?: (method: string, params: null) => Promise<unknown>;
};

type DisconnectableWindow = Window & {
  XverseProviders?: { BitcoinProvider?: XverseBitcoinProvider };
  BitcoinProvider?: XverseBitcoinProvider;
  unisat?: { disconnect?: () => Promise<unknown> | void };
  phantom?: { bitcoin?: { disconnect?: () => Promise<unknown> | void } };
};

/**
 * Best-effort provider-side permission revocation for LaserEyes wallets.
 * Never throws and never blocks past {@link PROVIDER_DISCONNECT_TIMEOUT_MS}.
 */
export async function disconnectExternalProvider(
  providerId: string | null | undefined,
): Promise<void> {
  if (typeof window === "undefined" || !providerId) return;
  const win = window as DisconnectableWindow;
  try {
    if (providerId === "xverse") {
      const provider = win.XverseProviders?.BitcoinProvider ?? win.BitcoinProvider;
      if (typeof provider?.request === "function") {
        await withTimeout(
          Promise.resolve(provider.request("wallet_disconnect", null)),
          PROVIDER_DISCONNECT_TIMEOUT_MS,
        );
      }
      return;
    }
    if (providerId === "unisat") {
      if (typeof win.unisat?.disconnect === "function") {
        await withTimeout(
          Promise.resolve(win.unisat.disconnect()),
          PROVIDER_DISCONNECT_TIMEOUT_MS,
        );
      }
      return;
    }
    if (providerId === "phantom") {
      if (typeof win.phantom?.bitcoin?.disconnect === "function") {
        await withTimeout(
          Promise.resolve(win.phantom.bitcoin.disconnect()),
          PROVIDER_DISCONNECT_TIMEOUT_MS,
        );
      }
    }
  } catch {
    // Provider disconnect is best-effort; local state & storage are already cleared.
  }
}
