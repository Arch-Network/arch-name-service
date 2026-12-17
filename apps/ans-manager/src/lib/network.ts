import {
  MAINNET_MANIFEST,
  TESTNET_MANIFEST,
  type AnsDeploymentManifest,
  type QuoteCurrency,
} from "@arch-network/ans-sdk";

export type AnsNetwork = "mainnet" | "testnet";

export const NETWORK_STORAGE_KEY = "ans-network-v1";
export const MAINNET_PENDING_MESSAGE = "Mainnet registry deployment pending";
export const MAINNET_FUNDING_MESSAGE =
  "Fund your Arch account with ARCH to register .arch names";

const ZERO_PROGRAM_ID = "0".repeat(64);

export type AnsRegistryStatus =
  | { network: AnsNetwork; deployed: true; message: null }
  | { network: "mainnet"; deployed: false; message: typeof MAINNET_PENDING_MESSAGE };

export class MainnetDeploymentPendingError extends Error {
  readonly code = "MAINNET_DEPLOYMENT_PENDING" as const;

  constructor() {
    super(MAINNET_PENDING_MESSAGE);
    this.name = "MainnetDeploymentPendingError";
  }
}

type NetworkListener = (network: AnsNetwork) => void;
const listeners = new Set<NetworkListener>();

function parseNetwork(raw: unknown): AnsNetwork | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "mainnet" || normalized === "testnet") return normalized;
  return null;
}

export function getDefaultNetwork(): AnsNetwork {
  return parseNetwork(import.meta.env.VITE_ANS_NETWORK) ?? "mainnet";
}

function readStoredNetwork(): AnsNetwork | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return parseNetwork(localStorage.getItem(NETWORK_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function getActiveNetwork(): AnsNetwork {
  return readStoredNetwork() ?? getDefaultNetwork();
}

export function setActiveNetwork(network: AnsNetwork): void {
  const normalized = parseNetwork(network) ?? "mainnet";
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(NETWORK_STORAGE_KEY, normalized);
    }
  } catch {
    // Private browsing or non-browser test environment.
  }
  for (const listener of listeners) {
    listener(normalized);
  }
}

export function subscribeActiveNetwork(listener: NetworkListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isMainnetDeployed(): boolean {
  const programId = MAINNET_MANIFEST.programId?.toLowerCase() ?? "";
  const registryConfig = MAINNET_MANIFEST.registryConfig?.toLowerCase() ?? "";
  return (
    programId.length === 64 &&
    registryConfig.length === 64 &&
    programId !== ZERO_PROGRAM_ID &&
    registryConfig !== ZERO_PROGRAM_ID
  );
}

export function getActiveRegistryStatus(
  network: AnsNetwork = getActiveNetwork(),
): AnsRegistryStatus {
  if (network === "mainnet" && !isMainnetDeployed()) {
    return {
      network: "mainnet",
      deployed: false,
      message: MAINNET_PENDING_MESSAGE,
    };
  }
  return { network, deployed: true, message: null };
}

export function getActiveManifest(
  network: AnsNetwork = getActiveNetwork(),
): AnsDeploymentManifest {
  return network === "mainnet" ? MAINNET_MANIFEST : TESTNET_MANIFEST;
}

export function getActiveRpcUrl(network: AnsNetwork = getActiveNetwork()): string {
  if (network === "mainnet") {
    if (import.meta.env.VITE_ARCH_MAINNET_RPC_URL) {
      return import.meta.env.VITE_ARCH_MAINNET_RPC_URL;
    }
    if (import.meta.env.VITE_ARCH_RPC_URL && getDefaultNetwork() === "mainnet") {
      return import.meta.env.VITE_ARCH_RPC_URL;
    }
    return "/rpc/mainnet";
  }
  if (import.meta.env.VITE_ARCH_TESTNET_RPC_URL) {
    return import.meta.env.VITE_ARCH_TESTNET_RPC_URL;
  }
  if (import.meta.env.VITE_ARCH_RPC_URL && getDefaultNetwork() === "testnet") {
    return import.meta.env.VITE_ARCH_RPC_URL;
  }
  return "/rpc/testnet";
}

export function getActiveExplorerRestUrl(
  network: AnsNetwork = getActiveNetwork(),
): string {
  const raw =
    network === "mainnet"
      ? (import.meta.env.VITE_EXPLORER_MAINNET_URL ??
        (import.meta.env.VITE_EXPLORER_URL && getDefaultNetwork() === "mainnet"
          ? import.meta.env.VITE_EXPLORER_URL
          : "/rest/mainnet"))
      : (import.meta.env.VITE_EXPLORER_TESTNET_URL ??
        (import.meta.env.VITE_EXPLORER_URL && getDefaultNetwork() === "testnet"
          ? import.meta.env.VITE_EXPLORER_URL
          : "/rest/testnet"));
  return raw.replace(/\/+$/, "");
}

/** Fixed-price listing currencies: ARCH + aUSD on mainnet, plus aBTC on testnet. */
export function allowedListingCurrencies(
  network: AnsNetwork = getActiveNetwork(),
): readonly QuoteCurrency[] {
  return network === "testnet"
    ? (["Arch", "Usd", "Btc"] as const)
    : (["Arch", "Usd"] as const);
}

/** Offer quote currencies: ARCH-only on mainnet; ARCH + aBTC on testnet. */
export function allowedQuoteCurrencies(
  network: AnsNetwork = getActiveNetwork(),
): readonly QuoteCurrency[] {
  return network === "testnet" ? (["Arch", "Btc"] as const) : (["Arch"] as const);
}
