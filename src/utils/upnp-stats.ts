import type { DeviceRegistryEntry, EntityRegistryEntry, HassEntity } from "../core/types";

/** WAN figures the UPnP/IGD integration reports for a router, keyed by the card's own names. */
export type UpnpStatKey =
  | "wanStatus"
  | "downloadSpeed"
  | "uploadSpeed"
  | "dataReceived"
  | "dataSent"
  | "uptime"
  | "externalIp";

export type UpnpStats = Partial<Record<UpnpStatKey, HassEntity>>;

// The UPnP/IGD entity translation keys (Home Assistant core `upnp`). The "no rollover handling"
// speed sensors and the packet counters are left out on purpose.
const KEY_BY_TRANSLATION: Record<string, UpnpStatKey> = {
  wan_status: "wanStatus",
  download_speed: "downloadSpeed",
  upload_speed: "uploadSpeed",
  data_received: "dataReceived",
  data_sent: "dataSent",
  uptime: "uptime",
  external_ip: "externalIp",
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
 * The UPnP/IGD device of the selected router: the enabled `upnp` device with the router device's
 * MAC, else the one whose UPnP host is the router's address. Undefined when there is none, or when
 * more than one device matches (the card does not guess).
 */
export const findUpnpDevice = (
  devices: readonly DeviceRegistryEntry[],
  routerDevice: DeviceRegistryEntry | undefined,
  routerIp?: string,
): DeviceRegistryEntry | undefined => {
  const candidates = devices.filter((device) => isUpnpDevice(device) && !device.disabled_by);
  const routerMacs = macsOf(routerDevice);
  const byMac = candidates.filter((device) =>
    [...macsOf(device)].some((mac) => routerMacs.has(mac)),
  );
  if (byMac.length === 1) return byMac[0];
  if (byMac.length > 1 || !routerIp) return undefined;
  const byHost = candidates.filter((device) =>
    (device.identifiers ?? []).some(
      ([domain, value]) => domain === "upnp_host" && value === routerIp,
    ),
  );
  return byHost.length === 1 ? byHost[0] : undefined;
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
