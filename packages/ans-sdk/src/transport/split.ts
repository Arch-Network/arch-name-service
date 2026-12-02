import {
  createArchRpcTransport,
  type ArchRpcTransportOptions,
} from "./arch-rpc.js";
import { createExplorerRestTransport, type ExplorerRestOptions } from "./explorer-rest.js";
import type { AnsTransport } from "./types.js";

/**
 * Browser transport with an explicit read/write boundary:
 * - native Explorer REST handles transaction, height, and block reads when configured;
 * - JSON-RPC handles transaction submission and account-state reads (supporting both
 *   direct Arch validator RPC and Explorer proxy endpoints).
 */
export function createSplitAnsTransport(options: {
  rpcUrl: string;
  explorerUrl?: string;
  rpc?: ArchRpcTransportOptions;
  explorer?: ExplorerRestOptions;
}): AnsTransport {
  const rpc = createArchRpcTransport(options.rpcUrl, options.rpc);
  if (!options.explorerUrl) {
    return rpc;
  }
  const explorer = createExplorerRestTransport(options.explorerUrl, options.explorer);

  return {
    readAccountInfo: rpc.readAccountInfo,
    getMultipleAccounts: rpc.getMultipleAccounts,
    getProgramAccounts: rpc.getProgramAccounts,
    getCurrentSlot: explorer.getCurrentSlot,
    getBestBlockHash: explorer.getBestBlockHash,
    sendTransaction: rpc.sendTransaction,
    getProcessedTransaction: explorer.getProcessedTransaction,
  };
}
