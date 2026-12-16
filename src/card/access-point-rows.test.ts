import { expect, it } from "vitest";
import { TplinkRouterCard } from "./tplink-router-card";
import type { HomeAssistant } from "../core/types";

const router = "device_tracker.router_phone";
const ap = "device_tracker.ap_phone";
const mac = "02:00:00:00:00:01";
const hass: HomeAssistant = {
  states: {
    [router]: { entity_id: router, state: "home", attributes: { mac, connection: "wired" } },
    [ap]: { entity_id: ap, state: "home", attributes: { mac, connection_type: "wireless", connected_ap: "EAP" } },
  },
  callWS: async () => { throw new Error("Unexpected WebSocket call"); },
};

const config = (entry: string) => ({ type: "custom:tplink-router-card", entry_id: entry });
const makeCard = (entry: string, resolveAP: boolean) => {
  const card = new TplinkRouterCard();
  card.setConfig({ ...config(entry), resolve_access_point_clients: resolveAP });
  card.hass = hass;
  card["_entityRegistry"] = [
    { entity_id: router, platform: "tplink_router", config_entry_id: entry },
    { entity_id: ap, platform: "omada_open_api", config_entry_id: "omada" },
  ];
  return card;
};

it("keeps each card's AP view while the registry is loading for the same entry", () => {
  const off = makeCard("shared", false);
  const on = makeCard("shared", true);
  expect(off["_getEntityRows"]()[0].connectionType).toBe("wired");
  expect(on["_getEntityRows"]()[0].connectionType).toBe("wifi");
  for (const card of [off, on]) {
    card["_entityRegistry"] = [];
    card["_loading"] = true;
  }
  expect(off["_getEntityRows"]()[0].connectionType).toBe("wired");
  expect(on["_getEntityRows"]()[0].connectionType).toBe("wifi");
});

it("resolves a client whose device the router's per-client Wi-Fi sensors created", () => {
  const card = makeCard("sensors", true);
  card["_entityRegistry"] = [
    { entity_id: router, platform: "tplink_router", config_entry_id: "sensors", device_id: "phone" },
    { entity_id: ap, platform: "omada_open_api", config_entry_id: "omada" },
  ];
  card["_deviceRegistry"] = [
    { id: "phone", identifiers: [["tplink_router", mac]], connections: [["mac", mac]] },
  ];
  expect(card["_getEntityRows"]()[0].connectionType).toBe("wifi");
});

it("returns to the router view when the option is removed from YAML", () => {
  const card = makeCard("yaml", true);
  expect(card["_getEntityRows"]()[0].connectionType).toBe("wifi");
  card.hass = undefined;
  card.setConfig(config("yaml"));
  card.hass = hass;
  expect(card["_getEntityRows"]()[0].connectionType).toBe("wired");
});
