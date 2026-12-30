/**
 * Where a teacher was connecting from when asking for approval. A signal for the person
 * who reviews, never a decision: people travel and honest people use VPNs.
 */
export type AccessSignal = { country: string | null; networkAsn: number | null };

export type AccessWarning = "unknown" | "networkUnknown" | "hosting" | "country";

export type CreatorAccess = AccessSignal & { stripeCountry: string | null; warnings: AccessWarning[] };

/**
 * Networks of companies that rent servers or sell VPNs. Nobody browses from a rented
 * server by accident, so a request from one deserves a second look. The list cannot be
 * complete: the screen also shows the network number, for a person to look up.
 *
 * Left out on purpose: Cloudflare (13335), Fastly (54113) and Akamai (36183, 20940),
 * which carry Apple's Private Relay, on by default for many iPhone and Mac owners.
 */
const HOSTING_NETWORKS = new Set([
  // Large clouds: Amazon, Microsoft, Google, Oracle, Alibaba, Tencent, Huawei.
  16509, 14618, 8075, 15169, 396982, 31898, 45102, 134963, 45090, 132203, 133478, 136907, 55990,
  // DigitalOcean, OVH, Hetzner, Vultr, Linode, Contabo, Scaleway, IONOS, netcup, Hostinger.
  14061, 62567, 39690, 133165, 135340, 16276, 24940, 213230, 212317, 215859, 20473, 63949,
  51167, 141995, 40021, 12876, 8560, 197540, 47583,
  // Leaseweb.
  60781, 28753, 30633, 7203, 19148, 27411, 59253, 205544, 396190, 396362, 394380, 395954, 393886, 133752, 134351, 136988,
  // Networks behind the best-known VPN services.
  9009, 212238, 60068, 206092, 136787, 147049, 207137, 272096, 62240, 39351, 62371, 199218, 209854,
  // Smaller server rental companies.
  27176, 8100, 53667, 36352, 19318, 20278, 204770, 210162, 16125, 3842, 3223, 44477, 11878, 13926, 22781, 18779, 18978,
  19531, 20454, 19437, 20860, 21859, 22363, 22552, 23033, 23352, 24961, 36007, 64022, 210329, 142036, 44803, 214036,
  64286, 216071, 48282, 50131, 54290, 55286, 12586, 13213, 7979, 10439, 43350, 49981, 51852, 57169, 58065,
]);

/** Country and network as the host reports them. The IP address is not kept. */
export function readAccessSignal(headers: Headers): AccessSignal {
  const country = headers.get("x-vercel-ip-country")?.trim().toUpperCase() ?? "";
  const network = Number(headers.get("x-vercel-ip-as-number")?.trim() || NaN);
  return {
    country: /^[A-Z]{2}$/.test(country) ? country : null,
    networkAsn: Number.isSafeInteger(network) && network > 0 ? network : null,
  };
}

/** What the reviewer should look at twice. Compares countries of access, never of birth. */
export function accessWarnings(signal: AccessSignal | null, stripeCountry: string | null): AccessWarning[] {
  if (!signal || (!signal.country && !signal.networkAsn)) return ["unknown"];
  const warnings: AccessWarning[] = [];
  // Without the network nobody checked for a rented server: say so instead of staying quiet.
  if (!signal.networkAsn) warnings.push("networkUnknown");
  else if (HOSTING_NETWORKS.has(signal.networkAsn)) warnings.push("hosting");
  if (signal.country && stripeCountry && signal.country !== stripeCountry) warnings.push("country");
  return warnings;
}
