import { useEffect, useMemo, useState } from "react";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import { ArchWalletKitProvider } from "@arch-network/wallet-connect-kit";
import { Shell } from "./components/Shell";
import { AnsWalletPortBridge, WalletPicker } from "./components/WalletPicker";
import { ArchWalletProvider, useArchWallet } from "./hooks/useArchWallet";
import { getWalletKitConfig } from "./lib/kit-config";
import {
  getActiveNetwork,
  subscribeActiveNetwork,
  type AnsNetwork,
} from "./lib/network";
import { ExploreView } from "./views/ExploreView";
import { ManageView } from "./views/ManageView";
import { MyNamesView } from "./views/MyNamesView";
import { RegisterView } from "./views/RegisterView";
import { SearchView } from "./views/SearchView";
import { ViewNameView } from "./views/ViewNameView";

function WalletPickerHost() {
  const { walletPickerOpen, closeWalletPicker } = useArchWallet();
  return <WalletPicker open={walletPickerOpen} onClose={closeWalletPicker} />;
}

export default function App() {
  const [network, setNetwork] = useState<AnsNetwork>(() => getActiveNetwork());

  useEffect(() => subscribeActiveNetwork(setNetwork), []);

  const kitConfig = useMemo(() => getWalletKitConfig(network), [network]);

  return (
    <ArchWalletKitProvider key={network} config={kitConfig}>
      <ArchWalletProvider>
        <AnsWalletPortBridge />
        <WalletPickerHost />
        <HashRouter>
          <Routes>
            <Route element={<Shell />}>
              <Route index element={<SearchView key={network} />} />
              <Route path="explore" element={<ExploreView key={network} />} />
              <Route path="register" element={<RegisterView key={network} />} />
              <Route path="view" element={<ViewNameView key={network} />} />
              <Route path="manage" element={<ManageView key={network} />} />
              <Route path="names" element={<MyNamesView key={network} />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </HashRouter>
      </ArchWalletProvider>
    </ArchWalletKitProvider>
  );
}
