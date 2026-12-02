import type { HassEntity } from "../core/types";
import { isLikelyOmadaTrackerByAttrs } from "../adapters/omada";
import {
  isTrackerStateOnline,
  normalizeBand,
  normalizeConnection,
  normalizeMac,
  plainApName,
  type MappedTrackerRow,
} from "../adapters/tplink";

const BAND_LABELS = { "2g": "2G", "5g": "5G", "6g": "6G" } as const;

const isWirelessAccessPointTracker = (state: HassEntity): boolean => {
  if (!isLikelyOmadaTrackerByAttrs(state) || !isTrackerStateOnline(state.state)) return false;
  const attrs = state.attributes as Record<string, unknown>;
  if (attrs.wireless === false) return false;
  const type = String(attrs.connection_type ?? "").toLowerCase();
  if (type && type !== "wireless") return false;
  return Boolean(attrs.connected_ap ?? attrs.ap_name ?? attrs.ssid);
};

/**
 * A router only sees the cable of an access point that is connected to it (an Omada EAP, for
 * example), so every client of that access point shows up on the router as "wired". When another
 * integration tracks the same client (same MAC, else same IP) as wireless on an access point, the
 * row shows that instead: its network, its band and the access point it is connected to.
 * Rows that are not wired, and clients no access point reports, are left as they are.
 */
export const resolveAccessPointClients = <T extends MappedTrackerRow>(
  rows: T[],
  states: Record<string, HassEntity>,
): T[] => {
  const byMac = new Map<string, HassEntity>();
  const byIp = new Map<string, HassEntity>();
  for (const state of Object.values(states)) {
    if (!isWirelessAccessPointTracker(state)) continue;
    const attrs = state.attributes as Record<string, unknown>;
    const mac = normalizeMac(String(attrs.mac ?? attrs.mac_address ?? ""));
    if (mac) byMac.set(mac, state);
    const ip = String(attrs.ip ?? attrs.ip_address ?? "").trim();
    if (ip) byIp.set(ip, state);
  }
  if (byMac.size === 0 && byIp.size === 0) return rows;

  return rows.map((row) => {
    if (row.connectionType !== "wired" || row.meshRole) return row;
    const source =
      (row.macNormalized ? byMac.get(row.macNormalized) : undefined) ??
      (row.ip && row.ip !== "—" ? byIp.get(row.ip) : undefined);
    if (!source) return row;
    const attrs = source.attributes as Record<string, unknown>;
    const ssid = String(attrs.ssid ?? "").trim();
    const network = normalizeConnection(ssid);
    // Access points report "5 GHz"; the router helper expects "5G", so drop the spaces first.
    const bandType = normalizeBand(String(attrs.band ?? attrs.radio ?? "").replace(/\s+/g, ""));
    const apName = plainApName(attrs.connected_ap ?? attrs.ap_name);
    return {
      ...row,
      connection: ssid || "Wi-Fi",
      connectionType: network === "unknown" || network === "wired" ? "wifi" : network,
      band: bandType === "unknown" ? row.band : BAND_LABELS[bandType],
      bandType: bandType === "unknown" ? row.bandType : bandType,
      apName: apName ?? row.apName,
      apNameValue: apName ?? row.apNameValue,
      apIsMainNode: apName ? false : row.apIsMainNode,
    };
  });
};
