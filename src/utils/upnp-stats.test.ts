import { describe, expect, it } from "vitest";
import type { DeviceRegistryEntry, EntityRegistryEntry, HassEntity } from "../core/types";
import { collectUpnpStats, findUpnpDevice, isWanDown } from "./upnp-stats";

const router: DeviceRegistryEntry = {
  id: "router",
  identifiers: [["tplink_router", "40-AE-30-CD-B2-E0"]],
  connections: [["mac", "40:ae:30:cd:b2:e0"]],
};
const upnp = (
  id: string,
  mac: string | null,
  host = "192.168.0.1",
  extra: Partial<DeviceRegistryEntry> = {},
) => ({
  id,
  identifiers: [
    ["upnp", `uuid:${id}::urn:schemas-upnp-org:device:InternetGatewayDevice:1`],
    ["upnp_host", host],
  ] as Array<[string, string]>,
  connections: mac
    ? ([
        ["upnp", `uuid:${id}`],
        ["mac", mac],
      ] as Array<[string, string]>)
    : [],
  ...extra,
});

describe("findUpnpDevice", () => {
  it("finds the UPnP/IGD device with the router's MAC", () => {
    const devices = [
      router,
      upnp("other", "02:00:00:00:00:09", "10.0.0.1"),
      upnp("igd", "40:AE:30:CD:B2:E0"),
    ];
    expect(findUpnpDevice(devices, router)?.id).toBe("igd");
  });

  it("falls back to the router address when the UPnP device has no MAC", () => {
    const devices = [router, upnp("igd", null, "192.168.0.1"), upnp("other", null, "10.0.0.1")];
    expect(findUpnpDevice(devices, router, "192.168.0.1")?.id).toBe("igd");
    expect(findUpnpDevice(devices, router)).toBeUndefined();
  });

  it("does not guess between two matches and skips disabled devices", () => {
    expect(
      findUpnpDevice(
        [router, upnp("a", "40:ae:30:cd:b2:e0"), upnp("b", "40:ae:30:cd:b2:e0")],
        router,
      ),
    ).toBeUndefined();
    expect(
      findUpnpDevice(
        [router, upnp("a", "40:ae:30:cd:b2:e0", "x", { disabled_by: "user" })],
        router,
      ),
    ).toBeUndefined();
  });

  it("ignores devices that are not UPnP/IGD", () => {
    const sameMac: DeviceRegistryEntry = {
      id: "x",
      identifiers: [["tplink_router", "1"]],
      connections: [["mac", "40:ae:30:cd:b2:e0"]],
    };
    expect(findUpnpDevice([router, sameMac], router)).toBeUndefined();
  });
});

describe("collectUpnpStats", () => {
  const entity = (
    entity_id: string,
    translation_key: string,
    extra: Partial<EntityRegistryEntry> = {},
  ): EntityRegistryEntry => ({
    entity_id,
    platform: "upnp",
    device_id: "igd",
    translation_key,
    ...extra,
  });
  const state = (entity_id: string, value: string, unit?: string): HassEntity => ({
    entity_id,
    state: value,
    attributes: unit ? { unit_of_measurement: unit } : {},
  });
  const registry = [
    entity("sensor.r_wan_status", "wan_status"),
    entity("binary_sensor.r_wan_status", "wan_status"),
    entity("sensor.r_download_speed", "download_speed"),
    entity("sensor.r_download_speed_no_rollover", "download_speed_no_rollover_handling"),
    entity("sensor.r_upload_speed", "upload_speed"),
    entity("sensor.r_data_received", "data_received"),
    entity("sensor.r_uptime", "uptime"),
    entity("sensor.r_external_ip", "external_ip", { disabled_by: "user" }),
    entity("sensor.r_data_sent", "data_sent"),
    entity("sensor.other_download_speed", "download_speed", { device_id: "other" }),
  ];
  const states = Object.fromEntries(
    [
      state("sensor.r_wan_status", "Connected"),
      state("binary_sensor.r_wan_status", "on"),
      state("sensor.r_download_speed", "10.07", "Mbit/s"),
      state("sensor.r_download_speed_no_rollover", "10.07", "Mbit/s"),
      state("sensor.r_upload_speed", "0.36", "Mbit/s"),
      state("sensor.r_data_received", "42001607707", "B"),
      state("sensor.r_uptime", "48.9", "h"),
      state("sensor.r_external_ip", "203.0.113.7"),
      state("sensor.r_data_sent", "unavailable"),
      state("sensor.other_download_speed", "99", "Mbit/s"),
    ].map((s) => [s.entity_id, s]),
  );

  it("maps the device's UPnP/IGD entities by translation key", () => {
    const stats = collectUpnpStats(registry, states, "igd");
    expect(stats.wanStatus?.entity_id).toBe("binary_sensor.r_wan_status");
    expect(stats.downloadSpeed?.entity_id).toBe("sensor.r_download_speed");
    expect(stats.uploadSpeed?.state).toBe("0.36");
    expect(stats.dataReceived?.state).toBe("42001607707");
    expect(stats.uptime?.entity_id).toBe("sensor.r_uptime");
  });

  it("skips disabled, unavailable and other devices' entities", () => {
    const stats = collectUpnpStats(registry, states, "igd");
    expect(stats.externalIp).toBeUndefined();
    expect(stats.dataSent).toBeUndefined();
    expect(collectUpnpStats(registry, states, undefined)).toEqual({});
  });

  it("reads the WAN status from either the binary sensor or the text sensor", () => {
    expect(isWanDown(state("binary_sensor.r_wan_status", "off"))).toBe(true);
    expect(isWanDown(state("binary_sensor.r_wan_status", "on"))).toBe(false);
    expect(isWanDown(state("sensor.r_wan_status", "Disconnected"))).toBe(true);
    expect(isWanDown(state("sensor.r_wan_status", "Connected"))).toBe(false);
    expect(isWanDown(undefined)).toBe(false);
  });
});
