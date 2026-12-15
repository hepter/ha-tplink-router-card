import type { DeviceRegistryEntry, EntityRegistryEntry, HassEntity } from "../core/types";

/** WAN figures the UPnP/IGD integration reports for a router, keyed by the card's own names. */
export type UpnpStatKey =
  | "wanStatus"
  | "downloadSpeed"
  | "uploadSpeed"
  | "dataReceived"
  | "dataSent"
  | "uptime";

export type UpnpStats = Partial<Record<UpnpStatKey, HassEntity>>;

// The UPnP/IGD entity translation keys (Home Assistant core `upnp`). The "no rollover handling"
// speed sensors, the packet counters and the external IP are left out on purpose.
const KEY_BY_TRANSLATION: Record<string, UpnpStatKey> = {
  wan_status: "wanStatus",
  download_speed: "downloadSpeed",
  upload_speed: "uploadSpeed",
  data_received: "dataReceived",
  data_sent: "dataSent",
  uptime: "uptime",
};

const UNAVAILABLE = new Set(["unavailable", "unknown", ""]);

const macKey = (value: string) => value.replace(/[^0-9a-f]/gi, "").toLowerCase();

const isUpnpDevice = (device: DeviceRegistryEntry) =>
  (device.identifiers ?? []).some(([domain]) => domain === "upnp");

const macsOf = (device: DeviceRegistryEntry | undefined) =>
  new Set(
    (device?.connections ?? [])
      .filter(([type]) => String(type).toLowerCase() === "mac")
      .map(([, value]) => macKey(String(value)))
      .filter((value) => value.length === 12),
  );

/**
 * The MACs of the selected router. A Deco with no MAC in `connections` keeps its MAC in its
 * `tplink_deco` device identifier, so that one is read instead (only when it is a valid MAC).
 */
const routerMacsOf = (device: DeviceRegistryEntry | undefined) => {
  const macs = macsOf(device);
  if (macs.size > 0) return macs;
  for (const [domain, value] of device?.identifiers ?? []) {
    if (domain !== "tplink_deco") continue;
    const raw = String(value);
    if (!/^[0-9a-f]{2}([:-]?[0-9a-f]{2}){5}$/i.test(raw)) continue;
    macs.add(macKey(raw));
  }
  return macs;
};

/**
 * The UPnP/IGD device of the selected router: the one enabled `upnp` device with the router
 * device's MAC (from `connections`, or a Deco's `tplink_deco` identifier). Undefined when there is
 * none, when the router device has no MAC, or when more than one device matches: there is no address
 * fallback, so the card never shows another router's figures.
 */
export const findUpnpDevice = (
  devices: readonly DeviceRegistryEntry[],
  routerDevice: DeviceRegistryEntry | undefined,
): DeviceRegistryEntry | undefined => {
  const routerMacs = routerMacsOf(routerDevice);
  if (routerMacs.size === 0) return undefined;
  const byMac = devices.filter(
    (device) =>
      isUpnpDevice(device) &&
      !device.disabled_by &&
      [...macsOf(device)].some((mac) => routerMacs.has(mac)),
  );
  return byMac.length === 1 ? byMac[0] : undefined;
};

/**
 * The UPnP/IGD figures of one device, by entity translation key. WAN status prefers the
 * connectivity binary sensor. Disabled and unavailable entities are skipped.
 */
export const collectUpnpStats = (
  entityRegistry: readonly EntityRegistryEntry[],
  states: Readonly<Record<string, HassEntity>>,
  deviceId: string | undefined,
): UpnpStats => {
  const stats: UpnpStats = {};
  if (!deviceId) return stats;
  for (const entry of entityRegistry) {
    if (entry.platform !== "upnp" || entry.device_id !== deviceId || entry.disabled_by) continue;
    const key = KEY_BY_TRANSLATION[entry.translation_key ?? ""];
    const state = states[entry.entity_id];
    if (!key || !state || UNAVAILABLE.has(String(state.state))) continue;
    const current = stats[key];
    const isBinary = entry.entity_id.startsWith("binary_sensor.");
    if (!current || (key === "wanStatus" && isBinary)) stats[key] = state;
  }
  return stats;
};

/** True when the WAN status says the router is not connected (binary sensor `off`, or not "Connected"). */
export const isWanDown = (state: HassEntity | undefined): boolean => {
  if (!state) return false;
  if (state.entity_id.startsWith("binary_sensor.")) return state.state === "off";
  return String(state.state).toLowerCase() !== "connected";
};
