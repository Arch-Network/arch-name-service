import type { AnsDeploymentManifest } from "../types.js";

/** Frozen mainnet deployment. Keep in sync with manifests/mainnet.json. */
export const MAINNET_MANIFEST: AnsDeploymentManifest = {
  network: "mainnet",
  rpcUrl: "https://rpc.mainnet.arch.network",
  programId: "37f1e7d167975dd64dd4f44feb12022297cd67a77f9f48b97502e354c47adad9",
  registryConfig: "c53fdcc1cae2d1a79a23da11068e30a3212b767ef7b973283cb702194dd05d89",
  networkId: 1,
  namespace: ".arch",
  programVersion: 1,
  bitcoinNetwork: "mainnet",
  tokenPrograms: [],
  mainnetEnabled: true,
  smokePassed: false,
  features: {
    textRecords: true,
  },
};
