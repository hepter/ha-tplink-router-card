import { describe, expect, it } from "vitest";
import type { DeviceRegistryEntry, EntityRegistryEntry, HassEntity } from "../core/types";
import { collectUpnpStats, findUpnpDevice, isWanDown, mainRouterDevice } from "./upnp-stats";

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

  it("matches by MAC only: no MAC on either side shows nothing", () => {
    // Same address, but no MAC on the UPnP/IGD device: not matched (no address fallback).
    expect(findUpnpDevice([router, upnp("igd", null, "192.168.0.1")], router)).toBeUndefined();
    // A router device without a MAC never matches, even if a UPnP/IGD device is the only one.
    const noMac: DeviceRegistryEntry = { id: "router", identifiers: [["tplink_router", "1"]] };
    expect(findUpnpDevice([noMac, upnp("igd", "40:ae:30:cd:b2:e0")], noMac)).toBeUndefined();
    expect(findUpnpDevice([upnp("igd", "40:ae:30:cd:b2:e0")], undefined)).toBeUndefined();
  });

  it("does not use another router's UPnP/IGD device", () => {
    expect(
      findUpnpDevice([router, upnp("other", "02:00:00:00:00:09", "192.168.0.1")], router),
    ).toBeUndefined();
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

  it("reads a Deco's MAC from its tplink_deco identifier when it has no MAC in connections", () => {
    const deco: DeviceRegistryEntry = {
      id: "deco",
      identifiers: [["tplink_deco", "40-AE-30-CD-B2-E0"]],
      connections: [],
    };
    const devices = [
      deco,
      upnp("other", "02:00:00:00:00:09", "10.0.0.1"),
      upnp("igd", "40:ae:30:cd:b2:e0"),
    ];
    expect(findUpnpDevice(devices, deco)?.id).toBe("igd");
    // Still only one match: a second UPnP/IGD device with the same MAC shows nothing.
    expect(
      findUpnpDevice([...devices, upnp("igd2", "40ae30cdb2e0", "10.0.0.2")], deco),
    ).toBeUndefined();
    // An identifier that is not a MAC is not used.
    const named: DeviceRegistryEntry = {
      id: "deco2",
      identifiers: [["tplink_deco", "living-room"]],
      connections: [],
    };
    expect(findUpnpDevice(devices, named)).toBeUndefined();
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
    entity("sensor.r_external_ip", "external_ip"),
    entity("sensor.r_uptime_disabled", "uptime", { disabled_by: "user" }),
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
      state("sensor.r_uptime_disabled", "1", "h"),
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
    expect(stats.uptime?.entity_id).toBe("sensor.r_uptime");
    expect(stats.dataSent).toBeUndefined();
    // The external IP is not used: the card's public IP comes only from the router integration.
    expect(Object.values(stats).some((s) => s?.entity_id === "sensor.r_external_ip")).toBe(false);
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

describe("mainRouterDevice", () => {
  const main: DeviceRegistryEntry = {
    id: "main",
    identifiers: [["tplink_deco", "40-AE-30-CD-B2-E0"]],
    config_entries: ["e"],
  };
  const sat: DeviceRegistryEntry = {
    id: "sat",
    identifiers: [["tplink_deco", "02-00-00-00-00-0A"]],
    connections: [["mac", "02:00:00:00:00:0a"]],
    via_device_id: "main",
    config_entries: ["e"],
  };

  it("follows a satellite's via_device_id up to the main Deco", () => {
    expect(mainRouterDevice([main, sat], sat, "e")?.id).toBe("main");
  });

  it("falls back to the single main Deco of the entry when the chain does not reach it", () => {
    const orphan = { ...sat, via_device_id: "gone" };
    expect(mainRouterDevice([main, orphan], orphan, "e")?.id).toBe("main");
    const other = { ...main, id: "main-2", config_entries: ["e"] };
    expect(mainRouterDevice([main, other, orphan], orphan, "e")?.id).toBe("sat");
  });

  it("leaves a main Deco and other routers unchanged", () => {
    expect(mainRouterDevice([main, sat], main, "e")?.id).toBe("main");
    const child = { ...router, via_device_id: "x" };
    expect(mainRouterDevice([router, child], child, "e")?.id).toBe("router");
  });
});
