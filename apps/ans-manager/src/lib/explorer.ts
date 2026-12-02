import { getActiveNetwork, type AnsNetwork } from "./network";

export type ExplorerNetwork = AnsNetwork;
export type ExplorerKind = "tx" | "account";

const EXPLORER_BASE: Record<ExplorerNetwork, string> = {
  mainnet: "https://explorer.arch.network",
  testnet: "https://explorer.arch.network/testnet",
};

/** Default network is mainnet; helpers follow the active runtime network. */
export const DEFAULT_EXPLORER_NETWORK: ExplorerNetwork = "mainnet";

export function explorerBaseUrl(
  network: ExplorerNetwork = getActiveNetwork(),
): string {
  return EXPLORER_BASE[network];
}

export function explorerUrl(opts: {
  kind: ExplorerKind;
  value: string;
  network?: ExplorerNetwork;
}): string {
  const network = opts.network ?? getActiveNetwork();
  const base = EXPLORER_BASE[network];
  const value = encodeURIComponent(opts.value);
  if (opts.kind === "tx") return `${base}/tx/${value}`;
  return `${base}/accounts/${value}`;
}

export function explorerTxUrl(
  txid: string,
  network: ExplorerNetwork = getActiveNetwork(),
): string {
  return explorerUrl({ kind: "tx", value: txid, network });
}

export function explorerAccountUrl(
  address: string,
  network: ExplorerNetwork = getActiveNetwork(),
): string {
  return explorerUrl({ kind: "account", value: address, network });
}

export function truncateMiddle(value: string, head = 6, tail = 4): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}
