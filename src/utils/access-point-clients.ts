import type { HassEntity } from "../core/types";
import {
  isTrackerStateOnline,
  normalizeBand,
  normalizeConnection,
  normalizeMac,
  plainApName,
  signalColor,
  signalPercentColor,
  toNumber,
  type MappedTrackerRow,
} from "../adapters/tplink";

const BAND_LABELS = { "2g": "2G", "5g": "5G", "6g": "6G" } as const;

/** Integrations whose device trackers report the access point a client is connected to. */
export const ACCESS_POINT_PLATFORMS: ReadonlySet<string> = new Set([
  "omada_open_api",
  "tplink_omada",
  "omada",
]);

export interface ResolveAccessPointOptions {
  /** Integration (entity registry platform) of a device tracker, if known. */
  platformOf: (entityId: string) => string | undefined;
  /** Whether a router row is a client (not the router, a mesh node or a Deco unit). */
  isClientRow: (row: MappedTrackerRow) => boolean;
  /**
   * Radio metrics of the access point client, from the sensors of its device (omada_open_api
   * publishes RSSI / SNR / signal strength as sensors, not as tracker attributes).
   */
  metricsOf?: (trackerEntityId: string) => AccessPointClientMetrics | undefined;
  /**
   * Connection label of the router's own main network (`host` on tplink_router), so a client of
   * the access point's main SSID reads the same as one on the router; defaults to `wifi`.
   */
  mainNetworkLabel?: string;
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
  return Boolean(attrs.connected_ap ?? attrs.ap_name ?? attrs.ssid);
};

/**
 * Opt-in (`resolve_access_point_clients: true`). A router only sees the cable of an access point
 * that is connected to it, so every client of that access point shows on the router as wired.
 * An online wired client row is updated only when exactly one online wireless tracker of a known
 * access point integration has the same MAC. There is no IP fallback, and a MAC reported by more
 * than one access point tracker is skipped, so nothing is guessed when the data conflicts.
 * Every other row is returned unchanged (same object).
 */
export const resolveAccessPointClients = <T extends MappedTrackerRow>(
  rows: T[],
  states: Record<string, HassEntity>,
  options: ResolveAccessPointOptions,
): T[] => {
  const byMac = new Map<string, HassEntity | null>();
  for (const state of Object.values(states)) {
    if (!isWirelessAccessPointTracker(state, options.platformOf)) continue;
    const attrs = state.attributes as Record<string, unknown>;
    const mac = normalizeMac(String(attrs.mac ?? attrs.mac_address ?? ""));
    if (!mac) continue;
    // Two trackers with the same MAC: ambiguous, so the MAC is not used.
    byMac.set(mac, byMac.has(mac) ? null : state);
  }
  if (byMac.size === 0) return rows;

  return rows.map((row) => {
    if (!row.isOnline || row.connectionType !== "wired" || row.meshRole) return row;
    if (!row.macNormalized || !options.isClientRow(row)) return row;
    const source = byMac.get(row.macNormalized);
    if (!source) return row;
    const attrs = source.attributes as Record<string, unknown>;
    const ssid = String(attrs.ssid ?? "").trim();
    const network = normalizeConnection(ssid);
    const connectionType = network === "unknown" || network === "wired" ? "wifi" : network;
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
      // Same network labels as the router's own clients (Host / IoT / Guest); the SSID itself
      // goes to the ssid column.
      connection: connectionType === "wifi" ? (options.mainNetworkLabel ?? "wifi") : connectionType,
      connectionType,
      ssid: ssid || row.ssid,
      band: bandType === "unknown" ? row.band : BAND_LABELS[bandType],
      bandType: bandType === "unknown" ? row.bandType : bandType,
      apName: apName ?? "—",
      apNameValue: apName,
      apIsMainNode: false,
    };
  });
};

/**
 * With `resolve_access_point_clients`, the Access Point column tells the access point clients
 * apart from the router's own clients. Without satellite nodes a client can only be on the router,
 * which may not name itself in the client's tracker, so its online wireless clients get the
 * router's name (main node badge). Nothing changes when the entry has a satellite node (the
 * integration names the node) or when the router name is unknown.
 */
export const nameRouterWirelessClients = <T extends MappedTrackerRow>(
  rows: T[],
  routerName: string | null,
  isClientRow: (row: MappedTrackerRow) => boolean,
): T[] => {
  if (!routerName || rows.some((row) => row.meshRole === "satellite")) return rows;
  return rows.map((row) => {
    if (row.meshRole || !row.isOnline) return row;
    if (row.connectionType === "wired" || row.connectionType === "unknown") return row;
    if (row.apNameValue || !isClientRow(row)) return row;
    return { ...row, apName: routerName, apNameValue: routerName, apIsMainNode: true };
  });
};
