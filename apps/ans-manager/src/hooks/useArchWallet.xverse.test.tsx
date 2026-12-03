/**
 * Regression suite for Xverse (desktop & mobile) sessions in ANS Manager.
 *
 * Reproduces the live id.arch.network failure where Xverse Mobile connected
 * cleanly (header displayed the Arch address), then clicking Register called
 * `useArchWallet().refresh()`, which unconditionally probed `window.arch` and
 * returned `{ state: "no_extension" }` → "Arch Wallet is not available.
 * Install/enable the Chrome extension, then reload."
 */

import { useWallet, walletKitStore } from "@arch-network/wallet-connect-kit";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AnsWalletPortBridge } from "../components/WalletPicker";
import {
  __resetActiveAnsWalletPort,
  getActiveAnsWalletPort,
} from "../lib/ans-wallet-session";
import type { WalletStatus } from "../lib/wallet-status";
import { ArchWalletProvider, useArchWallet } from "./useArchWallet";

const XVERSE_WALLET = {
  address: "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr",
  pubkey: "02".padEnd(66, "a"),
  archAddress: "3UyEnv2n6xdcjrs20cac6yqjjwudpxqkedrcr7FrUdc",
  isConnected: true,
};

function resetKitMock() {
  walletKitStore.setState({
    wallet: null,
    connectionIdentity: null,
  } as never);
  (useWallet().laserEyes as { provider: string | null }).provider = null;
}

beforeEach(() => {
  delete (window as unknown as { arch?: unknown }).arch;
  __resetActiveAnsWalletPort();
  resetKitMock();
});

afterEach(() => {
  cleanup();
  __resetActiveAnsWalletPort();
  resetKitMock();
});

describe("Xverse / LaserEyes session without Arch extension", () => {
  it("refresh() returns the connected Xverse account instead of probing window.arch", async () => {
    walletKitStore.setState({
      wallet: XVERSE_WALLET,
      connectionIdentity: { providerId: "xverse" },
    } as never);

    let capturedStatus: WalletStatus | null = null;
    let capturedRefresh: (() => Promise<WalletStatus>) | null = null;

    function Probe() {
      const { status, refresh } = useArchWallet();
      capturedStatus = status;
      capturedRefresh = refresh;
      return null;
    }

    render(
      <ArchWalletProvider>
        <AnsWalletPortBridge />
        <Probe />
      </ArchWalletProvider>,
    );

    expect(capturedStatus).toEqual({
      state: "connected",
      account: {
        address: XVERSE_WALLET.address,
        publicKey: XVERSE_WALLET.pubkey,
        archAddress: XVERSE_WALLET.archAddress,
        providerId: "xverse",
        providerLabel: "Xverse",
      },
    });

    let refreshed: WalletStatus | null = null;
    await act(async () => {
      refreshed = await capturedRefresh!();
    });

    expect(refreshed).toEqual({
      state: "connected",
      account: {
        address: XVERSE_WALLET.address,
        publicKey: XVERSE_WALLET.pubkey,
        archAddress: XVERSE_WALLET.archAddress,
        providerId: "xverse",
        providerLabel: "Xverse",
      },
    });

    await waitFor(() => {
      expect(getActiveAnsWalletPort()?.providerId).toBe("xverse");
      expect(getActiveAnsWalletPort()?.archAddress).toBe(XVERSE_WALLET.archAddress);
    });
  });

  it("retains Xverse connection and active port after silent session restore (missing connectionIdentity.providerId)", async () => {
    walletKitStore.setState({
      wallet: XVERSE_WALLET,
      connectionIdentity: {},
    } as never);
    (useWallet().laserEyes as { provider: string | null }).provider = "xverse";

    let capturedRefresh: (() => Promise<WalletStatus>) | null = null;
    let capturedStatus: WalletStatus | null = null;

    function Probe() {
      const { status, refresh } = useArchWallet();
      capturedStatus = status;
      capturedRefresh = refresh;
      return null;
    }

    render(
      <ArchWalletProvider>
        <AnsWalletPortBridge />
        <Probe />
      </ArchWalletProvider>,
    );

    expect(capturedStatus).toMatchObject({
      state: "connected",
      account: {
        archAddress: XVERSE_WALLET.archAddress,
        providerId: "xverse",
        providerLabel: "Xverse",
      },
    });

    let refreshed: WalletStatus | null = null;
    await act(async () => {
      refreshed = await capturedRefresh!();
    });

    expect(refreshed).toMatchObject({
      state: "connected",
      account: {
        archAddress: XVERSE_WALLET.archAddress,
        providerId: "xverse",
      },
    });

    await waitFor(() => {
      expect(getActiveAnsWalletPort()?.providerId).toBe("xverse");
      expect(getActiveAnsWalletPort()?.archAddress).toBe(XVERSE_WALLET.archAddress);
    });
  });
});
