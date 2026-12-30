import { describe, expect, it } from "vitest";

import { accessWarnings, readAccessSignal } from "./access-signal";

const headers = (country?: string, network?: string) => new Headers({
  ...(country === undefined ? {} : { "x-vercel-ip-country": country }),
  ...(network === undefined ? {} : { "x-vercel-ip-as-number": network }),
});

describe("where an approval request came from", () => {
  it("reads country and network, and nothing it cannot trust", () => {
    expect(readAccessSignal(headers("gb", "27176"))).toEqual({ country: "GB", networkAsn: 27176 });
    expect(readAccessSignal(headers())).toEqual({ country: null, networkAsn: null });
    expect(readAccessSignal(headers("United Kingdom", "AS27176"))).toEqual({ country: null, networkAsn: null });
    expect(readAccessSignal(headers("", "0"))).toEqual({ country: null, networkAsn: null });
  });

  it("stays quiet for a home connection in the country of the Stripe account", () => {
    expect(accessWarnings({ country: "US", networkAsn: 7922 }, "US")).toEqual([]);
    // Stripe not connected yet: there is no country to compare.
    expect(accessWarnings({ country: "BR", networkAsn: 28573 }, null)).toEqual([]);
  });

  it("points at a rented server or VPN even with the right country", () => {
    expect(accessWarnings({ country: "GB", networkAsn: 27176 }, "GB")).toEqual(["hosting"]);
  });

  it("points at a country other than the Stripe account's", () => {
    expect(accessWarnings({ country: "FR", networkAsn: 3215 }, "GB")).toEqual(["country"]);
    expect(accessWarnings({ country: "FR", networkAsn: 9009 }, "GB")).toEqual(["hosting", "country"]);
  });

  it("does not take a missing record for a clean one", () => {
    expect(accessWarnings(null, "GB")).toEqual(["unknown"]);
    expect(accessWarnings({ country: null, networkAsn: null }, "GB")).toEqual(["unknown"]);
    // The country alone says nothing about a rented server.
    expect(accessWarnings({ country: "GB", networkAsn: null }, "GB")).toEqual(["networkUnknown"]);
    expect(accessWarnings({ country: "FR", networkAsn: null }, "GB")).toEqual(["networkUnknown", "country"]);
  });

  it.each([13335, 54113, 36183, 20940])("does not flag Apple's Private Relay (%i)", (networkAsn) => {
    expect(accessWarnings({ country: "US", networkAsn }, "US")).toEqual([]);
  });
});
