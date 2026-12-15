import type { HassEntity } from "../core/types";
import {
  isTrackerStateOnline,
  normalizeBand,
  normalizeConnection,
  normalizeMac,
  plainApName,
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
   * The access point's own row for the matched tracker (its sensors included), when the caller can
   * build it. Its measured radio values replace the router's, which only sees the access point's
   * cable: Down/Up, TX/RX link rate, signal, SNR and signal quality.
   */
  accessPointRowOf?: (source: HassEntity) => MappedTrackerRow | undefined;
}

/**
 * The radio measurements an access point reports for its client. Only fields the access point
 * actually measured (non-null value) are taken; anything it lacks keeps the router's value.
 */
const wirelessMeasurements = (apRow: MappedTrackerRow | undefined): Partial<MappedTrackerRow> => {
  if (!apRow) return {};
  const out: Partial<MappedTrackerRow> = {};
  if (apRow.downSpeedValue !== null) {
    out.downSpeed = apRow.downSpeed;
    out.downSpeedValue = apRow.downSpeedValue;
  }
  if (apRow.upSpeedValue !== null) {
    out.upSpeed = apRow.upSpeed;
    out.upSpeedValue = apRow.upSpeedValue;
  }
  if (apRow.txRateValue !== null) {
    out.txRate = apRow.txRate;
    out.txRateValue = apRow.txRateValue;
  }
  if (apRow.rxRateValue !== null) {
    out.rxRate = apRow.rxRate;
    out.rxRateValue = apRow.rxRateValue;
  }
  if (apRow.signalValue !== null) {
    out.signal = apRow.signal;
    out.signalValue = apRow.signalValue;
    out.signalColor = apRow.signalColor;
  }
  if (apRow.snrValue !== null) {
    out.snr = apRow.snr;
    out.snrValue = apRow.snrValue;
  }
  if (apRow.signalStrengthValue !== null) {
    out.signalStrength = apRow.signalStrength;
    out.signalStrengthValue = apRow.signalStrengthValue;
    out.signalStrengthColor = apRow.signalStrengthColor;
  }
  return out;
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
    // Access points report "5 GHz"; the router helper expects "5G", so drop the spaces first.
    const bandType = normalizeBand(String(attrs.band ?? attrs.radio ?? "").replace(/\s+/g, ""));
    const apName = plainApName(attrs.connected_ap ?? attrs.ap_name);
    return {
      ...row,
      ...wirelessMeasurements(options.accessPointRowOf?.(source)),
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
