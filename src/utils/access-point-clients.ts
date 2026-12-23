import type { HassEntity } from "../core/types";
import {
  isTrackerStateOnline,
  mapTrackerStateToRow,
  normalizeBand,
  normalizeConnection,
  normalizeMac,
  plainApName,
  signalColor,
  signalPercentColor,
  toNumber,
  type BandType,
  type ConnectionType,
  type MappedTrackerRow,
} from "../adapters/tplink";

const BAND_LABELS = { "2g": "2G", "5g": "5G", "6g": "6G" } as const;

/** Integrations whose device trackers report the access point a client is connected to. */
export const ACCESS_POINT_PLATFORMS: ReadonlySet<string> = new Set([
  "omada_open_api",
  "tplink_omada",
  "omada",
]);

/**
 * TP-Link integrations whose client trackers can also be a source: a Deco mesh, or a second router
 * (another config entry) used as an access point. Their attributes are the ones the card already
 * reads for its own rows, so they are read with the same mapping (same units and labels).
 */
export const TPLINK_SOURCE_PLATFORMS: ReadonlySet<string> = new Set([
  "tplink_deco",
  "tplink_router",
]);

export interface ResolveAccessPointOptions {
  /** Integration (entity registry platform) of a device tracker, if known. */
  platformOf: (entityId: string) => string | undefined;
  /** Trackers of the card's own config entry; they are never a source. */
  isOwnTracker?: (entityId: string) => boolean;
  /** Whether a router row is a client (not the router, a mesh node or a Deco unit). */
  isClientRow: (row: MappedTrackerRow) => boolean;
  /**
   * Radio metrics of the access point client, from the sensors of its device (omada_open_api
   * publishes RSSI / SNR / signal strength as sensors, not as tracker attributes).
   */
  metricsOf?: (trackerEntityId: string) => AccessPointClientMetrics | undefined;
}

export interface AccessPointClientMetrics {
  rssi: number | null;
  snr: number | null;
  signalPercent: number | null;
}

const firstNumber = (attrs: Record<string, unknown>, keys: string[]) => {
  for (const key of keys) {
    const value = toNumber(attrs[key]);
    if (value !== null) return value;
  }
  return null;
};

// Values integrations publish when they do not know: none of them is a network or an AP name.
const UNKNOWN_TEXT = new Set(["", "unknown", "unavailable", "none", "null", "—"]);

const knownText = (value: unknown): string => {
  if (value === null || value === undefined || typeof value === "object") return "";
  const text = String(value).trim();
  return UNKNOWN_TEXT.has(text.toLowerCase()) ? "" : text;
};

const isWirelessAccessPointTracker = (
  state: HassEntity,
  platformOf: ResolveAccessPointOptions["platformOf"],
): boolean => {
  if (!state.entity_id.startsWith("device_tracker.")) return false;
  const platform = platformOf(state.entity_id);
  if (!platform || !ACCESS_POINT_PLATFORMS.has(platform)) return false;
  if (!isTrackerStateOnline(state.state)) return false;
  const attrs = state.attributes as Record<string, unknown>;
  if (attrs.wireless === false) return false;
  const type = String(attrs.connection_type ?? "").toLowerCase();
  if (type && type !== "wireless") return false;
  return Boolean(
    knownText(attrs.connected_ap) || knownText(attrs.ap_name) || knownText(attrs.ssid),
  );
};

interface TplinkSource {
  connection: string;
  connectionType: ConnectionType;
  band: string;
  bandType: BandType;
  apName: string | null;
}

/**
 * A client tracker of a Deco mesh or of a second router, read with the card's own TP-Link mapping.
 * It counts only when it is online, a client (not a mesh node or a Deco unit) and on Wi-Fi: a
 * known band and a connection that is not wired.
 */
const readTplinkSource = (state: HassEntity): TplinkSource | null => {
  if (!state.entity_id.startsWith("device_tracker.")) return null;
  if (!isTrackerStateOnline(state.state)) return null;
  const attrs = state.attributes as Record<string, unknown>;
  // tplink_router mesh nodes publish is_main_router; Deco units are device_type "deco".
  if (typeof attrs.is_main_router === "boolean") return null;
  if (String(attrs.device_type ?? "").toLowerCase() === "deco") return null;
  const row = mapTrackerStateToRow(state, "Mbps", "auto");
  if (row.meshRole || row.connectionType === "wired" || row.bandType === "unknown") return null;
  return {
    connection: row.connection,
    connectionType: row.connectionType === "unknown" ? "wifi" : row.connectionType,
    band: row.band,
    bandType: row.bandType,
    apName: row.apNameValue,
  };
};

type Source = { state: HassEntity; tplink?: TplinkSource };

/**
 * Opt-in (`resolve_access_point_clients: true`). A router only sees the cable of an access point
 * that is connected to it, so every client of that access point shows on the router as wired.
 * An online wired client row is updated only when exactly one online wireless tracker of a known
 * access point integration has the same MAC: Omada first, then a Deco mesh or a second
 * tplink_router entry (never the card's own entry). There is no IP fallback, and a MAC reported by
 * more than one tracker of the same group is skipped, so nothing is guessed when the data conflicts.
 * Every other row is returned unchanged (same object).
 */
export const resolveAccessPointClients = <T extends MappedTrackerRow>(
  rows: T[],
  states: Record<string, HassEntity>,
  options: ResolveAccessPointOptions,
): T[] => {
  // Omada first, then TP-Link sources. A MAC is ambiguous only within one group, so a Deco or a
  // second router reporting the same client never cancels an Omada match.
  const omada = new Map<string, Source | null>();
  const tplink = new Map<string, Source | null>();
  for (const state of Object.values(states)) {
    if (!state.entity_id.startsWith("device_tracker.")) continue;
    if (options.isOwnTracker?.(state.entity_id)) continue;
    const platform = options.platformOf(state.entity_id);
    let source: Source | null = null;
    let group: Map<string, Source | null> | null = null;
    if (isWirelessAccessPointTracker(state, options.platformOf)) {
      source = { state };
      group = omada;
    } else if (platform && TPLINK_SOURCE_PLATFORMS.has(platform)) {
      const tp = readTplinkSource(state);
      if (tp) {
        source = { state, tplink: tp };
        group = tplink;
      }
    }
    if (!source || !group) continue;
    const attrs = state.attributes as Record<string, unknown>;
    const mac = normalizeMac(String(attrs.mac ?? attrs.mac_address ?? ""));
    if (!mac) continue;
    // Two trackers of one group with the same MAC: ambiguous, so the MAC is not used.
    group.set(mac, group.has(mac) ? null : source);
  }
  if (omada.size === 0 && tplink.size === 0) return rows;

  return rows.map((row) => {
    if (!row.isOnline || row.connectionType !== "wired" || row.meshRole) return row;
    if (!row.macNormalized || !options.isClientRow(row)) return row;
    const match = omada.has(row.macNormalized)
      ? omada.get(row.macNormalized)
      : tplink.get(row.macNormalized);
    if (!match) return row;
    if (match.tplink) {
      // The router-side attributes of a Deco or second router: network, band and access point only.
      const tp = match.tplink;
      return {
        ...row,
        connection: tp.connection,
        connectionType: tp.connectionType,
        band: tp.band,
        bandType: tp.bandType,
        apName: tp.apName ?? "—",
        apNameValue: tp.apName,
        apIsMainNode: false,
      };
    }
    const source = match.state;
    const attrs = source.attributes as Record<string, unknown>;
    const ssid = knownText(attrs.ssid);
    const network = normalizeConnection(ssid);
    // Access points report "5 GHz"; the router helper expects "5G", so drop the spaces first.
    const bandType = normalizeBand(String(attrs.band ?? attrs.radio ?? "").replace(/\s+/g, ""));
    const apName = plainApName(attrs.connected_ap ?? attrs.ap_name);
    // The router only sees the access point's cable, so it has no radio data for this client.
    // Take it from the access point; a value the router row already has is kept.
    const metrics = options.metricsOf?.(source.entity_id);
    const rssi =
      row.signalValue ??
      firstNumber(attrs, ["rssi", "signal", "rssi_dbm"]) ??
      metrics?.rssi ??
      null;
    const snr = row.snrValue ?? firstNumber(attrs, ["snr", "snr_db"]) ?? metrics?.snr ?? null;
    const percent =
      row.signalStrengthValue ??
      firstNumber(attrs, ["signal_strength_percent", "signal_level"]) ??
      metrics?.signalPercent ??
      null;
    return {
      ...row,
      signal: rssi !== null ? `${rssi} dBm` : row.signal,
      signalValue: rssi,
      signalColor: signalColor(rssi),
      snr: snr !== null ? `${snr} dB` : row.snr,
      snrValue: snr,
      signalStrength: percent !== null ? `${percent}%` : row.signalStrength,
      signalStrengthValue: percent,
      signalStrengthColor: signalPercentColor(percent),
      connection: ssid || "Wi-Fi",
      connectionType: network === "unknown" || network === "wired" ? "wifi" : network,
      band: bandType === "unknown" ? row.band : BAND_LABELS[bandType],
      bandType: bandType === "unknown" ? row.bandType : bandType,
      apName: apName ?? "—",
      apNameValue: apName,
      apIsMainNode: false,
    };
  });
};
