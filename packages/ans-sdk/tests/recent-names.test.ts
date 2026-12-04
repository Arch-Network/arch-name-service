import { describe, expect, it, vi } from "vitest";
import { AnsClient, selectRecentNames } from "../src/client/ans-client.js";
import { encodeListingAccount, encodeNameAccount } from "../src/codec/state.js";
import { TESTNET_MANIFEST } from "../src/config/testnet.js";
import {
  LISTING_ACCOUNT_DISCRIMINATOR,
  NAME_ACCOUNT_DISCRIMINATOR,
  STATE_VERSION,
} from "../src/constants.js";
import { deriveListingAddress, deriveNameAddress } from "../src/derive.js";
import { hexToBytes } from "../src/hex.js";
import { nameHash } from "../src/name.js";
import type { AnsTransport } from "../src/transport/types.js";
import type { NameAccount } from "../src/types.js";

function name(label: string, slot: bigint): { name: string; account: NameAccount } {
  return {
    name: `${label}.arch`,
    account: {
      header: {
        discriminator: new Uint8Array(8),
        initialized: true,
        stateVersion: 1,
      },
      nameHash: new Uint8Array(32),
      canonicalLabel: label,
      owner: new Uint8Array(32),
      registeredAtSlot: slot,
      expiresAtSlot: 0n,
      recordEpoch: 1n,
      primaryBindingNonce: 0n,
    },
  };
}

describe("selectRecentNames", () => {
  it("orders by registeredAtSlot descending and caps the list", () => {
    const entries = [name("old", 10n), name("mid", 20n), name("new", 30n)];
    expect(selectRecentNames(entries, 2).map((e) => e.name)).toEqual([
      "new.arch",
      "mid.arch",
    ]);
  });

  it("breaks slot ties by name descending and ignores non-positive limits", () => {
    const entries = [name("b", 5n), name("a", 5n), name("c", 1n)];
    expect(selectRecentNames(entries, 2).map((e) => e.name)).toEqual([
      "b.arch",
      "a.arch",
    ]);
    expect(selectRecentNames(entries, 0)).toEqual([]);
    expect(selectRecentNames(entries, -3)).toEqual([]);
  });

  it("with all-zero slots, returns Z→A (reverse of alphabetical)", () => {
    const entries = [name("brian", 0n), name("test", 0n), name("alice", 0n)];
    expect(selectRecentNames(entries, 3).map((e) => e.name)).toEqual([
      "test.arch",
      "brian.arch",
      "alice.arch",
    ]);
  });
});

describe("AnsClient.listNameAccounts deduplication", () => {
  it("coalesces concurrent listNameAccounts calls into one getProgramAccounts RPC", async () => {
    const getProgramAccounts = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 10));
      return [];
    });
    const transport: AnsTransport = {
      readAccountInfo: vi.fn(),
      getProgramAccounts,
      getCurrentSlot: vi.fn(),
      getBestBlockHash: vi.fn(),
      sendTransaction: vi.fn(),
      getProcessedTransaction: vi.fn(),
    };
    const client = new AnsClient(TESTNET_MANIFEST, transport);

    await Promise.all([client.listNameAccounts(), client.listNameAccounts()]);

    expect(getProgramAccounts).toHaveBeenCalledTimes(1);
  });

  it("listActiveListings resolves names via getMultipleAccounts instead of scanning all names", async () => {
    const programId = hexToBytes(TESTNET_MANIFEST.programId);
    const hash = nameHash("satoshi.arch");
    const listingPda = deriveListingAddress(programId, TESTNET_MANIFEST.namespace, hash);
    const namePda = deriveNameAddress(programId, TESTNET_MANIFEST.namespace, hash);
    const seller = new Uint8Array(32).fill(7);

    const listingData = encodeListingAccount({
      header: {
        discriminator: LISTING_ACCOUNT_DISCRIMINATOR,
        initialized: true,
        stateVersion: STATE_VERSION,
      },
      nameHash: hash,
      seller,
      currency: "Arch",
      price: 1_000_000_000n,
      createdAtSlot: 0n,
      active: true,
    });
    const nameData = encodeNameAccount({
      header: {
        discriminator: NAME_ACCOUNT_DISCRIMINATOR,
        initialized: true,
        stateVersion: STATE_VERSION,
      },
      nameHash: hash,
      canonicalLabel: "satoshi",
      owner: seller,
      registeredAtSlot: 0n,
      expiresAtSlot: 0n,
      recordEpoch: 1n,
      primaryBindingNonce: 0n,
    });

    const getProgramAccounts = vi.fn(async () => [
      {
        pubkey: listingPda,
        account: { data: listingData, owner: programId, lamports: 1, isExecutable: false },
      },
    ]);
    const getMultipleAccounts = vi.fn(async () => [
      { data: nameData, owner: programId, lamports: 1, isExecutable: false },
    ]);
    const transport: AnsTransport = {
      readAccountInfo: vi.fn(),
      getMultipleAccounts,
      getProgramAccounts,
      getCurrentSlot: vi.fn(),
      getBestBlockHash: vi.fn(),
      sendTransaction: vi.fn(),
      getProcessedTransaction: vi.fn(),
    };
    const client = new AnsClient(TESTNET_MANIFEST, transport);

    const listings = await client.listActiveListings();

    expect(listings).toHaveLength(1);
    expect(listings[0]!.name).toBe("satoshi.arch");
    // Only 1 GPA (for listings), NOT a second GPA for all name accounts.
    expect(getProgramAccounts).toHaveBeenCalledTimes(1);
    expect(getMultipleAccounts).toHaveBeenCalledWith([namePda]);
  });
});
