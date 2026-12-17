import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TEXT_RECORD_CATALOG,
  TESTNET_ABTC_MINT,
  TOKEN_PROGRAM_ID,
  buildCreateAssociatedTokenAccountIdempotentInstruction,
  canonicalizeName,
  deriveTokenAta,
  isPermanentName,
  type ListingAccount,
  type OfferAccount,
  type PricingConfig,
  type QuoteCurrency,
  type RegistrationPaymentAsset,
} from "@arch-network/ans-sdk";
import { CopyValue } from "../components/CopyValue";
import { ExplorerLink } from "../components/ExplorerLink";
import { QuoteAmountSelector } from "../components/QuoteAmountSelector";
import { ReadOnlyRecordGroups } from "../components/ReadOnlyRecordGroups";
import { StatusNotice } from "../components/StatusNotice";
import { useArchWallet } from "../hooks/useArchWallet";
import {
  MANAGE_ACTIONS,
  allowedQuoteCurrencies,
  ansClient,
  archAddressesEqual,
  decodeArchAddress,
  encodeArchAddress,
  getActiveNetwork,
  submitWithWindowArch,
} from "../lib/ans";
import {
  getActiveRegistryStatus,
  setActiveNetwork,
} from "../lib/network";
import {
  formatQuoteAmount,
  labelLengthCategory,
  parseDomainProfileTab,
  sortOffersByPriceDesc,
  type DomainProfileTab,
} from "../lib/domain-profile";
import {
  fetchActivityForName,
  type NameActivityItem,
} from "../lib/name-activity";
import { loadNameProfile, type LoadedProfile } from "../lib/name-profile";
import {
  managePathForName,
  registerPathForLabel,
} from "../lib/register-handoff";
import { nameOwnedBy, nameRenewedPast } from "../lib/confirm-effects";
import { formatQuoteBaseUnits, parseQuoteAmount, quoteSymbol } from "../lib/quote-amount";
import {
  fetchQuoteBalance,
  readTokenAccountAmount,
  type QuoteBalance,
} from "../lib/quote-balance";
import {
  REGISTRATION_YEAR_OPTIONS,
  availableRegistrationAssets,
  formatAnnualPriceTag,
  formatRegistrationFeeDetail,
  formatRegistrationStatus,
  pickDefaultRegistrationAsset,
  registrationAssetLabel,
  registrationFeeForAsset,
} from "../lib/registration-pricing";
import { walletStatusCta } from "../lib/wallet-status";

type ExtraRecord = { id: string; label: string; value: string };

const CONTACT_KEYS = new Set(["email", "url", "twitter", "discord", "telegram"]);

function extrasFromProfile(profile: LoadedProfile): ExtraRecord[] {
  const extras: ExtraRecord[] = [];
  if (profile.taprootDisplay) {
    extras.push({
      id: "bitcoin-taproot",
      label: "Bitcoin Taproot",
      value: profile.taprootDisplay,
    });
  }
  for (const spec of TEXT_RECORD_CATALOG) {
    const value = profile.textByKey[spec.key]?.value;
    if (value) extras.push({ id: spec.key, label: spec.label, value });
  }
  return extras;
}

function addressRecords(extras: ExtraRecord[]): ExtraRecord[] {
  const addressKeys = new Set<string>(
    TEXT_RECORD_CATALOG.filter((s) => s.category === "crypto").map((s) => s.key),
  );
  addressKeys.add("bitcoin-taproot");
  return extras.filter((row) => addressKeys.has(row.id));
}

function profileAndSocialRecords(extras: ExtraRecord[]): ExtraRecord[] {
  const address = new Set(addressRecords(extras).map((r) => r.id));
  return extras.filter((row) => !address.has(row.id));
}

function formatActivityTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function ViewNameView() {
  const { status, account, refresh, openWalletPicker } = useArchWallet();
  const [searchParams, setSearchParams] = useSearchParams();
  const nameParam = searchParams.get("name");
  const tab = parseDomainProfileTab(searchParams.get("tab"));

  const [profile, setProfile] = useState<LoadedProfile | null>(null);
  const [pricing, setPricing] = useState<PricingConfig | null>(null);
  const [renewYears, setRenewYears] = useState<number>(1);
  const [renewAsset, setRenewAsset] = useState<RegistrationPaymentAsset>("Usdt");
  const [listing, setListing] = useState<ListingAccount | null>(null);
  const [offers, setOffers] = useState<OfferAccount[]>([]);
  const [activity, setActivity] = useState<NameActivityItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionTxid, setActionTxid] = useState<string | null>(null);
  const [actionKind, setActionKind] = useState<string | null>(null);
  const [offerPrice, setOfferPrice] = useState("");
  const activeNetwork = getActiveNetwork();
  const registryStatus = getActiveRegistryStatus(activeNetwork);
  const quoteCurrencies = useMemo(
    () => allowedQuoteCurrencies(activeNetwork),
    [activeNetwork],
  );
  const [offerCurrency, setOfferCurrency] = useState<QuoteCurrency>("Arch");
  const effectiveOfferCurrency: QuoteCurrency = quoteCurrencies.includes(offerCurrency)
    ? offerCurrency
    : "Arch";
  const [balance, setBalance] = useState<QuoteBalance | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const canonicalName = useMemo(() => {
    if (!nameParam?.trim()) return null;
    try {
      const raw = nameParam.trim().toLowerCase();
      return canonicalizeName(raw.includes(".") ? raw : `${raw}.arch`);
    } catch {
      return null;
    }
  }, [nameParam]);

  useEffect(() => {
    if (!canonicalName || !registryStatus.deployed) {
      setProfile(null);
      setListing(null);
      setOffers([]);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setProfile(null);
    setListing(null);
    setOffers([]);
    void Promise.all([
      loadNameProfile(canonicalName, account?.archAddress ?? null),
      ansClient.fetchListing(canonicalName),
      ansClient.listOffersForName(canonicalName).catch(() => [] as OfferAccount[]),
      ansClient.fetchPricingConfig().catch(() => null),
    ])
      .then(([{ profile: next, error: loadError }, nextListing, nextOffers, nextPricing]) => {
        if (cancelled) return;
        setPricing(nextPricing);
        if (nextPricing?.feesEnabled) {
          setRenewAsset(pickDefaultRegistrationAsset(nextPricing, null));
        }
        if (loadError || !next) {
          setProfile(null);
          setError(loadError ?? `${canonicalName} is not registered.`);
          return;
        }
        setProfile(next);
        setListing(nextListing);
        setOffers(sortOffersByPriceDesc(nextOffers));
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [canonicalName, account?.archAddress, refreshKey]);

  useEffect(() => {
    if (!canonicalName || tab !== "activity") {
      setActivity([]);
      setActivityError(null);
      return;
    }
    let cancelled = false;
    setActivityError(null);
    void fetchActivityForName(canonicalName)
      .then((rows) => {
        if (!cancelled) setActivity(rows);
      })
      .catch((err) => {
        if (!cancelled) {
          setActivity([]);
          setActivityError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [canonicalName, tab, refreshKey]);

  useEffect(() => {
    const owner = account?.archAddress;
    if (!owner) {
      setBalance(null);
      return;
    }
    let cancelled = false;
    setBalanceLoading(true);
    void fetchQuoteBalance(owner, effectiveOfferCurrency)
      .then((next) => {
        if (!cancelled) setBalance(next);
      })
      .catch(() => {
        if (!cancelled) setBalance(null);
      })
      .finally(() => {
        if (!cancelled) setBalanceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [account?.archAddress, effectiveOfferCurrency, refreshKey]);

  const extras = useMemo(
    () => (profile ? extrasFromProfile(profile) : []),
    [profile],
  );
  const addresses = useMemo(() => addressRecords(extras), [extras]);
  const profileRecords = useMemo(() => profileAndSocialRecords(extras), [extras]);
  const contactSummary = useMemo(
    () => extras.filter((r) => CONTACT_KEYS.has(r.id)),
    [extras],
  );

  const ownedByViewer =
    !!profile?.ownerDisplay &&
    !!account?.archAddress &&
    archAddressesEqual(profile.ownerDisplay, account.archAddress);
  const available =
    !!canonicalName && !loading && !profile && !!error?.includes("not registered");
  const cta = walletStatusCta(status);
  const topOffer = offers[0] ?? null;
  const offerBaseUnits = parseQuoteAmount(offerPrice, effectiveOfferCurrency);
  const offerExceedsBalance =
    !!balance && offerBaseUnits !== null && offerBaseUnits > balance.spendable;
  const offerAmountValid =
    offerBaseUnits !== null && offerBaseUnits > 0n && !offerExceedsBalance;
  const canBuy =
    !!listing &&
    !!profile?.ownerDisplay &&
    !!account?.archAddress &&
    !ownedByViewer &&
    !cta;

  function setTab(next: DomainProfileTab) {
    const params = new URLSearchParams(searchParams);
    if (next === "details") params.delete("tab");
    else params.set("tab", next);
    setSearchParams(params, { replace: true });
  }

  async function withWalletActor(
    action: string,
    run: (actor: string) => Promise<{ txid: string }>,
  ) {
    setBusy(action);
    setActionKind(action);
    setActionError(null);
    setActionTxid(null);
    try {
      const current = await refresh();
      if (current.state !== "connected") {
        openWalletPicker();
        return;
      }
      const outcome = await run(current.account.archAddress);
      setActionTxid(outcome.txid);
      setRefreshKey((k) => k + 1);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function onRenew() {
    if (!canonicalName || !profile || isPermanentName(profile)) return;
    const prevExpiry = profile.expiresAtSlot;
    await withWalletActor(MANAGE_ACTIONS.renew, async (actor) => {
      const livePricing = pricing ?? (await ansClient.fetchPricingConfig());
      const renewAssets = availableRegistrationAssets(livePricing);
      const chosenAsset: RegistrationPaymentAsset = renewAssets.includes(renewAsset)
        ? renewAsset
        : (renewAssets[0] ?? "Usdt");
      const payment =
        livePricing?.feesEnabled
          ? { pricing: livePricing, asset: chosenAsset, years: renewYears }
          : undefined;
      return submitWithWindowArch(
        async () =>
          ansClient.buildRenew(
            decodeArchAddress(actor),
            canonicalName,
            payment,
            { years: renewYears },
          ),
        undefined,
        nameRenewedPast(canonicalName, prevExpiry),
      );
    });
  }

  async function onBuy() {
    if (!canonicalName || !listing || !profile?.ownerDisplay) return;
    await withWalletActor(MANAGE_ACTIONS.buy, async (actor) => {
      const buyer = decodeArchAddress(actor);
      const seller = decodeArchAddress(profile.ownerDisplay!);
      if (listing.currency === "Usd") {
        const livePricing = pricing ?? (await ansClient.fetchPricingConfig());
        if (!livePricing || !livePricing.usdtMint.some((b) => b !== 0)) {
          throw new Error("aUSD marketplace settlement is not configured on this network.");
        }
        const mint = livePricing.usdtMint;
        const buyerAta = deriveTokenAta(
          buyer,
          mint,
          TOKEN_PROGRAM_ID,
          ASSOCIATED_TOKEN_PROGRAM_ID,
        );
        const sellerAta = deriveTokenAta(
          seller,
          mint,
          TOKEN_PROGRAM_ID,
          ASSOCIATED_TOKEN_PROGRAM_ID,
        );
        const buyerAtaInfo = await ansClient.transport.readAccountInfo(buyerAta);
        const buyerBalance = buyerAtaInfo?.data
          ? readTokenAccountAmount(buyerAtaInfo.data)
          : 0n;
        if (buyerBalance < listing.price) {
          throw new Error(
            `Insufficient aUSD balance to buy ${canonicalName} (need ${formatQuoteAmount(listing.price, "Usd")}, have ${formatQuoteAmount(buyerBalance, "Usd")}).`,
          );
        }
        return submitWithWindowArch(
          async (buildActor) => {
            const actualBuyer = decodeArchAddress(buildActor);
            const actualBuyerAta = deriveTokenAta(
              actualBuyer,
              mint,
              TOKEN_PROGRAM_ID,
              ASSOCIATED_TOKEN_PROGRAM_ID,
            );
            return [
              buildCreateAssociatedTokenAccountIdempotentInstruction({
                funder: actualBuyer,
                ata: sellerAta,
                wallet: seller,
                mint,
              }),
              ansClient.buildBuyName(actualBuyer, seller, canonicalName, "Usd", {
                buyerAta: actualBuyerAta,
                sellerAta,
                mint,
              }),
            ];
          },
          undefined,
          (buildActor) => nameOwnedBy(canonicalName, buildActor)(buildActor),
        );
      }
      if (listing.currency === "Btc") {
        const sellerAta = deriveTokenAta(
          seller,
          TESTNET_ABTC_MINT,
          TOKEN_PROGRAM_ID,
          ASSOCIATED_TOKEN_PROGRAM_ID,
        );
        return submitWithWindowArch(
          async (buildActor) => {
            const actualBuyer = decodeArchAddress(buildActor);
            const actualBuyerAta = deriveTokenAta(
              actualBuyer,
              TESTNET_ABTC_MINT,
              TOKEN_PROGRAM_ID,
              ASSOCIATED_TOKEN_PROGRAM_ID,
            );
            return [
              buildCreateAssociatedTokenAccountIdempotentInstruction({
                funder: actualBuyer,
                ata: sellerAta,
                wallet: seller,
                mint: TESTNET_ABTC_MINT,
              }),
              ansClient.buildBuyName(actualBuyer, seller, canonicalName, "Btc", {
                buyerAta: actualBuyerAta,
                sellerAta,
              }),
            ];
          },
          undefined,
          (buildActor) => nameOwnedBy(canonicalName, buildActor)(buildActor),
        );
      }
      return submitWithWindowArch(
        async (buildActor) =>
          ansClient.buildBuyName(
            decodeArchAddress(buildActor),
            seller,
            canonicalName,
            listing.currency,
          ),
        undefined,
        (buildActor) => nameOwnedBy(canonicalName, buildActor)(buildActor),
      );
    });
  }

  async function onMakeOffer() {
    if (!canonicalName) return;
    const price = parseQuoteAmount(offerPrice, effectiveOfferCurrency);
    if (price === null || price <= 0n) {
      setActionKind(MANAGE_ACTIONS.makeOffer);
      setActionError(`Enter a valid positive ${quoteSymbol(effectiveOfferCurrency)} amount.`);
      return;
    }
    if (balance && price > balance.spendable) {
      setActionKind(MANAGE_ACTIONS.makeOffer);
      setActionError(
        `Not enough ${quoteSymbol(effectiveOfferCurrency)}. You can offer up to ${formatQuoteBaseUnits(balance.spendable, effectiveOfferCurrency)} ${quoteSymbol(effectiveOfferCurrency)}.`,
      );
      return;
    }
    await withWalletActor(MANAGE_ACTIONS.makeOffer, async (actor) =>
      submitWithWindowArch(async () =>
        ansClient.buildMakeOffer(
          decodeArchAddress(actor),
          canonicalName,
          effectiveOfferCurrency,
          price,
        ),
      ),
    );
  }

  async function onCancelOffer() {
    if (!canonicalName) return;
    await withWalletActor(MANAGE_ACTIONS.cancelOffer, async (actor) =>
      submitWithWindowArch(async () =>
        ansClient.buildCancelOffer(decodeArchAddress(actor), canonicalName),
      ),
    );
  }

  async function onAcceptOffer(offer: OfferAccount) {
    if (!canonicalName || !profile?.ownerDisplay) return;
    if (offer.currency === "Btc") {
      setActionError(
        "aBTC offers need the buyer to co-sign Accept. Use an ARCH offer, or cancel and re-offer in ARCH.",
      );
      return;
    }
    await withWalletActor(MANAGE_ACTIONS.acceptOffer, async (actor) =>
      submitWithWindowArch(
        async () =>
          ansClient.buildAcceptOffer(
            decodeArchAddress(actor),
            offer.buyer,
            canonicalName,
            offer.currency,
          ),
        undefined,
        nameOwnedBy(canonicalName, encodeArchAddress(offer.buyer)),
      ),
    );
  }

  return (
    <section className="page-wide inspector-page">
      <nav className="breadcrumb" aria-label="Back navigation">
        <Link className="breadcrumb-link" to="/explore">
          ← Explore
        </Link>
      </nav>

      {!canonicalName ? (
        <div className="open-empty-state">
          <h1 className="open-empty-title">No name selected</h1>
          <p className="open-empty-copy">
            Open any registered .arch name from Search or Explore to inspect its records and market status.
          </p>
          <Link className="btn btn-primary" to="/explore">
            Browse Explore
          </Link>
        </div>
      ) : null}

      {loading ? (
        <p className="open-loading-text">Loading {canonicalName}…</p>
      ) : null}

      {!registryStatus.deployed && canonicalName ? (
        <div className="open-empty-state">
          <h1 className="inspector-title mono">{canonicalName}</h1>
          <p className="open-empty-copy">
            Mainnet registry deployment is pending. Switch to Testnet to inspect live names.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setActiveNetwork("testnet")}
          >
            Switch to Testnet
          </button>
        </div>
      ) : null}

      {available && canonicalName ? (
        <div className="open-empty-state">
          <p className="inspector-status-line">
            <span className="status-dot status-dot-success" aria-hidden="true" />
            <span>Available</span>
          </p>
          <h1 className="inspector-title mono">{canonicalName}</h1>
          <p className="open-empty-copy">
            {pricing && formatAnnualPriceTag(pricing, canonicalName)
              ? `Available on Arch ${activeNetwork === "testnet" ? "Testnet" : "Mainnet"} starting at ${formatAnnualPriceTag(pricing, canonicalName)} with a 90-day renewal grace period.`
              : `Available on Arch ${activeNetwork === "testnet" ? "Testnet" : "Mainnet"} for annual registration.`}
          </p>
          <Link className="btn btn-primary" to={registerPathForLabel(canonicalName)}>
            Register {canonicalName}
          </Link>
        </div>
      ) : null}

      {error && !available ? (
        <StatusNotice
          tone="error"
          title="Could not load name"
          message="Try again in a moment, or search from the home page."
          detail={error}
        />
      ) : null}

      {profile && canonicalName ? (
        <>
          <header className="inspector-header">
            <div className="inspector-title-block">
              <h1 className="inspector-title mono">{canonicalName}</h1>
              <div className="inspector-subtitle-row">
                <span className="inspector-status-line">
                  <span
                    className={`status-dot ${listing ? "status-dot-success" : "status-dot-active"}`}
                    aria-hidden="true"
                  />
                  <span>
                    {listing
                      ? `For sale · ${formatQuoteAmount(listing.price, listing.currency)}`
                      : "Registered"}
                  </span>
                </span>
                <span className="inspector-divider" aria-hidden="true">·</span>
                <span className="inspector-category">{labelLengthCategory(canonicalName)}</span>
              </div>
            </div>

            <div className="inspector-header-actions">
              {ownedByViewer ? (
                <Link className="btn btn-primary" to={managePathForName(canonicalName)}>
                  Manage
                </Link>
              ) : listing ? (
                cta ? (
                  <button
                    className="btn btn-primary"
                    type="button"
                    onClick={openWalletPicker}
                  >
                    Connect to buy
                  </button>
                ) : (
                  <button
                    className="btn btn-primary"
                    type="button"
                    disabled={!canBuy || !!busy}
                    onClick={() => void onBuy()}
                  >
                    {busy === MANAGE_ACTIONS.buy ? "Buying…" : "Buy now"}
                  </button>
                )
              ) : (
                <button
                  className="btn btn-secondary"
                  type="button"
                  onClick={() => setTab("offers")}
                >
                  Make offer
                </button>
              )}
            </div>
          </header>

          <div className="inspector-grid">
            <div className="inspector-main">
              <div className="underline-tabs" role="tablist" aria-label="Domain sections">
                {(
                  [
                    ["details", "Details"],
                    ["offers", "Offers"],
                    ["activity", "Activity"],
                  ] as const
                ).map(([id, labelText]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={tab === id}
                    className={tab === id ? "underline-tab is-active" : "underline-tab"}
                    onClick={() => setTab(id)}
                  >
                    <span>{labelText}</span>
                    {id === "offers" && offers.length > 0 ? (
                      <span className="underline-tab-count mono">{offers.length}</span>
                    ) : null}
                  </button>
                ))}
              </div>

              <div role="tabpanel" className="inspector-tabpanel">
                {tab === "details" ? (
                  <div className="inspector-sections">
                    <section className="hig-section">
                      <div className="hig-section-header">
                        <h2 className="hig-section-title">Resolution & Addresses</h2>
                      </div>
                      <div className="hig-group">
                        <div className="hig-kv-row">
                          <span className="hig-kv-label">Arch destination</span>
                          <span className="hig-kv-value">
                            {profile.ownerDisplay ? (
                              <>
                                <ExplorerLink
                                  kind="account"
                                  value={profile.ownerDisplay}
                                  truncate={{ head: 10, tail: 8 }}
                                  className="record-value-link mono"
                                />
                                <CopyValue value={profile.ownerDisplay} />
                              </>
                            ) : (
                              <span className="record-empty">Unknown</span>
                            )}
                          </span>
                        </div>
                        {addresses.length > 0 ? (
                          <ReadOnlyRecordGroups records={addresses} flat />
                        ) : null}
                      </div>
                    </section>

                    <section className="hig-section">
                      <div className="hig-section-header">
                        <h2 className="hig-section-title">Profile Records</h2>
                      </div>
                      <div className="hig-group">
                        {profileRecords.length > 0 ? (
                          <ReadOnlyRecordGroups records={profileRecords} flat />
                        ) : (
                          <p className="hig-empty-row">No profile, web, or social records published.</p>
                        )}
                      </div>
                    </section>
                  </div>
                ) : null}

                {tab === "offers" ? (
                  <div className="inspector-sections">
                    {!ownedByViewer ? (
                      <section className="hig-section">
                        <div className="hig-section-header">
                          <h2 className="hig-section-title">Make an Offer</h2>
                        </div>
                        <div className="hig-group">
                          <QuoteAmountSelector
                            amount={offerPrice}
                            currency={effectiveOfferCurrency}
                            allowedCurrencies={quoteCurrencies}
                            label="Offer amount"
                            balance={balance}
                            balanceLoading={balanceLoading}
                            walletConnected={!!account?.archAddress}
                            onAmountChange={setOfferPrice}
                            onCurrencyChange={setOfferCurrency}
                          />
                          <div className="hig-group-footer">
                            {cta ? (
                              <button
                                className="btn btn-primary"
                                type="button"
                                onClick={openWalletPicker}
                              >
                                Connect to offer
                              </button>
                            ) : (
                              <button
                                className="btn btn-primary"
                                type="button"
                                disabled={!!busy || !offerAmountValid}
                                onClick={() => void onMakeOffer()}
                              >
                                {busy === MANAGE_ACTIONS.makeOffer
                                  ? "Submitting…"
                                  : offerExceedsBalance
                                    ? `Insufficient ${quoteSymbol(effectiveOfferCurrency)}`
                                    : "Submit offer"}
                              </button>
                            )}
                          </div>
                        </div>
                        {actionKind === MANAGE_ACTIONS.makeOffer && actionTxid ? (
                          <div className="inline-notice-wrap">
                            <StatusNotice
                              tone="success"
                              title="Offer submitted"
                              message="Your offer will appear once the transaction confirms."
                              detail={actionTxid}
                            />
                          </div>
                        ) : null}
                        {actionKind === MANAGE_ACTIONS.makeOffer && actionError ? (
                          <div className="inline-notice-wrap">
                            <StatusNotice
                              tone="error"
                              title="Offer failed"
                              message={actionError}
                            />
                          </div>
                        ) : null}
                      </section>
                    ) : null}

                    <section className="hig-section">
                      <div className="hig-section-header">
                        <h2 className="hig-section-title">Active Offers</h2>
                        <span className="hig-section-meta mono">{offers.length}</span>
                      </div>
                      <div className="hig-group">
                        {offers.length === 0 ? (
                          <p className="hig-empty-row">No active offers yet.</p>
                        ) : (
                          <ul className="hig-list">
                            {offers.map((offer) => {
                              const buyerHex = encodeArchAddress(offer.buyer);
                              const isMine =
                                !!account?.archAddress &&
                                archAddressesEqual(buyerHex, account.archAddress);
                              return (
                                <li key={buyerHex} className="hig-list-item offer-row">
                                  <div className="offer-row-info">
                                    <span className="offer-row-price mono">
                                      {formatQuoteAmount(offer.price, offer.currency)}
                                    </span>
                                    <span className="offer-row-buyer">
                                      From{" "}
                                      <ExplorerLink
                                        kind="account"
                                        value={buyerHex}
                                        truncate
                                        className="mono"
                                      />
                                    </span>
                                  </div>
                                  <div className="offer-row-actions">
                                    {isMine ? (
                                      <button
                                        className="btn btn-secondary btn-small"
                                        type="button"
                                        disabled={!!busy}
                                        onClick={() => void onCancelOffer()}
                                      >
                                        Cancel
                                      </button>
                                    ) : null}
                                    {ownedByViewer && offer.currency === "Arch" ? (
                                      <button
                                        className="btn btn-primary btn-small"
                                        type="button"
                                        disabled={!!busy}
                                        onClick={() => void onAcceptOffer(offer)}
                                      >
                                        Accept
                                      </button>
                                    ) : null}
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    </section>
                  </div>
                ) : null}

                {tab === "activity" ? (
                  <section className="hig-section">
                    <div className="hig-section-header">
                      <h2 className="hig-section-title">Recent Activity</h2>
                    </div>
                    {activityError ? (
                      <StatusNotice
                        tone="error"
                        title="Could not load activity"
                        message={activityError}
                      />
                    ) : (
                      <div className="hig-group">
                        {activity.length === 0 ? (
                          <p className="hig-empty-row">No indexed transactions yet.</p>
                        ) : (
                          <ul className="hig-list">
                            {activity.map((row) => (
                              <li key={row.txid} className="hig-list-item activity-row">
                                <span
                                  className={`status-dot ${row.failed ? "status-dot-error" : "status-dot-active"}`}
                                  aria-hidden="true"
                                />
                                <div className="activity-row-body">
                                  <span className="activity-row-title">
                                    {row.action?.title ?? "Transaction"}
                                    {row.failed ? (
                                      <span className="activity-failed-label">Failed</span>
                                    ) : null}
                                  </span>
                                  {row.action?.detail ? (
                                    <span className="activity-row-detail mono">
                                      {row.action.detail}
                                    </span>
                                  ) : null}
                                </div>
                                <div className="activity-row-meta">
                                  <time className="activity-row-time">
                                    {formatActivityTime(row.createdAt)}
                                  </time>
                                  <span className="activity-row-links">
                                    {row.blockHeight != null ? (
                                      <span>Block {row.blockHeight.toLocaleString()}</span>
                                    ) : null}
                                    <ExplorerLink kind="tx" value={row.txid}>
                                      Explorer ↗
                                    </ExplorerLink>
                                  </span>
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </section>
                ) : null}
              </div>
            </div>

            <aside className="inspector-sidebar">
              <section className="hig-section inspector-sticky">
                <div className="hig-section-header">
                  <h2 className="hig-section-title">Overview</h2>
                </div>
                <div className="hig-group">
                  <div className="hig-kv-row">
                    <span className="hig-kv-label">Owner</span>
                    <span className="hig-kv-value">
                      {profile.ownerDisplay ? (
                        <>
                          <ExplorerLink
                            kind="account"
                            value={profile.ownerDisplay}
                            truncate={{ head: 6, tail: 4 }}
                            className="record-value-link mono"
                          />
                          <CopyValue value={profile.ownerDisplay} label="" />
                        </>
                      ) : (
                        <span className="record-empty">Unknown</span>
                      )}
                    </span>
                  </div>
                  <div className="hig-kv-row">
                    <span className="hig-kv-label">Registration</span>
                    <span className="hig-kv-value">
                      <span className="hig-kv-text">
                        {formatRegistrationStatus(profile)}
                      </span>
                    </span>
                  </div>
                  {!isPermanentName(profile) ? (() => {
                    const renewAssets = availableRegistrationAssets(pricing);
                    const renewFeesEnabled = Boolean(pricing?.feesEnabled && renewAssets.length > 0);
                    const activeRenewAsset: RegistrationPaymentAsset = renewAssets.includes(renewAsset)
                      ? renewAsset
                      : (renewAssets[0] ?? "Usdt");
                    const renewFee =
                      renewFeesEnabled && pricing
                        ? registrationFeeForAsset(pricing, activeRenewAsset, canonicalName, renewYears)
                        : 0n;
                    return (
                      <div className="hig-kv-row checkout-payment-row">
                        <span className="hig-kv-label">Renew</span>
                        <div className="checkout-payment-control">
                          <div className="segmented-control" role="group" aria-label="Renewal duration">
                            {REGISTRATION_YEAR_OPTIONS.map((opt) => (
                              <button
                                key={opt}
                                type="button"
                                className={
                                  renewYears === opt
                                    ? "segmented-option is-active"
                                    : "segmented-option"
                                }
                                aria-pressed={renewYears === opt}
                                onClick={() => setRenewYears(opt)}
                              >
                                +{opt}y
                              </button>
                            ))}
                          </div>
                          {renewFeesEnabled && renewAssets.length > 1 ? (
                            <div className="segmented-control" role="group" aria-label="Renewal token">
                              {renewAssets.map((asset) => (
                                <button
                                  key={asset}
                                  type="button"
                                  className={
                                    activeRenewAsset === asset
                                      ? "segmented-option is-active"
                                      : "segmented-option"
                                  }
                                  aria-pressed={activeRenewAsset === asset}
                                  onClick={() => setRenewAsset(asset)}
                                >
                                  {registrationAssetLabel(asset)}
                                </button>
                              ))}
                            </div>
                          ) : null}
                          {cta ? (
                            <button
                              type="button"
                              className="btn btn-secondary btn-small"
                              onClick={openWalletPicker}
                            >
                              Connect to renew
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-secondary btn-small"
                              disabled={!!busy}
                              onClick={() => void onRenew()}
                            >
                              {busy === MANAGE_ACTIONS.renew
                                ? "Renewing…"
                                : renewFeesEnabled
                                  ? `Renew · ${formatRegistrationFeeDetail(renewFee, activeRenewAsset)}`
                                  : `Renew (+${renewYears} ${renewYears === 1 ? "yr" : "yrs"})`}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })() : null}
                  <div className="hig-kv-row">
                    <span className="hig-kv-label">Price</span>
                    <span className="hig-kv-value">
                      <span className={listing ? "mono hig-kv-strong" : "record-empty"}>
                        {listing
                          ? formatQuoteAmount(listing.price, listing.currency)
                          : "Not listed"}
                      </span>
                    </span>
                  </div>
                  <div className="hig-kv-row">
                    <span className="hig-kv-label">Top offer</span>
                    <span className="hig-kv-value">
                      <span className={topOffer ? "mono hig-kv-text" : "record-empty"}>
                        {topOffer
                          ? formatQuoteAmount(topOffer.price, topOffer.currency)
                          : "—"}
                      </span>
                    </span>
                  </div>
                  <div className="hig-kv-row">
                    <span className="hig-kv-label">Offers</span>
                    <span className="hig-kv-value">
                      <span className="mono hig-kv-text">{offers.length}</span>
                    </span>
                  </div>
                  {contactSummary.length > 0 ? (
                    <div className="hig-kv-row">
                      <span className="hig-kv-label">Contact</span>
                      <span className="hig-kv-value">
                        <span className="hig-kv-text">
                          {contactSummary.map((c) => c.label).join(", ")}
                        </span>
                      </span>
                    </div>
                  ) : null}

                  <div className="hig-group-footer inspector-aside-actions">
                    {ownedByViewer ? (
                      <Link
                        className="btn btn-primary btn-full"
                        to={managePathForName(canonicalName)}
                      >
                        Manage name
                      </Link>
                    ) : (
                      <>
                        {listing ? (
                          cta ? (
                            <button
                              className="btn btn-primary btn-full"
                              type="button"
                              onClick={openWalletPicker}
                            >
                              Connect to buy
                            </button>
                          ) : (
                            <button
                              className="btn btn-primary btn-full"
                              type="button"
                              disabled={!canBuy || !!busy}
                              onClick={() => void onBuy()}
                            >
                              {busy === MANAGE_ACTIONS.buy ? "Buying…" : "Buy now"}
                            </button>
                          )
                        ) : null}
                        <button
                          className={`btn ${listing ? "btn-secondary" : "btn-primary"} btn-full`}
                          type="button"
                          onClick={() => setTab("offers")}
                        >
                          Make offer
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {actionKind !== MANAGE_ACTIONS.makeOffer && actionTxid ? (
                  <div className="inline-notice-wrap">
                    <StatusNotice
                      tone="success"
                      title="Transaction submitted"
                      message="Refresh after confirmation."
                      detail={actionTxid}
                    />
                  </div>
                ) : null}
                {actionKind !== MANAGE_ACTIONS.makeOffer && actionError ? (
                  <div className="inline-notice-wrap">
                    <StatusNotice
                      tone="error"
                      title="Action failed"
                      message={actionError}
                    />
                  </div>
                ) : null}
              </section>
            </aside>
          </div>
        </>
      ) : null}
    </section>
  );
}
