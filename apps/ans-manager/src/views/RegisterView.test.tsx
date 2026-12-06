import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_GRACE_PERIOD_SECS,
  initializedHeader,
  PRICING_CONFIG_DISCRIMINATOR,
  PRICING_STATE_VERSION_V2,
  type PricingConfig,
} from "@arch-network/ans-sdk";

const MOCK_ACCOUNT = {
  address: "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr",
  publicKey: "02".padEnd(66, "a"),
  archAddress: "4mPNDm3X31pY4HhqgWRM3qhihWSnyomft1WBPRFkBU5e",
  kind: "turnkey" as const,
};

const fetchPricingConfigMock = vi.fn<() => Promise<PricingConfig | null>>();
const fetchBalancesMock = vi.fn();

vi.mock("../hooks/useArchWallet", () => ({
  useArchWallet: () => ({
    status: { state: "connected", account: MOCK_ACCOUNT },
    account: MOCK_ACCOUNT,
    reportedAccount: MOCK_ACCOUNT,
    available: true,
    detecting: false,
    connecting: false,
    disconnecting: false,
    error: null,
    refresh: vi.fn().mockResolvedValue({ state: "connected", account: MOCK_ACCOUNT }),
    connect: vi.fn(),
    disconnect: vi.fn(),
    openWalletPicker: vi.fn(),
    closeWalletPicker: vi.fn(),
    walletPickerOpen: false,
    connectEpoch: 0,
    bumpConnectEpoch: vi.fn(),
  }),
}));

vi.mock("../hooks/useWalletRecovery", () => ({
  useWalletRecovery: () => ({ working: null, run: vi.fn() }),
}));

vi.mock("../lib/ans", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/ans")>();
  return {
    ...actual,
    ansClient: {
      ...actual.ansClient,
      fetchPricingConfig: () => fetchPricingConfigMock(),
    },
  };
});

vi.mock("../lib/registration-pricing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/registration-pricing")>();
  return {
    ...actual,
    fetchRegistrationTokenBalances: (...args: unknown[]) => fetchBalancesMock(...args),
  };
});

import { RegisterView } from "./RegisterView";

function makePricing(overrides: Partial<PricingConfig> = {}): PricingConfig {
  return {
    header: initializedHeader(PRICING_CONFIG_DISCRIMINATOR, PRICING_STATE_VERSION_V2),
    networkId: 1,
    usdtMint: new Uint8Array(32).fill(0x11),
    usdtTreasuryAta: new Uint8Array(32).fill(0x12),
    usdtFee: 3_500_000n,
    abtcMint: new Uint8Array(32).fill(0x21),
    abtcTreasuryAta: new Uint8Array(32).fill(0x22),
    abtcFee: 5_000n,
    feesEnabled: true,
    usdtFee4: 25_000_000n,
    usdtFee3: 75_000_000n,
    usdtFee2: 250_000_000n,
    usdtFee1: 500_000_000n,
    abtcFee4: 35_000n,
    abtcFee3: 107_000n,
    abtcFee2: 357_000n,
    abtcFee1: 714_000n,
    gracePeriodSecs: DEFAULT_GRACE_PERIOD_SECS,
    ...overrides,
  };
}

function renderRegister(label = "alice") {
  return render(
    <MemoryRouter initialEntries={[`/register?label=${label}`]}>
      <Routes>
        <Route path="/register" element={<RegisterView />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("RegisterView pricing & funding guide", () => {
  beforeEach(() => {
    fetchPricingConfigMock.mockReset();
    fetchBalancesMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("auto-selects aBTC when only aBTC covers the fee and keeps the funding guide collapsed", async () => {
    fetchPricingConfigMock.mockResolvedValue(makePricing());
    fetchBalancesMock.mockResolvedValue({ usdt: 0n, abtc: 10_000n });

    renderRegister();

    await waitFor(() => {
      expect(screen.getByText("0.00005 aBTC (5,000 sats)")).toBeTruthy();
    });
    expect(screen.getByText("Balance: 0.0001 aBTC")).toBeTruthy();
    const submit = screen.getByRole("button", { name: "Register alice.arch" });
    expect((submit as HTMLButtonElement).disabled).toBe(false);

    const guideToggle = screen.getByRole("button", {
      name: /Need aUSD or aBTC\? How to get them/i,
    });
    expect(guideToggle.getAttribute("aria-expanded")).toBe("false");

    // Switching to unfunded aUSD opens the guide and offers a 1-click switch back to aBTC.
    fireEvent.click(screen.getByRole("button", { name: "aUSD" }));
    await waitFor(() => {
      expect(screen.getAllByText("$3.50 aUSD").length).toBeGreaterThanOrEqual(1);
    });
    expect(
      (screen.getByRole("button", { name: "Insufficient aUSD balance" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    const switchBtn = screen.getByRole("button", { name: /pay with aBTC instead/i });
    fireEvent.click(switchBtn);
    await waitFor(() => {
      expect(screen.getByText("0.00005 aBTC (5,000 sats)")).toBeTruthy();
    });
  });

  it("auto-expands the funding guide explaining aUSD and aBTC when neither balance covers the fee", async () => {
    fetchPricingConfigMock.mockResolvedValue(makePricing());
    fetchBalancesMock.mockResolvedValue({ usdt: 0n, abtc: 0n });

    renderRegister();

    await waitFor(() => {
      expect(screen.getByText(/wrapped BTC on Arch/i)).toBeTruthy();
    });
    expect(screen.getByText(/Get aUSD \(Arch USD\)/i)).toBeTruthy();
    expect(
      screen.getAllByRole("link", { name: "Arch Prime" }).every(
        (link) => link.getAttribute("href") === "https://app.arch.network",
      ),
    ).toBe(true);
    expect(screen.getByRole("button", { name: "Refresh balances" })).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Insufficient aUSD balance" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("keeps the free registration UI when pricing is uninitialized", async () => {
    fetchPricingConfigMock.mockResolvedValue(null);

    renderRegister();

    await waitFor(() => {
      expect(screen.queryByText("Loading price…")).toBeNull();
    });
    expect(screen.queryByText("Pay with")).toBeNull();
    expect(screen.queryByText(/Need aUSD or aBTC/i)).toBeNull();
    expect(
      (screen.getByRole("button", { name: "Register alice.arch" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("updates tiered price dynamically for 3-char, 4-char, and multi-year selections", async () => {
    fetchPricingConfigMock.mockResolvedValue(makePricing());
    fetchBalancesMock.mockResolvedValue({ usdt: 500_000_000n, abtc: 0n });

    renderRegister("arch");

    await waitFor(() => {
      expect(screen.getAllByText("$25.00 aUSD").length).toBeGreaterThanOrEqual(1);
    });

    fireEvent.click(screen.getByRole("button", { name: "3 yrs" }));
    await waitFor(() => {
      expect(screen.getAllByText("$75.00 aUSD").length).toBeGreaterThanOrEqual(1);
    });
  });
});
