import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  AnsError,
  TEXT_RECORD_CATALOG,
  canonicalizeName,
  type PricingConfig,
} from "@arch-network/ans-sdk";
import bs58 from "bs58";
import { ExplorerLink } from "../components/ExplorerLink";
import { ReadOnlyRecordGroups } from "../components/ReadOnlyRecordGroups";
import { StatusNotice } from "../components/StatusNotice";
import { ansClient } from "../lib/ans";
import { shortArchAddress } from "../lib/arch-identity";
import {
  getActiveNetwork,
  getActiveRegistryStatus,
  setActiveNetwork,
} from "../lib/network";
import {
  EMPTY_REGISTRY_TIMELINE,
  fetchRegistryTimeline,
  orderNamesByRegistration,
  readCachedRecentNames,
  writeCachedRecentNames,
} from "../lib/registry-activity";
import { loadNameProfile } from "../lib/name-profile";
import {
  registerPathForLabel,
  viewPathForName,
} from "../lib/register-handoff";
import { formatAnnualPriceTag } from "../lib/registration-pricing";

type ExtraRecord = { id: string; label: string; value: string };

type RecentName = {
  name: string;
  ownerDisplay: string;
  /** Epoch ms; null when outside the Explorer's indexed window. */
  registeredAt: number | null;
};

const RECENT_LIMIT = 12;
/** An open tab should pick up new registrations without a reload. */
const RECENT_REFRESH_MS = 30_000;

const AGE_UNITS: Array<[label: string, ms: number]> = [
  ["d", 86_400_000],
  ["h", 3_600_000],
  ["m", 60_000],
];

function formatRegisteredCount(shown: number, total: number | null): string {
  if (total === null) return `${shown} ${shown === 1 ? "name" : "names"}`;
  const label = total === 1 ? "name" : "names";
  if (shown < total) return `${shown} of ${total.toLocaleString()} ${label}`;
  return `${total.toLocaleString()} ${label}`;
}

function formatAge(at: number | null): string {
  if (at === null) return "";
  const elapsed = Date.now() - at;
  if (elapsed < 60_000) return "just now";
  for (const [label, ms] of AGE_UNITS) {
    if (elapsed >= ms) return `${Math.floor(elapsed / ms)}${label} ago`;
  }
  return "";
}

export function SearchView() {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [availableName, setAvailableName] = useState<string | null>(null);
  const [owner, setOwner] = useState<string | null>(null);
  const [canonical, setCanonical] = useState<string | null>(null);
  const [extraRecords, setExtraRecords] = useState<ExtraRecord[]>([]);
  const [showMore, setShowMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [pricing, setPricing] = useState<PricingConfig | null>(null);
  const network = getActiveNetwork();
  const registryStatus = getActiveRegistryStatus(network);

  useEffect(() => {
    if (!registryStatus.deployed) {
      setPricing(null);
      return;
    }
    let cancelled = false;
    ansClient
      .fetchPricingConfig()
      .then((loaded) => {
        if (!cancelled) setPricing(loaded);
      })
      .catch(() => {
        if (!cancelled) setPricing(null);
      });
    return () => {
      cancelled = true;
    };
  }, [network, registryStatus.deployed]);
  const initialCache = registryStatus.deployed ? readCachedRecentNames(network) : null;
  const [recent, setRecent] = useState<RecentName[]>(() => initialCache?.recent ?? []);
  const [totalNames, setTotalNames] = useState<number | null>(
    () => initialCache?.totalNames ?? null,
  );
  const [recentLoading, setRecentLoading] = useState(
    () => registryStatus.deployed && initialCache === null,
  );
  const [recentError, setRecentError] = useState<string | null>(null);

  useEffect(() => {
    if (!registryStatus.deployed) {
      setRecent([]);
      setTotalNames(0);
      setRecentLoading(false);
      setRecentError(null);
      return;
    }
    let cancelled = false;
    let first = true;
    const hasInitialCache = readCachedRecentNames(network) !== null;

    async function load() {
      const isFirst = first;
      first = false;
      if (!isFirst && document.hidden) return;
      if (isFirst && !hasInitialCache) {
        setRecentLoading(true);
        setRecentError(null);
      }

      let onChainSettled = false;
      let paintedFromFeed = false;

      // Fast path: 1 small Explorer REST page (~30 rows) already carries the
      // newest registrations, timestamps, and registrant keys — render them
      // immediately without waiting on a full get_program_accounts scan.
      const timelinePromise = fetchRegistryTimeline({
        pages: 2,
        pageSize: 30,
        stopAfterRegistrations: RECENT_LIMIT,
      })
        .then((timeline) => {
          if (!cancelled && !onChainSettled && timeline.registrations.length > 0) {
            const fastRows: RecentName[] = timeline.registrations
              .slice(0, RECENT_LIMIT)
              .map((reg) => ({
                name: reg.name,
                ownerDisplay: reg.ownerDisplay ?? "",
                registeredAt: reg.at,
              }));
            paintedFromFeed = true;
            setRecent(fastRows);
            setRecentError(null);
            setRecentLoading(false);
          }
          return timeline;
        })
        .catch(() => EMPTY_REGISTRY_TIMELINE);

      // Authoritative pass: reconcile current owners (in case a name was
      // transferred since registration), backfill if the feed window was short,
      // and populate the total registered count.
      try {
        const [rows, timeline] = await Promise.all([
          ansClient.listNameAccounts(),
          timelinePromise,
        ]);
        onChainSettled = true;
        if (cancelled) return;
        const named = rows.map((entry) => ({
          name: entry.name,
          ownerDisplay: bs58.encode(entry.account.owner),
          registeredAt: timeline.registeredAtByName.get(entry.name) ?? null,
        }));
        const ordered = orderNamesByRegistration(
          named,
          timeline.registeredAtByName,
          RECENT_LIMIT,
        );
        setRecent(ordered);
        setTotalNames(rows.length);
        setRecentError(null);
        writeCachedRecentNames(network, { recent: ordered, totalNames: rows.length });
      } catch (err) {
        onChainSettled = true;
        await timelinePromise;
        if (cancelled || !isFirst || paintedFromFeed || hasInitialCache) return;
        setRecentError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled && isFirst) setRecentLoading(false);
      }
    }

    void load();
    const timer = window.setInterval(() => void load(), RECENT_REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [network, registryStatus.deployed]);

  async function onSearch(event: React.FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError(null);
    setOwner(null);
    setStatus(null);
    setAvailableName(null);
    setCanonical(null);
    setExtraRecords([]);
    setShowMore(false);
    try {
      const input = query.includes(".") ? query.trim() : `${query.trim()}.arch`;
      const name = canonicalizeName(input.toLowerCase());
      const { profile } = await loadNameProfile(name, null);
      if (!profile) {
        setAvailableName(name);
        setStatus(`${name} is available to register.`);
        return;
      }
      setOwner(profile.ownerDisplay);
      setCanonical(name);
      setStatus(`${name} is registered.`);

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
        if (value) {
          extras.push({ id: spec.key, label: spec.label, value });
        }
      }
      setExtraRecords(extras);
    } catch (err) {
      if (err instanceof AnsError) {
        setError(err.message && err.message !== err.code ? `${err.code}: ${err.message}` : err.code);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError(String(err));
      }
    } finally {
      setLoading(false);
    }
  }

  const resultName = availableName ?? canonical;

  return (
    <section className="spotlight-page">
      <div className="spotlight-hero">
        <h1 className="spotlight-title">Claim your .arch identity</h1>
        <p className="spotlight-subtitle">
          Search the Arch registry, register a permanent name, and map your on-chain addresses.
        </p>

        <form className="spotlight-form" onSubmit={(e) => void onSearch(e)}>
          <label className="sr-only" htmlFor="name">Search .arch name</label>
          <div className="spotlight-field">
            <svg
              className="spotlight-icon"
              viewBox="0 0 20 20"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="8.75" cy="8.75" r="5.75" />
              <path d="m13 13 4 4" />
            </svg>
            <input
              id="name"
              className="spotlight-input mono"
              placeholder="alice"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              aria-describedby="search-help"
            />
            <span className="spotlight-suffix mono" aria-hidden="true">.arch</span>
            <button
              type="submit"
              className="btn btn-primary spotlight-submit"
              disabled={loading || !query.trim()}
            >
              {loading ? "Checking…" : "Search"}
            </button>
          </div>
          <p className="spotlight-caption" id="search-help">
            No wallet required to check availability.
          </p>
        </form>

        {status && resultName ? (
          <div className="spotlight-result hig-group" role="status" aria-live="polite">
            <div className="spotlight-result-row">
              <div className="spotlight-result-main">
                <span className="spotlight-result-name mono">{resultName}</span>
                <span className="spotlight-result-meta">
                  <span
                    className={`status-dot ${availableName ? "status-dot-success" : "status-dot-active"}`}
                    aria-hidden="true"
                  />
                  {availableName ? (
                    <span>
                      Available ·{" "}
                      {pricing && formatAnnualPriceTag(pricing, availableName)
                        ? `${formatAnnualPriceTag(pricing, availableName)}`
                        : "Annual registration"}
                    </span>
                  ) : (
                    <span>
                      Registered
                      {owner ? (
                        <>
                          {" · Owner "}
                          <ExplorerLink
                            kind="account"
                            value={owner}
                            className="mono"
                          />
                        </>
                      ) : null}
                    </span>
                  )}
                </span>
              </div>

              <div className="spotlight-result-actions">
                {!availableName && extraRecords.length > 0 ? (
                  <button
                    type="button"
                    className="inline-action-btn"
                    onClick={() => setShowMore((v) => !v)}
                    aria-expanded={showMore}
                  >
                    {showMore ? "Hide records" : `Records (${extraRecords.length})`}
                  </button>
                ) : null}
                {availableName ? (
                  <Link
                    className="btn btn-primary btn-small"
                    to={registerPathForLabel(availableName)}
                  >
                    Register
                  </Link>
                ) : canonical ? (
                  <Link
                    className="btn btn-secondary btn-small"
                    to={viewPathForName(canonical)}
                  >
                    View
                  </Link>
                ) : null}
              </div>
            </div>

            {showMore && extraRecords.length > 0 ? (
              <div className="spotlight-result-records">
                <ReadOnlyRecordGroups records={extraRecords} flat />
              </div>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <div className="spotlight-error">
            <StatusNotice
              tone="error"
              title="Search failed"
              message="The name could not be checked right now."
              detail={error}
            />
          </div>
        ) : null}
      </div>

      <section className="hig-section spotlight-recent" aria-live="polite">
        <div className="hig-section-header">
          <h2 className="hig-section-title">Latest Registrations</h2>
          <div className="hig-section-right">
            {!recentLoading && !recentError ? (
              <span
                className="hig-section-meta mono"
                title={
                  totalNames === null
                    ? undefined
                    : `${totalNames.toLocaleString()} .arch ${totalNames === 1 ? "name" : "names"} registered`
                }
              >
                {formatRegisteredCount(recent.length, totalNames)}
              </span>
            ) : null}
            <Link className="inline-link" to="/explore">
              Explore all →
            </Link>
          </div>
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
          ) : recentLoading ? (
            <p className="hig-empty-row">Loading recent registrations…</p>
          ) : recentError ? (
            <p className="hig-empty-row">Recent registrations are temporarily unavailable.</p>
          ) : recent.length === 0 ? (
            <p className="hig-empty-row">No names registered yet.</p>
          ) : (
            <ul className="hig-list">
              {recent.map((entry) => (
                <li key={entry.name} className="hig-list-item">
                  <Link className="recent-row-link" to={viewPathForName(entry.name)}>
                    <span className="recent-row-name mono">{entry.name}</span>
                    <span className="recent-row-right">
                      {entry.registeredAt !== null ? (
                        <time
                          className="recent-row-age"
                          dateTime={new Date(entry.registeredAt).toISOString()}
                        >
                          {formatAge(entry.registeredAt)}
                        </time>
                      ) : null}
                      {entry.ownerDisplay ? (
                        <span className="recent-row-owner mono" title={entry.ownerDisplay}>
                          {shortArchAddress(entry.ownerDisplay)}
                        </span>
                      ) : null}
                      <span className="row-chevron" aria-hidden="true">›</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </section>
  );
}
