import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { bytesToHex } from "@arch-network/ans-sdk";
import bs58 from "bs58";
import { StatusNotice } from "../components/StatusNotice";
import { ansClient } from "../lib/ans";
import { shortArchAddress } from "../lib/arch-identity";
import { getActiveNetwork, getActiveRegistryStatus, setActiveNetwork } from "../lib/network";
import { formatQuoteBaseUnits, quoteSymbol } from "../lib/quote-amount";
import {
  MARKETPLACE_COLLECTIONS,
  collectionFloors,
  collectionStats,
  explorePathForCollection,
  filterMarketplaceEntries,
  lengthBadge,
  listedCount,
  marketplaceFloors,
  newestListings,
  parseCollectionId,
  readCachedExploreEntries,
  sortMarketplaceEntries,
  topListingsByPrice,
  writeCachedExploreEntries,
  type CollectionId,
  type MarketplaceEntry,
  type MarketplaceSort,
} from "../lib/marketplace";
import { viewPathForName } from "../lib/register-handoff";
import {
  EMPTY_REGISTRY_TIMELINE,
  fetchRegistryTimeline,
  type RegistryTimeline,
} from "../lib/registry-activity";

function formatCapacity(registered: number, capacity: number | null): string {
  if (capacity == null) return String(registered);
  return `${registered.toLocaleString()}/${capacity.toLocaleString()}`;
}

function formatListingPrice(entry: MarketplaceEntry): string {
  const listing = entry.listing;
  if (!listing) return "—";
  return `${formatQuoteBaseUnits(listing.price, listing.currency)} ${quoteSymbol(listing.currency)}`;
}

function PulseColumn({
  title,
  empty,
  rows,
}: {
  title: string;
  empty: string;
  rows: MarketplaceEntry[];
}) {
  return (
    <div className="pulse-col">
      <p className="pulse-col-title">{title}</p>
      {rows.length === 0 ? (
        <p className="pulse-col-empty">{empty}</p>
      ) : (
        <ul className="pulse-col-list">
          {rows.map((entry) => (
            <li key={`${title}-${entry.name}`}>
              <Link className="pulse-row" to={viewPathForName(entry.name)}>
                <span className="pulse-row-name mono">{entry.name}</span>
                <span className="pulse-row-price mono">{formatListingPrice(entry)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ExploreView() {
  const [searchParams, setSearchParams] = useSearchParams();
  const collectionId = parseCollectionId(searchParams.get("collection"));
  const network = getActiveNetwork();
  const registryStatus = getActiveRegistryStatus(network);
  const initialCache = registryStatus.deployed
    ? readCachedExploreEntries(network)
    : null;
  const [entries, setEntries] = useState<MarketplaceEntry[]>(
    () => initialCache ?? [],
  );
  const [loading, setLoading] = useState(
    () => registryStatus.deployed && initialCache === null,
  );
  const [directoryLoaded, setDirectoryLoaded] = useState(
    () => !registryStatus.deployed || initialCache !== null,
  );
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<MarketplaceSort>("price-asc");
  const [listedOnly, setListedOnly] = useState(true);

  useEffect(() => {
    if (!registryStatus.deployed) {
      setEntries([]);
      setLoading(false);
      setDirectoryLoaded(true);
      setError(null);
      return;
    }
    let cancelled = false;
    const hasInitialCache = readCachedExploreEntries(network) !== null;
    if (!hasInitialCache) {
      setLoading(true);
      setDirectoryLoaded(false);
    }
    setError(null);

    let latestRows: Awaited<ReturnType<typeof ansClient.listNameAccounts>> | null = null;
    let latestListings: Awaited<ReturnType<typeof ansClient.listActiveListings>> | null =
      null;
    let latestTimeline: RegistryTimeline = EMPTY_REGISTRY_TIMELINE;

    function buildEntries(
      rows: NonNullable<typeof latestRows>,
      listings: NonNullable<typeof latestListings>,
      timeline: RegistryTimeline,
    ): MarketplaceEntry[] {
      const byName = new Map(
        listings.map((row) => [
          row.name,
          {
            currency: row.listing.currency,
            price: row.listing.price,
            listedAtSlot: row.listing.createdAtSlot,
            listedAt:
              timeline.listedAtByNameHash.get(bytesToHex(row.listing.nameHash)) ??
              null,
          },
        ]),
      );
      return rows.map((row) => ({
        name: row.name,
        ownerDisplay: bs58.encode(row.account.owner),
        registeredAtSlot: row.account.registeredAtSlot,
        registeredAt: timeline.registeredAtByName.get(row.name) ?? null,
        listing: byName.get(row.name) ?? null,
      }));
    }

    function commitIfReady() {
      if (cancelled) return;
      if (latestRows && latestListings) {
        const built = buildEntries(latestRows, latestListings, latestTimeline);
        setEntries(built);
        setDirectoryLoaded(true);
        setLoading(false);
        setError(null);
        writeCachedExploreEntries(network, built);
      } else if (latestListings && !hasInitialCache) {
        // Fast path for the default "Listed" tab: paint active listings
        // immediately without waiting on the full name-account GPA scan.
        const listedPreview: MarketplaceEntry[] = latestListings.map((row) => ({
          name: row.name,
          ownerDisplay: bs58.encode(row.listing.seller),
          registeredAtSlot: 0n,
          registeredAt: latestTimeline.registeredAtByName.get(row.name) ?? null,
          listing: {
            currency: row.listing.currency,
            price: row.listing.price,
            listedAtSlot: row.listing.createdAtSlot,
            listedAt:
              latestTimeline.listedAtByNameHash.get(bytesToHex(row.listing.nameHash)) ??
              null,
          },
        }));
        setEntries(listedPreview);
        setLoading(false);
      }
    }

    const namesPromise = ansClient.listNameAccounts().then((rows) => {
      latestRows = rows;
      commitIfReady();
      return rows;
    });

    const listingsPromise = ansClient.listActiveListings().then((listings) => {
      latestListings = listings;
      commitIfReady();
      return listings;
    });

    // Non-blocking: enrich timestamps once the Explorer feed arrives.
    void fetchRegistryTimeline()
      .then((timeline) => {
        latestTimeline = timeline;
        commitIfReady();
      })
      .catch(() => {
        // Timeline timestamps are optional; keep on-chain entries as-is.
      });

    void Promise.all([namesPromise, listingsPromise]).catch((err) => {
      if (cancelled) return;
      if (!hasInitialCache && !latestListings) {
        setError(err instanceof Error ? err.message : String(err));
      }
      setLoading(false);
      setDirectoryLoaded(true);
    });

    return () => {
      cancelled = true;
    };
  }, [network, registryStatus.deployed]);

  const globalStats = useMemo(() => {
    const owners = new Set(entries.map((e) => e.ownerDisplay)).size;
    return {
      registered: entries.length,
      owners,
      listed: listedCount(entries),
      floors: marketplaceFloors(entries),
    };
  }, [entries]);

  const pulse = useMemo(
    () => ({
      lowest: topListingsByPrice(entries, "asc", 3),
      highest: topListingsByPrice(entries, "desc", 3),
      newest: newestListings(entries, 3),
      collectionFloors: collectionFloors(entries),
    }),
    [entries],
  );

  function entryMatches(entry: MarketplaceEntry, id: CollectionId): boolean {
    return filterMarketplaceEntries([entry], { collectionId: id }).length > 0;
  }

  const collectionFilters = useMemo(
    () =>
      MARKETPLACE_COLLECTIONS.map((collection) => {
        const stats = collectionStats(entries, collection);
        const listed = listedCount(
          entries.filter((e) => entryMatches(e, collection.id)),
        );
        return { collection, stats, listed };
      }),
    [entries],
  );

  const visible = useMemo(() => {
    let rows = filterMarketplaceEntries(entries, { collectionId, query });
    if (listedOnly) rows = rows.filter((e) => !!e.listing);
    return sortMarketplaceEntries(rows, sort);
  }, [collectionId, entries, listedOnly, query, sort]);

  function selectCollection(id: CollectionId) {
    if (id === "all") {
      setSearchParams({}, { replace: true });
      return;
    }
    setSearchParams({ collection: id }, { replace: true });
  }

  const activeLoading = listedOnly ? loading : !directoryLoaded;
  const resultLabel = activeLoading
    ? "Loading…"
    : listedOnly
      ? `${visible.length.toLocaleString()} listed`
      : `${visible.length.toLocaleString()} registered`;

  const floorArch = globalStats.floors.Arch;
  const floorUsd = globalStats.floors.Usd;
  const floorBtc = globalStats.floors.Btc;

  return (
    <section className="page-wide explore-page">
      <header className="open-page-header explore-header">
        <div>
          <h1 className="page-title">Explore</h1>
          <p className="page-subtitle">
            Browse registered .arch names and fixed-price on-chain listings.
          </p>
        </div>

        <div className="explore-header-controls">
          <div className="segmented-control" role="group" aria-label="Availability">
            <button
              type="button"
              className={listedOnly ? "segmented-option is-active" : "segmented-option"}
              aria-pressed={listedOnly}
              onClick={() => setListedOnly(true)}
            >
              Listed
            </button>
            <button
              type="button"
              className={!listedOnly ? "segmented-option is-active" : "segmented-option"}
              aria-pressed={!listedOnly}
              onClick={() => setListedOnly(false)}
            >
              All
            </button>
          </div>
          <input
            className="input input-compact explore-search-input"
            placeholder="Filter names or owners"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoComplete="off"
            aria-label="Search names or owners"
          />
          <select
            className="input input-compact explore-sort-select"
            value={sort}
            onChange={(e) => setSort(e.target.value as MarketplaceSort)}
            aria-label="Sort listings"
          >
            <option value="price-asc">Price: low to high</option>
            <option value="price-desc">Price: high to low</option>
            <option value="listed-recent">Newest listings</option>
            <option value="recent">Recently registered</option>
            <option value="name-asc">Name A → Z</option>
            <option value="name-desc">Name Z → A</option>
            <option value="length-asc">Shortest first</option>
            <option value="length-desc">Longest first</option>
          </select>
        </div>
      </header>

      <div className="open-metric-strip" aria-label="Registry overview">
        <div className="open-metric">
          <span className="open-metric-label">Registered</span>
          <span className="open-metric-value mono">
            {!directoryLoaded ? "—" : globalStats.registered.toLocaleString()}
          </span>
        </div>
        <div className="open-metric">
          <span className="open-metric-label">Owners</span>
          <span className="open-metric-value mono">
            {!directoryLoaded ? "—" : globalStats.owners.toLocaleString()}
          </span>
        </div>
        <div className="open-metric">
          <span className="open-metric-label">Listed</span>
          <span className="open-metric-value mono">
            {loading ? "—" : globalStats.listed.toLocaleString()}
          </span>
        </div>
        <div className="open-metric">
          <span className="open-metric-label">Floor</span>
          <span className="open-metric-value mono">
            {loading
              ? "—"
              : !floorArch && !floorUsd && !floorBtc
                ? "—"
                : [floorArch, floorUsd, floorBtc]
                    .filter(Boolean)
                    .map((entry) => formatListingPrice(entry!))
                    .join(" · ")}
          </span>
        </div>
      </div>

      {error ? (
        <StatusNotice
          tone="error"
          title="Could not load registry"
          message="The name index is temporarily unavailable. Try again in a moment."
          detail={error}
        />
      ) : null}

      {!loading && globalStats.listed > 0 ? (
        <section className="hig-section" aria-label="Marketplace highlights">
          <div className="hig-section-header">
            <h2 className="hig-section-title">Market Highlights</h2>
            {pulse.collectionFloors.length > 0 ? (
              <div className="floor-summary-links" aria-label="Collection floors">
                {pulse.collectionFloors.map(({ collectionId: id, entry }) => {
                  const title =
                    MARKETPLACE_COLLECTIONS.find((c) => c.id === id)?.title ?? id;
                  return (
                    <Link
                      key={id}
                      className="floor-summary-link"
                      to={explorePathForCollection(id)}
                    >
                      <span>{title}</span>
                      <span className="mono">{formatListingPrice(entry)}</span>
                    </Link>
                  );
                })}
              </div>
            ) : null}
          </div>
          <div className="hig-group pulse-group">
            <PulseColumn title="Lowest asks" empty="No listings" rows={pulse.lowest} />
            <PulseColumn title="Highest asks" empty="No listings" rows={pulse.highest} />
            <PulseColumn title="Newest" empty="No listings" rows={pulse.newest} />
          </div>
        </section>
      ) : null}

      <div className="collection-tabs" role="tablist" aria-label="Name collections">
        {collectionFilters.map(({ collection, stats, listed }) => {
          const selected = collection.id === collectionId;
          const count = listedOnly ? listed : stats.registered;
          const empty = !activeLoading && count === 0 && collection.id !== "all";
          return (
            <button
              key={collection.id}
              type="button"
              role="tab"
              className={`collection-tab${selected ? " is-selected" : ""}`}
              onClick={() => selectCollection(collection.id)}
              aria-selected={selected}
              disabled={empty}
            >
              <span>{collection.title}</span>
              <span className="collection-tab-count mono">
                {activeLoading
                  ? "—"
                  : listedOnly
                    ? listed.toLocaleString()
                    : formatCapacity(stats.registered, stats.capacity)}
              </span>
            </button>
          );
        })}
      </div>

      <section className="hig-section">
        <div className="hig-section-header">
          <h2 className="hig-section-title">
            {MARKETPLACE_COLLECTIONS.find((c) => c.id === collectionId)?.title ?? "Directory"}
          </h2>
          <span className="hig-section-meta mono">{resultLabel}</span>
        </div>

        <div className="hig-group">
          {!registryStatus.deployed ? (
            <p className="hig-empty-row">
              Mainnet registry deployment is pending.{" "}
              <button
                type="button"
                className="inline-link-btn"
                onClick={() => setActiveNetwork("testnet")}
              >
                Switch to Testnet →
              </button>
            </p>
          ) : activeLoading ? (
            <p className="hig-empty-row">Scanning on-chain name accounts…</p>
          ) : visible.length === 0 ? (
            <p className="hig-empty-row">
              {listedOnly
                ? "No names currently listed in this collection."
                : "No names in this collection yet."}
              {collectionId !== "all" ? (
                <>
                  {" "}
                  <Link className="inline-link" to={explorePathForCollection("all")}>
                    Show all collections
                  </Link>
                </>
              ) : listedOnly ? (
                <>
                  {" "}
                  <button
                    type="button"
                    className="inline-link-btn"
                    onClick={() => setListedOnly(false)}
                  >
                    Browse all registered
                  </button>
                </>
              ) : null}
            </p>
          ) : (
            <>
              <div className="directory-head" aria-hidden="true">
                <span>Name</span>
                <span>Status</span>
                <span>Owner</span>
                <span className="directory-col-price">Price</span>
                <span />
              </div>
              <ul className="hig-list">
                {visible.map((entry) => (
                  <li key={entry.name} className="hig-list-item">
                    <Link className="directory-row" to={viewPathForName(entry.name)}>
                      <span className="directory-name-cell">
                        <span className="directory-name mono">{entry.name}</span>
                        <span className="directory-length">{lengthBadge(entry.name)}</span>
                      </span>
                      <span className="directory-status">
                        <span
                          className={`status-dot ${entry.listing ? "status-dot-success" : "status-dot-muted"}`}
                          aria-hidden="true"
                        />
                        <span>{entry.listing ? "For sale" : "Registered"}</span>
                      </span>
                      <span className="directory-owner mono" title={entry.ownerDisplay}>
                        {shortArchAddress(entry.ownerDisplay)}
                      </span>
                      <span className="directory-price mono">
                        {entry.listing ? formatListingPrice(entry) : "—"}
                      </span>
                      <span className="directory-trailing">
                        {entry.listing ? (
                          <span className="directory-buy-hint">Buy</span>
                        ) : null}
                        <span className="row-chevron" aria-hidden="true">›</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
        {listedOnly && visible.length > 0 ? (
          <p className="hig-section-caption">
            Mixed ARCH, aUSD, and aBTC listings sort by displayed unit amount. Open any name to buy or make an offer.
          </p>
        ) : null}
      </section>
    </section>
  );
}
