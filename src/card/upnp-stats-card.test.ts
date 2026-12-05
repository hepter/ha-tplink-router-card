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
  expect(makeCard(undefined)["_getUpnpStats"]("tplink_router", router, undefined)).toEqual({});
  expect(makeCard(false)["_getUpnpStats"]("tplink_router", router, undefined)).toEqual({});
  const stats = makeCard(true)["_getUpnpStats"]("tplink_router", router, undefined);
  expect(stats.downloadSpeed?.entity_id).toBe("sensor.r_download_speed");
  expect(stats.wanStatus?.state).toBe("on");
});

it("never adds UPnP/IGD figures to an Omada controller", () => {
  expect(makeCard(true)["_getUpnpStats"]("omada_open_api", router, undefined)).toEqual({});
});
