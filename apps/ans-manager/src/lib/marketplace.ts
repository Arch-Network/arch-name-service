import type { QuoteCurrency } from "@arch-network/ans-sdk";
import type { AnsNetwork } from "./network";
import { labelFromCanonical } from "./register-handoff";
import { QUOTE_DECIMALS } from "./quote-amount";

export type MarketplaceEntry = {
  name: string;
  ownerDisplay: string;
  registeredAtSlot: bigint;
  /**
   * Registration time (epoch ms) from the Explorer feed. The program stamps
   * `registered_at_slot: 0`, so this is the only real recency signal; null
   * means "outside the indexed window", not "oldest".
   */
  registeredAt?: number | null;
  listing?: {
    currency: QuoteCurrency;
    price: bigint;
    /** Slot when the active listing was created; used for "newest listings". */
    listedAtSlot?: bigint;
    /** Listing time (epoch ms) from the Explorer feed; see `registeredAt`. */
    listedAt?: number | null;
  } | null;
};

export type CollectionId =
  | "all"
  | "1-char"
  | "2-char"
  | "3-char"
  | "4-char"
  | "5-plus";

export type MarketplaceCollection = {
  id: CollectionId;
  title: string;
  description: string;
  /** Estimated namespace size for progress (letters+digits only for short lengths). */
  capacity: number | null;
};

export type MarketplaceSort =
  | "price-asc"
  | "price-desc"
  | "listed-recent"
  | "name-asc"
  | "name-desc"
  | "length-asc"
  | "length-desc"
  | "recent";

export const MARKETPLACE_COLLECTIONS: MarketplaceCollection[] = [
  {
    id: "all",
    title: "All names",
    description: "Every registered .arch name on testnet.",
    capacity: null,
  },
  {
    id: "1-char",
    title: "1 Character",
    description: "Single-character labels — the scarcest set.",
    capacity: 36,
  },
  {
    id: "2-char",
    title: "2 Characters",
    description: "Two-character labels.",
    capacity: 36 ** 2,
  },
  {
    id: "3-char",
    title: "3 Characters",
    description: "Three-character labels.",
    capacity: 36 ** 3,
  },
  {
    id: "4-char",
    title: "4 Characters",
    description: "Four-character labels — SNS-style short names.",
    capacity: 36 ** 4,
  },
  {
    id: "5-plus",
    title: "5+ Characters",
    description: "Longer readable identities.",
    capacity: null,
  },
];

export function parseCollectionId(raw: string | null | undefined): CollectionId {
  switch (raw) {
    case "1-char":
    case "2-char":
    case "3-char":
    case "4-char":
    case "5-plus":
    case "all":
      return raw;
    default:
      return "all";
  }
}

export function labelLength(name: string): number {
  try {
    return labelFromCanonical(name).length;
  } catch {
    const trimmed = name.trim().toLowerCase();
    if (trimmed.endsWith(".arch")) return Math.max(0, trimmed.length - ".arch".length);
    return trimmed.length;
  }
}

export function lengthBadge(name: string): string {
  const len = labelLength(name);
  return len >= 5 ? "5+" : `${len}`;
}

/**
 * Sort key from the human-readable amount (display units × 1e8).
 * Mixed ARCH/aBTC ranks by magnitude until a real FX oracle exists.
 */
export function listingPriceSortKey(
  listing: NonNullable<MarketplaceEntry["listing"]>,
): bigint {
  const decimals = QUOTE_DECIMALS[listing.currency];
  const scale = 10n ** BigInt(decimals);
  return (listing.price * 100_000_000n) / scale;
}

export function entryMatchesCollection(
  entry: MarketplaceEntry,
  collectionId: CollectionId,
): boolean {
  if (collectionId === "all") return true;
  const len = labelLength(entry.name);
  switch (collectionId) {
    case "1-char":
      return len === 1;
    case "2-char":
      return len === 2;
    case "3-char":
      return len === 3;
    case "4-char":
      return len === 4;
    case "5-plus":
      return len >= 5;
    default:
      return true;
  }
}

export function uniqueOwnerCount(entries: ReadonlyArray<MarketplaceEntry>): number {
  return new Set(entries.map((e) => e.ownerDisplay)).size;
}

export function collectionStats(
  entries: ReadonlyArray<MarketplaceEntry>,
  collection: MarketplaceCollection,
): { registered: number; owners: number; capacity: number | null } {
  const filtered = entries.filter((e) => entryMatchesCollection(e, collection.id));
  return {
    registered: filtered.length,
    owners: uniqueOwnerCount(filtered),
    capacity: collection.capacity,
  };
}

export function filterMarketplaceEntries(
  entries: ReadonlyArray<MarketplaceEntry>,
  opts: {
    collectionId: CollectionId;
    query?: string;
  },
): MarketplaceEntry[] {
  const q = opts.query?.trim().toLowerCase() ?? "";
  return entries.filter((entry) => {
    if (!entryMatchesCollection(entry, opts.collectionId)) return false;
    if (!q) return true;
    return (
      entry.name.toLowerCase().includes(q) ||
      entry.ownerDisplay.toLowerCase().includes(q)
    );
  });
}

function compareBigint(a: bigint, b: bigint): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

/**
 * Newest-first by epoch ms, with unknown timestamps sorted last.
 *
 * Returns 0 when neither side has a timestamp so the caller can fall through to
 * its next key — an unindexed name must not outrank a dated one.
 */
function compareRecency(
  a: number | null | undefined,
  b: number | null | undefined,
): number {
  const aKnown = typeof a === "number" && Number.isFinite(a);
  const bKnown = typeof b === "number" && Number.isFinite(b);
  if (!aKnown && !bKnown) return 0;
  if (!aKnown) return 1;
  if (!bKnown) return -1;
  return b! - a!;
}

export function sortMarketplaceEntries(
  entries: ReadonlyArray<MarketplaceEntry>,
  sort: MarketplaceSort,
): MarketplaceEntry[] {
  const next = [...entries];
  next.sort((a, b) => {
    switch (sort) {
      case "price-asc":
      case "price-desc": {
        const aKey = a.listing ? listingPriceSortKey(a.listing) : null;
        const bKey = b.listing ? listingPriceSortKey(b.listing) : null;
        if (aKey === null && bKey === null) return a.name.localeCompare(b.name);
        if (aKey === null) return 1;
        if (bKey === null) return -1;
        const d = compareBigint(aKey, bKey);
        if (d !== 0) return sort === "price-asc" ? d : -d;
        return a.name.localeCompare(b.name);
      }
      case "listed-recent": {
        const byTime = compareRecency(a.listing?.listedAt, b.listing?.listedAt);
        if (byTime !== 0) return byTime;
        const aSlot = a.listing?.listedAtSlot ?? null;
        const bSlot = b.listing?.listedAtSlot ?? null;
        if (aSlot === null && bSlot === null) return a.name.localeCompare(b.name);
        if (aSlot === null) return 1;
        if (bSlot === null) return -1;
        const d = compareBigint(bSlot, aSlot);
        return d !== 0 ? d : a.name.localeCompare(b.name);
      }
      case "name-desc":
        return a.name > b.name ? -1 : a.name < b.name ? 1 : 0;
      case "length-asc": {
        const d = labelLength(a.name) - labelLength(b.name);
        return d !== 0 ? d : a.name.localeCompare(b.name);
      }
      case "length-desc": {
        const d = labelLength(b.name) - labelLength(a.name);
        return d !== 0 ? d : a.name.localeCompare(b.name);
      }
      case "recent": {
        const byTime = compareRecency(a.registeredAt, b.registeredAt);
        if (byTime !== 0) return byTime;
        const d = compareBigint(b.registeredAtSlot, a.registeredAtSlot);
        return d !== 0 ? d : a.name.localeCompare(b.name);
      }
      case "name-asc":
      default:
        return a.name.localeCompare(b.name);
    }
  });
  return next;
}

export function listedCount(entries: ReadonlyArray<MarketplaceEntry>): number {
  return entries.filter((e) => !!e.listing).length;
}

export function listedEntries(
  entries: ReadonlyArray<MarketplaceEntry>,
): MarketplaceEntry[] {
  return entries.filter((e) => !!e.listing);
}

/** Lowest active ask per quote currency. Mixed books stay separate until FX exists. */
export function marketplaceFloors(
  entries: ReadonlyArray<MarketplaceEntry>,
): Partial<Record<QuoteCurrency, MarketplaceEntry>> {
  const floors: Partial<Record<QuoteCurrency, MarketplaceEntry>> = {};
  for (const entry of listedEntries(entries)) {
    const listing = entry.listing!;
    const current = floors[listing.currency];
    if (!current || listing.price < current.listing!.price) {
      floors[listing.currency] = entry;
    }
  }
  return floors;
}

export function topListingsByPrice(
  entries: ReadonlyArray<MarketplaceEntry>,
  direction: "asc" | "desc",
  limit = 3,
): MarketplaceEntry[] {
  return sortMarketplaceEntries(listedEntries(entries), direction === "asc" ? "price-asc" : "price-desc").slice(
    0,
    Math.max(0, limit),
  );
}

export function newestListings(
  entries: ReadonlyArray<MarketplaceEntry>,
  limit = 3,
): MarketplaceEntry[] {
  return sortMarketplaceEntries(listedEntries(entries), "listed-recent").slice(
    0,
    Math.max(0, limit),
  );
}

/** Per-length-bucket floor when that collection has at least one active listing. */
export function collectionFloors(
  entries: ReadonlyArray<MarketplaceEntry>,
): Array<{ collectionId: CollectionId; entry: MarketplaceEntry }> {
  const out: Array<{ collectionId: CollectionId; entry: MarketplaceEntry }> = [];
  for (const collection of MARKETPLACE_COLLECTIONS) {
    if (collection.id === "all") continue;
    const cheapest = topListingsByPrice(
      entries.filter((e) => entryMatchesCollection(e, collection.id)),
      "asc",
      1,
    )[0];
    if (cheapest) out.push({ collectionId: collection.id, entry: cheapest });
  }
  return out;
}

export function explorePathForCollection(collectionId: CollectionId = "all"): string {
  if (collectionId === "all") return "/explore";
  return `/explore?collection=${encodeURIComponent(collectionId)}`;
}

const EXPLORE_CACHE_PREFIX = "ans-explore-entries-v1:";
const exploreMemoryCache = new Map<AnsNetwork, MarketplaceEntry[]>();

type SerializedMarketplaceEntry = {
  name: string;
  ownerDisplay: string;
  registeredAtSlot: string;
  registeredAt?: number | null;
  listing?: {
    currency: QuoteCurrency;
    price: string;
    listedAtSlot?: string;
    listedAt?: number | null;
  } | null;
};

function serializeEntry(entry: MarketplaceEntry): SerializedMarketplaceEntry {
  return {
    name: entry.name,
    ownerDisplay: entry.ownerDisplay,
    registeredAtSlot: entry.registeredAtSlot.toString(),
    registeredAt: entry.registeredAt ?? null,
    listing: entry.listing
      ? {
          currency: entry.listing.currency,
          price: entry.listing.price.toString(),
          listedAtSlot: entry.listing.listedAtSlot?.toString(),
          listedAt: entry.listing.listedAt ?? null,
        }
      : null,
  };
}

function deserializeEntry(raw: unknown): MarketplaceEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<SerializedMarketplaceEntry>;
  if (
    typeof item.name !== "string" ||
    typeof item.ownerDisplay !== "string" ||
    typeof item.registeredAtSlot !== "string"
  ) {
    return null;
  }
  let listing: MarketplaceEntry["listing"] = null;
  if (item.listing && typeof item.listing === "object") {
    const l = item.listing;
    if (
      (l.currency !== "Arch" && l.currency !== "Btc" && l.currency !== "Usd") ||
      typeof l.price !== "string"
    ) {
      return null;
    }
    listing = {
      currency: l.currency,
      price: BigInt(l.price),
      listedAtSlot:
        typeof l.listedAtSlot === "string" ? BigInt(l.listedAtSlot) : undefined,
      listedAt: typeof l.listedAt === "number" ? l.listedAt : null,
    };
  }
  return {
    name: item.name,
    ownerDisplay: item.ownerDisplay,
    registeredAtSlot: BigInt(item.registeredAtSlot),
    registeredAt: typeof item.registeredAt === "number" ? item.registeredAt : null,
    listing,
  };
}

/** Read the last-known Explore directory for `network` (memory, then localStorage). */
export function readCachedExploreEntries(
  network: AnsNetwork,
): MarketplaceEntry[] | null {
  const inMemory = exploreMemoryCache.get(network);
  if (inMemory) return inMemory;
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(`${EXPLORE_CACHE_PREFIX}${network}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const entries: MarketplaceEntry[] = [];
    for (const item of parsed) {
      const decoded = deserializeEntry(item);
      if (decoded) entries.push(decoded);
    }
    exploreMemoryCache.set(network, entries);
    return entries;
  } catch {
    return null;
  }
}

/** Persist the Explore directory snapshot for instant subsequent renders. */
export function writeCachedExploreEntries(
  network: AnsNetwork,
  entries: MarketplaceEntry[],
): void {
  exploreMemoryCache.set(network, entries);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(
        `${EXPLORE_CACHE_PREFIX}${network}`,
        JSON.stringify(entries.map(serializeEntry)),
      );
    }
  } catch {
    // Private browsing or quota errors must never block the UI.
  }
}

/** Clear in-memory Explore cache (primarily for tests). */
export function clearCachedExploreEntries(network?: AnsNetwork): void {
  if (network) {
    exploreMemoryCache.delete(network);
  } else {
    exploreMemoryCache.clear();
  }
}
