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

describe("client name icons", () => {
  const iconId = (row: ReturnType<typeof trackerRow>, linkedOnly?: boolean, domain = "tplink_router") => {
    const card = new TplinkRouterCard();
    card.setConfig({ type: "custom:tplink-router-card", linked_client_icons_only: linkedOnly });
    return card["_nameDeviceIconId"](row, domain);
  };

  it("hides an unmatched client icon only on the card that opted in", () => {
    const row = trackerRow("tplink_router", { mac: "02:00:00:00:00:03" }, "tracker");
    expect(iconId(row)).toBe("tracker");
    expect(iconId(row, false)).toBe("tracker");
    expect(iconId(row, true)).toBeUndefined();
    expect(row.deviceId).toBe("tracker");
  });

  it("keeps linked clients and infrastructure targets in both modes", () => {
    for (const linkedOnly of [true, false]) {
      expect(iconId(trackerRow("tplink_router", { mac: clientMac }, "tracker"), linkedOnly)).toBe("ac");
      expect(iconId(trackerRow("tplink_router", { mac: nodeMac }, "node"), linkedOnly)).toBe("node");
      expect(iconId(trackerRow("tplink_router", { is_main_router: false }, "satellite"), linkedOnly)).toBe("satellite");
      expect(iconId(trackerRow("tplink_router", { mac: nodeMac, is_main_router: true }), linkedOnly)).toBe("upnp");
      expect(iconId(trackerRow("tplink_router", {}), linkedOnly)).toBeUndefined();
    }
  });

  it("never adds the router icon to Deco or Omada rows", () => {
    const row = trackerRow("tplink_deco", { mac: clientMac, device_type: "client" }, "node");
    for (const domain of ["tplink_deco", "omada", "omada_open_api", "tplink_omada"]) {
      for (const linkedOnly of [true, false]) expect(iconId(row, linkedOnly, domain)).toBeUndefined();
    }
    expect(row.linkedDeviceId).toBe("ac");
  });

  it("restores the default when the option is removed from YAML", () => {
    const card = new TplinkRouterCard();
    const row = trackerRow("tplink_router", {}, "tracker");
    card.setConfig({ type: "custom:tplink-router-card", linked_client_icons_only: true });
    expect(card["_nameDeviceIconId"](row, "tplink_router")).toBeUndefined();
    card.setConfig({ type: "custom:tplink-router-card" });
    expect(card["_nameDeviceIconId"](row, "tplink_router")).toBe("tracker");
  });
});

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
