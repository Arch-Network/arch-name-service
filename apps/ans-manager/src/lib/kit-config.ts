import type { WalletKitConfig } from "@arch-network/wallet-connect-kit";
import { getActiveNetwork, type AnsNetwork } from "./network";

/**
 * Build wallet-connect-kit config for the active Arch network:
 * - Mainnet uses Bitcoin mainnet prefixes (`"mainnet"`).
 * - Testnet uses Bitcoin testnet4 prefixes (`"testnet4"`).
 * Hub is omitted on purpose — no same-origin proxy in this static SPA yet.
 */
export function getWalletKitConfig(
  network: AnsNetwork = getActiveNetwork(),
): WalletKitConfig {
  return {
    network: network === "mainnet" ? "mainnet" : "testnet4",
    appName: "Arch ID",
    storagePrefix: "ans",
    debug: false,
  };
}

export const ANS_WALLET_KIT_CONFIG: WalletKitConfig = getWalletKitConfig();
