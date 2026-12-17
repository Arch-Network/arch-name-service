import { describe, expect, it } from "vitest";
import {
  clearCachedExploreEntries,
  collectionFloors,
  collectionStats,
  entryMatchesCollection,
  filterMarketplaceEntries,
  labelLength,
  lengthBadge,
  listingPriceSortKey,
  marketplaceFloors,
  newestListings,
  parseCollectionId,
  readCachedExploreEntries,
  sortMarketplaceEntries,
  topListingsByPrice,
  uniqueOwnerCount,
  writeCachedExploreEntries,
  type MarketplaceEntry,
} from "./marketplace";

const entries: MarketplaceEntry[] = [
  { name: "a.arch", ownerDisplay: "owner1", registeredAtSlot: 1n },
  { name: "ab.arch", ownerDisplay: "owner1", registeredAtSlot: 2n },
  { name: "abc.arch", ownerDisplay: "owner2", registeredAtSlot: 3n },
  { name: "abcd.arch", ownerDisplay: "owner3", registeredAtSlot: 4n },
  { name: "alice.arch", ownerDisplay: "owner3", registeredAtSlot: 5n },
];

const listed: MarketplaceEntry[] = [
  {
    name: "cheap.arch",
    ownerDisplay: "a",
    registeredAtSlot: 1n,
    listing: { currency: "Arch", price: 2_500_000_000n, listedAtSlot: 10n },
  },
  {
    name: "mid.arch",
    ownerDisplay: "b",
    registeredAtSlot: 2n,
    listing: { currency: "Btc", price: 3_500_000_000n, listedAtSlot: 30n },
  },
  {
    name: "pricey.arch",
    ownerDisplay: "c",
    registeredAtSlot: 3n,
    listing: { currency: "Arch", price: 9_000_000_000n, listedAtSlot: 20n },
  },
  {
    name: "ab.arch",
    ownerDisplay: "d",
    registeredAtSlot: 4n,
    listing: { currency: "Arch", price: 1_000_000_000n, listedAtSlot: 5n },
  },
  {
    name: "free.arch",
    ownerDisplay: "e",
    registeredAtSlot: 5n,
    listing: null,
  },
];

describe("marketplace helpers", () => {
  it("parses collection ids with a safe default", () => {
    expect(parseCollectionId("3-char")).toBe("3-char");
    expect(parseCollectionId("nope")).toBe("all");
    expect(parseCollectionId(null)).toBe("all");
  });

  it("measures label length from canonical names", () => {
    expect(labelLength("alice.arch")).toBe(5);
    expect(labelLength("ab.arch")).toBe(2);
    expect(lengthBadge("alice.arch")).toBe("5+");
    expect(lengthBadge("abcd.arch")).toBe("4");
  });

  it("filters by collection length buckets", () => {
    expect(entries.filter((e) => entryMatchesCollection(e, "1-char")).map((e) => e.name)).toEqual([
      "a.arch",
    ]);
    expect(entries.filter((e) => entryMatchesCollection(e, "4-char")).map((e) => e.name)).toEqual([
      "abcd.arch",
    ]);
    expect(entries.filter((e) => entryMatchesCollection(e, "5-plus")).map((e) => e.name)).toEqual([
      "alice.arch",
    ]);
  });

  it("counts unique owners and collection stats", () => {
    expect(uniqueOwnerCount(entries)).toBe(3);
    expect(
      collectionStats(entries, {
        id: "all",
        title: "All",
        description: "",
        capacity: null,
      }),
    ).toEqual({ registered: 5, owners: 3, capacity: null });
  });

  it("filters by query and sorts", () => {
    const filtered = filterMarketplaceEntries(entries, {
      collectionId: "all",
      query: "ab",
    });
    expect(filtered.map((e) => e.name)).toEqual(["ab.arch", "abc.arch", "abcd.arch"]);

    expect(
      sortMarketplaceEntries(filtered, "length-desc").map((e) => e.name),
    ).toEqual(["abcd.arch", "abc.arch", "ab.arch"]);
  });

  it("sorts listed prices by human magnitude", () => {
    expect(listingPriceSortKey(listed[0]!.listing!)).toBe(250_000_000n);
    expect(listingPriceSortKey(listed[1]!.listing!)).toBe(3_500_000_000n);
    expect(sortMarketplaceEntries(listed, "price-asc").map((e) => e.name)).toEqual([
      "ab.arch",
      "cheap.arch",
      "pricey.arch",
      "mid.arch",
      "free.arch",
    ]);
    expect(sortMarketplaceEntries(listed, "price-desc").map((e) => e.name)).toEqual([
      "mid.arch",
      "pricey.arch",
      "cheap.arch",
      "ab.arch",
      "free.arch",
    ]);
  });

  it("computes floors, top asks, and newest listings", () => {
    const floors = marketplaceFloors(listed);
    expect(floors.Arch?.name).toBe("ab.arch");
    expect(floors.Btc?.name).toBe("mid.arch");
    expect(topListingsByPrice(listed, "asc", 2).map((e) => e.name)).toEqual([
      "ab.arch",
      "cheap.arch",
    ]);
    expect(topListingsByPrice(listed, "desc", 2).map((e) => e.name)).toEqual([
      "mid.arch",
      "pricey.arch",
    ]);
    expect(newestListings(listed, 3).map((e) => e.name)).toEqual([
      "mid.arch",
      "pricey.arch",
      "cheap.arch",
    ]);
    expect(collectionFloors(listed).map((row) => row.collectionId)).toEqual([
      "2-char",
      "3-char",
      "5-plus",
    ]);
  });

  /**
   * The program stamps every slot as 0, so Explorer timestamps are the only real
   * recency signal and must outrank the slot.
   */
  it("prefers Explorer timestamps over the always-zero slots", () => {
    const zeroSlots: MarketplaceEntry[] = [
      { name: "tree.arch", ownerDisplay: "o", registeredAtSlot: 0n, registeredAt: null },
      {
        name: "matt.arch",
        ownerDisplay: "o",
        registeredAtSlot: 0n,
        registeredAt: Date.parse("2026-07-30T10:42:26Z"),
      },
      {
        name: "1504king.arch",
        ownerDisplay: "o",
        registeredAtSlot: 0n,
        registeredAt: Date.parse("2026-07-31T11:51:25Z"),
      },
    ];

    expect(sortMarketplaceEntries(zeroSlots, "recent").map((e) => e.name)).toEqual([
      "1504king.arch",
      "matt.arch",
      // Undated names sort last rather than being treated as newest.
      "tree.arch",
    ]);
  });

  it("orders newest listings by listing timestamp when slots tie", () => {
    const zeroSlots: MarketplaceEntry[] = [
      {
        name: "old.arch",
        ownerDisplay: "o",
        registeredAtSlot: 0n,
        listing: {
          currency: "Arch",
          price: 1n,
          listedAtSlot: 0n,
          listedAt: Date.parse("2026-07-01T00:00:00Z"),
        },
      },
      {
        name: "new.arch",
        ownerDisplay: "o",
        registeredAtSlot: 0n,
        listing: {
          currency: "Arch",
          price: 2n,
          listedAtSlot: 0n,
          listedAt: Date.parse("2026-07-31T00:00:00Z"),
        },
      },
      {
        name: "undated.arch",
        ownerDisplay: "o",
        registeredAtSlot: 0n,
        listing: { currency: "Arch", price: 3n, listedAtSlot: 0n, listedAt: null },
      },
    ];

    expect(newestListings(zeroSlots, 3).map((e) => e.name)).toEqual([
      "new.arch",
      "old.arch",
      "undated.arch",
    ]);
  });

  it("round-trips explore entries with bigints through localStorage per network", () => {
    clearCachedExploreEntries();
    localStorage.clear();
    const snapshot: MarketplaceEntry[] = [
      {
        name: "satoshi.arch",
        ownerDisplay: "owner1",
        registeredAtSlot: 42n,
        registeredAt: 1700000000000,
        listing: {
          currency: "Arch",
          price: 5_000_000_000n,
          listedAtSlot: 99n,
          listedAt: 1700000005000,
        },
      },
      {
        name: "felix.arch",
        ownerDisplay: "owner2",
        registeredAtSlot: 43n,
        registeredAt: 1700000001000,
        listing: {
          currency: "Usd",
          price: 25_000_000n,
          listedAtSlot: 100n,
          listedAt: 1700000006000,
        },
      },
    ];

    writeCachedExploreEntries("mainnet", snapshot);
    clearCachedExploreEntries("mainnet");

    expect(readCachedExploreEntries("mainnet")).toEqual(snapshot);
    expect(marketplaceFloors(snapshot).Usd?.name).toBe("felix.arch");
    expect(readCachedExploreEntries("testnet")).toBeNull();
  });
});
