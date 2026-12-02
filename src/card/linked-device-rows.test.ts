import { describe, expect, it } from "vitest";
import { TplinkRouterCard } from "./tplink-router-card";

const nodeMac = "02:00:00:00:00:01";
const clientMac = "02:00:00:00:00:02";

const trackerRow = (
  domain: "tplink_router" | "tplink_deco",
  attributes: Record<string, unknown>,
  ownDeviceId?: string,
) => {
  const card = new TplinkRouterCard();
  const entityId = "device_tracker.test";
  card.hass = {
    states: { [entityId]: { entity_id: entityId, state: "home", attributes } },
    callWS: async () => { throw new Error("Unexpected WebSocket call"); },
  };
  card["_config"] = { type: "custom:tplink-router-card", entry_id: "network" };
  card["_entityRegistry"] = [
    { entity_id: entityId, platform: domain, config_entry_id: "network", device_id: ownDeviceId },
  ];
  card["_deviceRegistry"] = [
    { id: "node", config_entry_id: "network", identifiers: [[domain, "main"]] },
    { id: "upnp", config_entry_id: "upnp-entry", connections: [["mac", nodeMac]] },
    { id: "ac", config_entry_id: "gree-entry", connections: [["mac", clientMac]] },
  ];
  card["_entryDomainById"] = new Map([["upnp-entry", "upnp"], ["gree-entry", "gree"]]);
  const [row] = card["_getEntityRows"]();
  return row;
};

describe("linked device column", () => {
  it("does not link router hardware or EasyMesh node rows to UPnP", () => {
    const row = (attrs: Record<string, unknown>, id?: string) =>
      trackerRow("tplink_router", { mac: nodeMac, ...attrs }, id);
    expect(row({ is_main_router: false }, "satellite")).toMatchObject({
      deviceId: "satellite", linkedDeviceId: undefined, linkedIconDeviceId: undefined,
    });
    expect(row({ is_main_router: true }, "node").linkedDeviceId).toBeUndefined();
    expect(row({}, "node").linkedDeviceId).toBeUndefined();
    expect(row({ is_main_router: false })).toMatchObject({
      deviceId: undefined, linkedDeviceId: undefined, linkedIconDeviceId: "upnp",
    });
    expect(trackerRow("tplink_router", { mac: clientMac }, "tracker")).toMatchObject({
      linkedDeviceId: "ac", linkedIconDeviceId: "ac",
    });
  });

  it("links a Deco client but not the Deco node when both trackers share the node device", () => {
    const row = (type: string, mac: string) =>
      trackerRow("tplink_deco", { device_type: type, mac }, "node");
    expect(row("client", clientMac)).toMatchObject({ deviceId: "node", linkedDeviceId: "ac", linkedIntegration: "gree" });
    expect(row("deco", nodeMac).linkedDeviceId).toBeUndefined();
  });
});
