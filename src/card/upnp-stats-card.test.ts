import { expect, it } from "vitest";
import { TplinkRouterCard } from "./tplink-router-card";
import type { DeviceRegistryEntry, HomeAssistant } from "../core/types";

const router: DeviceRegistryEntry = { id: "router", connections: [["mac", "40:ae:30:cd:b2:e0"]] };
const igd: DeviceRegistryEntry = {
  id: "igd",
  identifiers: [["upnp", "uuid:igd"]],
  connections: [["mac", "40:AE:30:CD:B2:E0"]],
};
const hass: HomeAssistant = {
  states: {
    "sensor.r_download_speed": {
      entity_id: "sensor.r_download_speed",
      state: "10.1",
      attributes: { unit_of_measurement: "Mbit/s" },
    },
    "binary_sensor.r_wan_status": {
      entity_id: "binary_sensor.r_wan_status",
      state: "on",
      attributes: {},
    },
  },
  callWS: async () => {
    throw new Error("Unexpected WebSocket call");
  },
};

const makeCard = (show: boolean | undefined) => {
  const card = new TplinkRouterCard();
  card.setConfig({
    type: "custom:tplink-router-card",
    entry_id: "e",
    ...(show === undefined ? {} : { show_upnp_stats: show }),
  });
  card.hass = hass;
  card["_deviceRegistry"] = [router, igd];
  card["_entityRegistry"] = [
    {
      entity_id: "sensor.r_download_speed",
      platform: "upnp",
      device_id: "igd",
      translation_key: "download_speed",
    },
    {
      entity_id: "binary_sensor.r_wan_status",
      platform: "upnp",
      device_id: "igd",
      translation_key: "wan_status",
    },
  ];
  return card;
};

it("shows UPnP/IGD figures only when show_upnp_stats is on", () => {
  expect(makeCard(undefined)["_getUpnpStats"]("tplink_router", router)).toEqual({});
  expect(makeCard(false)["_getUpnpStats"]("tplink_router", router)).toEqual({});
  const stats = makeCard(true)["_getUpnpStats"]("tplink_router", router);
  expect(stats.downloadSpeed?.entity_id).toBe("sensor.r_download_speed");
  expect(stats.wanStatus?.state).toBe("on");
});

it("never adds UPnP/IGD figures to an Omada controller", () => {
  expect(makeCard(true)["_getUpnpStats"]("omada_open_api", router)).toEqual({});
});

it("matches the main Deco when the entry's first sensor belongs to a satellite", () => {
  const main: DeviceRegistryEntry = {
    id: "deco-main",
    identifiers: [["tplink_deco", "40-AE-30-CD-B2-E0"]],
    config_entries: ["e"],
  };
  const sat: DeviceRegistryEntry = {
    id: "deco-sat",
    identifiers: [["tplink_deco", "02-00-00-00-00-0A"]],
    connections: [["mac", "02:00:00:00:00:0a"]],
    via_device_id: "deco-main",
    config_entries: ["e"],
  };
  const card = makeCard(true);
  card.hass = {
    ...hass,
    states: {
      ...hass.states,
      "sensor.sat_cpu": { entity_id: "sensor.sat_cpu", state: "5", attributes: {} },
      "sensor.main_cpu": { entity_id: "sensor.main_cpu", state: "7", attributes: {} },
    },
  };
  card["_deviceRegistry"] = [sat, main, igd];
  card["_entityRegistry"] = [
    {
      entity_id: "sensor.sat_cpu",
      platform: "tplink_deco",
      device_id: "deco-sat",
      config_entry_id: "e",
    },
    {
      entity_id: "sensor.main_cpu",
      platform: "tplink_deco",
      device_id: "deco-main",
      config_entry_id: "e",
    },
    ...card["_entityRegistry"],
  ];
  // The card's router device comes from the entry's first sensor: the satellite.
  const firstId = card["_getRouterEntityId"]("e");
  expect(firstId).toBe("sensor.sat_cpu");
  const selected = card["_deviceRegistry"].find(
    (d: DeviceRegistryEntry) => d.id === card["_getDeviceIdForEntity"](firstId ?? ""),
  );
  expect(selected?.id).toBe("deco-sat");
  const stats = card["_getUpnpStats"]("tplink_deco", selected, "e");
  expect(stats.downloadSpeed?.entity_id).toBe("sensor.r_download_speed");
});

it("shows the uptime as a duration, not as a count of seconds", () => {
  const card = makeCard(true);
  card.hass = {
    ...hass,
    formatEntityState: (s: { state: string }) => `${s.state} s`,
  } as HomeAssistant;
  const chips = card["_renderUpnpChips"]({
    uptime: {
      entity_id: "sensor.r_uptime",
      state: "864000",
      attributes: { unit_of_measurement: "s" },
    },
  });
  const text = JSON.stringify(chips.values);
  expect(text).toContain("10d 00:00:00");
  expect(text).not.toContain("864000 s");
});
