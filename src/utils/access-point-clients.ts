import type { HassEntity } from "../core/types";
import { mapOmadaStateToRow } from "../adapters/omada";
import {
  isTrackerStateOnline,
  mapTrackerStateToRow,
  normalizeConnection,
  normalizeMac,
  plainApName,
  type BandType,
  type MappedTrackerRow,
} from "../adapters/tplink";

const BAND_LABELS = { "2g": "2G", "5g": "5G", "6g": "6G" } as const;

// Attribute names used for the same fact by different integrations. A source tracker is
// recognised by what it reports, not by the integration that created it.
const MAC_KEYS = ["mac", "mac_address", "macaddr", "macaddress", "client_mac"];
const SSID_KEYS = ["ssid", "essid", "wifi_ssid", "ssid_name", "wifi_network"];
const AP_KEYS = [
  "connected_ap",
  "ap_name",
  "access_point",
  "ap",
  "ap_hostname",
  "deco_device",
  "node_name",
];
const BAND_KEYS = ["band", "radio", "wifi_band", "frequency", "channel_band"];
const LINK_KEYS = ["connection_type", "connection", "connectionType", "wire_type", "link_type", "type"];
const INTERFACE_KEYS = ["interface", "network", "wlan_type"];

// Row fields the router cannot know for a client behind an access point: the client's radio link
// and what the access point reports about it. Each group (display text, value, colour) is copied
// as a whole, and only into a field the router row has no value for.
const ACCESS_POINT_FIELD_GROUPS = [
  ["signal", "signalValue", "signalColor"],
  ["snr", "snrValue"],
  ["signalStrength", "signalStrengthValue", "signalStrengthColor"],
  ["txRate", "txRateValue"],
  ["rxRate", "rxRateValue"],
  ["channel", "channelValue"],
  ["wifiMode", "wifiModeValue"],
  ["powerSave", "powerSaveValue"],
  ["lastSeen", "lastSeenValue"],
  ["vendor"],
] as const satisfies readonly (readonly (keyof MappedTrackerRow)[])[];

const isEmptyCell = (value: unknown) =>
  value === null || value === undefined || value === "" || value === "—";

const WIRED_TEXT = /^(wire|wired|lan|ethernet|cable|cabled)$|wired|ethernet/;
const WIRELESS_TEXT = /wireless|wi-?fi|wlan|band(2|5|6)/;

export interface ResolveAccessPointOptions {
  /** Whether a router row is a client (not the router, a mesh node or a Deco unit). */
  isClientRow: (row: MappedTrackerRow) => boolean;
}

const firstText = (attrs: Record<string, unknown>, keys: string[]): string | null => {
  for (const key of keys) {
    const value = attrs[key];
    if (value === null || value === undefined || typeof value === "object") continue;
    const text = String(value).trim();
    if (text.length > 0) return text;
  }
  return null;
};

/**
 * Reads a band from the forms integrations use: "5 GHz", "5GHz", "5G", "band5", "band2_4",
 * "2.4", or a frequency in MHz (2412, 5180, 5955).
 */
export const bandOf = (value: string | null): BandType => {
  if (!value) return "unknown";
  const text = value.toLowerCase().replace(/[\s_-]+/g, "");
  const mhz = Number(text.replace(/mhz$/, ""));
  if (Number.isFinite(mhz) && mhz >= 2400) {
    if (mhz < 2500) return "2g";
    if (mhz >= 4900 && mhz < 5925) return "5g";
    if (mhz >= 5925 && mhz <= 7125) return "6g";
    return "unknown";
  }
  if (/2\.4|^24g|band24|band2$|^2g/.test(text)) return "2g";
  if (/^6(\.\d+)?g|band6/.test(text)) return "6g";
  if (/^5(\.\d+)?g|band5/.test(text)) return "5g";
  return "unknown";
};

interface AccessPointSource {
  ssid: string | null;
  apName: string | null;
  bandType: BandType;
  interfaceName: string | null;
}

interface ResolvedSource extends AccessPointSource {
  state: HassEntity;
}

/**
 * Everything else the source tracker reports about the client, read with both attribute readers
 * the card has (router / Deco names and Omada names), so no integration-specific code is needed.
 */
const sourceFields = (state: HassEntity): Partial<MappedTrackerRow> => {
  const readers = [mapOmadaStateToRow(state, "Mbps"), mapTrackerStateToRow(state, "Mbps", "auto")];
  const fields: Record<string, unknown> = {};
  for (const group of ACCESS_POINT_FIELD_GROUPS) {
    const reader = readers.find((row) => !isEmptyCell(row[group[0]]));
    if (!reader) continue;
    for (const key of group) fields[key] = reader[key];
  }
  return fields as Partial<MappedTrackerRow>;
};

/**
 * A tracker of any integration that reports one client connected over Wi-Fi: online, a MAC, a
 * network presence source (not GPS / Bluetooth), not a mesh node or Deco unit, nothing that says
 * it is wired, and at least one positive sign of Wi-Fi (a wireless link type, an SSID or a band).
 */
export const readAccessPointSource = (state: HassEntity): AccessPointSource | null => {
  if (!state.entity_id.startsWith("device_tracker.")) return null;
  if (!isTrackerStateOnline(state.state)) return null;
  const attrs = state.attributes as Record<string, unknown>;
  const sourceType = attrs.source_type;
  if (sourceType !== undefined && sourceType !== null && sourceType !== "router") return null;
  // tplink_router mesh nodes publish is_main_router; Deco units are device_type "deco".
  if (typeof attrs.is_main_router === "boolean") return null;
  if (String(attrs.device_type ?? "").toLowerCase() === "deco") return null;
  if (attrs.wireless === false || attrs.is_wired === true || attrs.wired === true) return null;

  const link = (firstText(attrs, LINK_KEYS) ?? "").toLowerCase();
  if (link && WIRED_TEXT.test(link)) return null;

  const ssid = firstText(attrs, SSID_KEYS);
  const bandType = bandOf(firstText(attrs, BAND_KEYS) ?? (WIRELESS_TEXT.test(link) ? link : null));
  const saysWireless =
    attrs.wireless === true || attrs.is_wireless === true || WIRELESS_TEXT.test(link);
  if (!saysWireless && !ssid && bandType === "unknown") return null;

  return {
    ssid,
    // tplink_router marks the main node with a leading `*`; the name is the same either way.
    apName: plainApName((firstText(attrs, AP_KEYS) ?? "").replace(/^\*\s*/, "")),
    bandType,
    interfaceName: firstText(attrs, INTERFACE_KEYS),
  };
};

/**
 * Opt-in (`resolve_access_point_clients: true`). A router only sees the cable of an access point
 * that is connected to it, so every client of that access point shows on the router as wired.
 * An online wired client row is updated only when exactly one other online tracker reports the
 * same MAC as a Wi-Fi client (see readAccessPointSource). The source can come from any
 * integration: Omada, a Deco or mesh system, a second router in access point mode, and so on.
 * The rows' own trackers are never a source. There is no IP fallback, and a MAC reported by more
 * than one source is skipped, so nothing is guessed when the data conflicts.
 * Every other row is returned unchanged (same object).
 */
export const resolveAccessPointClients = <T extends MappedTrackerRow>(
  rows: T[],
  states: Record<string, HassEntity>,
  options: ResolveAccessPointOptions,
): T[] => {
  const ownTrackers = new Set(rows.map((row) => row.entity_id));
  const byMac = new Map<string, ResolvedSource | null>();
  for (const state of Object.values(states)) {
    if (ownTrackers.has(state.entity_id)) continue;
    const source = readAccessPointSource(state);
    if (!source) continue;
    const mac = normalizeMac(firstText(state.attributes as Record<string, unknown>, MAC_KEYS) ?? "");
    if (mac.length !== 12) continue;
    // Two sources with the same MAC: ambiguous, so the MAC is not used.
    byMac.set(mac, byMac.has(mac) ? null : { ...source, state });
  }
  if (byMac.size === 0) return rows;

  return rows.map((row) => {
    if (!row.isOnline || row.connectionType !== "wired" || row.meshRole) return row;
    if (!row.macNormalized || !options.isClientRow(row)) return row;
    const source = byMac.get(row.macNormalized);
    if (!source) return row;
    const network = normalizeConnection(source.ssid ?? source.interfaceName);
    const { bandType } = source;
    // Only fields the router row is missing; a value the router reports is kept.
    const fill: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(sourceFields(source.state))) {
      const group = ACCESS_POINT_FIELD_GROUPS.find((keys) => (keys as readonly string[]).includes(key));
      if (group && isEmptyCell(row[group[0]])) fill[key] = value;
    }
    return {
      ...row,
      ...fill,
      ssid: source.ssid ?? row.ssid,
      connectedTo: isEmptyCell(row.connectedTo) ? (source.apName ?? row.connectedTo) : row.connectedTo,
      connection: source.ssid || "Wi-Fi",
      connectionType: network === "unknown" || network === "wired" ? "wifi" : network,
      band: bandType === "unknown" ? row.band : BAND_LABELS[bandType],
      bandType: bandType === "unknown" ? row.bandType : bandType,
      apName: source.apName ?? "—",
      apNameValue: source.apName,
      apIsMainNode: false,
    };
  });
};
