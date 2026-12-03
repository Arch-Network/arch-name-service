import { useWallet, walletKitStore } from "@arch-network/wallet-connect-kit";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArchWalletProvider, useArchWallet } from "../hooks/useArchWallet";
import {
  __resetActiveAnsWalletPort,
  getActiveAnsWalletPort,
} from "../lib/ans-wallet-session";
import {
  KIT_LAST_WALLET_KEY,
  LASEREYES_DEFAULT_WALLET_KEY,
  WALLET_DISCONNECTED_KEY,
} from "../lib/wallet-disconnect";
import { __resetWalletGateway } from "../lib/wallet-gateway";
import { __resetWalletInitialization } from "../lib/wallet-initialization";
import { Shell } from "./Shell";
import { AnsWalletPortBridge, WalletPicker } from "./WalletPicker";

const ARCH_ACCOUNT = {
  address: "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr",
  publicKey: "02".padEnd(66, "a"),
  archAddress: "CyYLNe4p2v8x9k1m3n5q7r9t2w4y6z8a1b3c5d7e3rHdqN",
  kind: "turnkey",
};

const XVERSE_WALLET = {
  address: "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr",
  pubkey: "02".padEnd(66, "b"),
  archAddress: "3UyEnv2n6xdcjrs20cac6yqjjwudpxqkedrcr7FrUdc",
  isConnected: true,
};

function PickerHost() {
  const { walletPickerOpen, closeWalletPicker } = useArchWallet();
  return <WalletPicker open={walletPickerOpen} onClose={closeWalletPicker} />;
}

function renderShell() {
  return render(
    <ArchWalletProvider>
      <AnsWalletPortBridge />
      <PickerHost />
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route element={<Shell />}>
            <Route index element={<div data-testid="page-body">Home</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </ArchWalletProvider>,
  );
}

function resetKitMock() {
  walletKitStore.setState({
    wallet: null,
    connectionIdentity: null,
  } as never);
  (useWallet().laserEyes as { provider: string | null }).provider = null;
}

beforeEach(() => {
  __resetWalletGateway();
  __resetWalletInitialization();
  __resetActiveAnsWalletPort();
  resetKitMock();
  localStorage.clear();
  delete (window as unknown as { arch?: unknown }).arch;
  delete (window as unknown as { XverseProviders?: unknown }).XverseProviders;
  delete (window as unknown as { BitcoinProvider?: unknown }).BitcoinProvider;
  delete (window as unknown as { unisat?: unknown }).unisat;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  __resetWalletGateway();
  __resetWalletInitialization();
  __resetActiveAnsWalletPort();
  resetKitMock();
  localStorage.clear();
  delete (window as unknown as { arch?: unknown }).arch;
  delete (window as unknown as { XverseProviders?: unknown }).XverseProviders;
  delete (window as unknown as { BitcoinProvider?: unknown }).BitcoinProvider;
  delete (window as unknown as { unisat?: unknown }).unisat;
});

describe("WalletMenu & disconnect flow", () => {
  it("opens popover on pill click, supports copy/switch, and closes on Escape and outside click", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    (window as unknown as { arch: unknown }).arch = {
      getAccount: async () => ARCH_ACCOUNT,
      connect: async () => ARCH_ACCOUNT,
      disconnect: async () => undefined,
    };

    renderShell();

    const pill = await screen.findByRole("button", { name: /CyYLNe…3rHdqN/i });
    expect(pill.getAttribute("aria-expanded")).toBe("false");

    // Open menu
    fireEvent.click(pill);
    expect(pill.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("menu", { name: "Wallet actions" })).toBeTruthy();

    // Copy address
    const copyItem = screen.getByRole("menuitem", { name: /Copy address/i });
    await act(async () => {
      fireEvent.click(copyItem);
    });
    expect(writeText).toHaveBeenCalledWith(ARCH_ACCOUNT.archAddress);
    expect(screen.getByRole("menuitem", { name: /Copied address/i })).toBeTruthy();

    // Escape closes menu
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();

    // Re-open, then outside pointerdown closes menu
    fireEvent.click(pill);
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.pointerDown(screen.getByTestId("page-body"));
    expect(screen.queryByRole("menu")).toBeNull();

    // Re-open, then Switch wallet opens WalletPicker
    fireEvent.click(pill);
    fireEvent.click(screen.getByRole("menuitem", { name: /Switch wallet/i }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("dialog", { name: /Switch Wallet/i })).toBeTruthy();
  });

  it("disconnects Arch Wallet, clears persisted keys, and prevents auto-reconnect on polls, focus, and reload", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem(KIT_LAST_WALLET_KEY, "xverse");
    localStorage.setItem(LASEREYES_DEFAULT_WALLET_KEY, "xverse");

    const disconnectSpy = vi.fn(async () => undefined);
    // Simulate a stubborn extension whose getAccount() STILL returns an account
    // even after disconnect (e.g., older extension or transient revoke lag).
    const getAccountSpy = vi.fn(async () => ARCH_ACCOUNT);
    const connectSpy = vi.fn(async () => ARCH_ACCOUNT);

    (window as unknown as { arch: unknown }).arch = {
      getAccount: getAccountSpy,
      connect: connectSpy,
      disconnect: disconnectSpy,
    };

    const view = renderShell();

    const pill = await screen.findByRole("button", { name: /CyYLNe…3rHdqN/i });
    await waitFor(() => {
      expect(getActiveAnsWalletPort()?.archAddress).toBe(ARCH_ACCOUNT.archAddress);
    });

    fireEvent.click(pill);
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: /^Disconnect$/i }));
    });

    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(getActiveAnsWalletPort()).toBeNull();
    expect(localStorage.getItem(KIT_LAST_WALLET_KEY)).toBeNull();
    expect(localStorage.getItem(LASEREYES_DEFAULT_WALLET_KEY)).toBeNull();
    expect(localStorage.getItem(WALLET_DISCONNECTED_KEY)).toBe("1");

    // Topbar immediately shows Connect wallet instead of the connected pill.
    expect(screen.queryByRole("button", { name: /CyYLNe…3rHdqN/i })).toBeNull();
    expect(screen.getByRole("button", { name: /Connect wallet/i })).toBeTruthy();

    const callsAfterDisconnect = getAccountSpy.mock.calls.length;

    // Focus, visibilitychange, pointerdown, and timer ticks must NOT reconnect.
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pointerdown"));
      await vi.advanceTimersByTimeAsync(30_000);
    });

    expect(getAccountSpy).toHaveBeenCalledTimes(callsAfterDisconnect);
    expect(screen.getByRole("button", { name: /Connect wallet/i })).toBeTruthy();

    // Simulated page reload: unmount & remount must stay disconnected.
    view.unmount();
    renderShell();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(getAccountSpy).toHaveBeenCalledTimes(callsAfterDisconnect);
    expect(screen.queryByRole("button", { name: /CyYLNe…3rHdqN/i })).toBeNull();
    expect(screen.getByRole("button", { name: /Connect wallet/i })).toBeTruthy();

    // Explicitly clicking Connect wallet → Arch Wallet clears the latch and reconnects.
    fireEvent.click(screen.getByRole("button", { name: /Connect wallet/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Arch Wallet/i }));
    });

    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(WALLET_DISCONNECTED_KEY)).toBeNull();
    expect(await screen.findByRole("button", { name: /CyYLNe…3rHdqN/i })).toBeTruthy();
  });

  it("disconnects Xverse/LaserEyes cleanly without falling back to window.arch and tolerates provider errors", async () => {
    localStorage.setItem(KIT_LAST_WALLET_KEY, "xverse");
    localStorage.setItem(LASEREYES_DEFAULT_WALLET_KEY, "xverse");

    walletKitStore.setState({
      wallet: XVERSE_WALLET,
      connectionIdentity: { providerId: "xverse" },
    } as never);
    (useWallet().laserEyes as { provider: string | null }).provider = "xverse";

    // Xverse provider throws on wallet_disconnect — disconnect must still succeed.
    const xverseRequest = vi.fn(async () => {
      throw new Error("Unsupported method");
    });
    (window as unknown as { XverseProviders: unknown }).XverseProviders = {
      BitcoinProvider: { request: xverseRequest },
    };

    // Arch extension is ALSO installed and unlocked in the same browser.
    const archGetAccount = vi.fn(async () => ARCH_ACCOUNT);
    const archDisconnect = vi.fn(async () => {
      throw new Error("Extension busy");
    });
    (window as unknown as { arch: unknown }).arch = {
      getAccount: archGetAccount,
      connect: async () => ARCH_ACCOUNT,
      disconnect: archDisconnect,
    };

    renderShell();

    const pill = await screen.findByRole("button", { name: /Xverse.*3UyEnv/i });
    await waitFor(() => {
      expect(getActiveAnsWalletPort()?.providerId).toBe("xverse");
    });

    fireEvent.click(pill);
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: /^Disconnect$/i }));
    });

    expect(xverseRequest).toHaveBeenCalledWith("wallet_disconnect", null);
    expect(archDisconnect).toHaveBeenCalledTimes(1);
    expect(archGetAccount).not.toHaveBeenCalled();
    expect(walletKitStore.getState().wallet).toBeNull();
    expect(getActiveAnsWalletPort()).toBeNull();
    expect(localStorage.getItem(KIT_LAST_WALLET_KEY)).toBeNull();
    expect(localStorage.getItem(LASEREYES_DEFAULT_WALLET_KEY)).toBeNull();
    expect(localStorage.getItem(WALLET_DISCONNECTED_KEY)).toBe("1");

    // Must land on Connect wallet, NOT silently auto-connect Arch Wallet.
    expect(screen.getByRole("button", { name: /Connect wallet/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /CyYLNe…3rHdqN/i })).toBeNull();
  });
});
