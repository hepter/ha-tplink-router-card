import { describe, expect, it } from "vitest";
import type { HassEntity } from "../core/types";
import { mapTrackerStateToRow, type MappedTrackerRow } from "../adapters/tplink";
import {
  nameRouterWirelessClients,
  resolveAccessPointClients,
  type ResolveAccessPointOptions,
} from "./access-point-clients";

const state = (entity_id: string, attributes: Record<string, unknown>, value = "home"): HassEntity =>
  ({ entity_id, state: value, attributes }) as HassEntity;

const routerRow = (attributes: Record<string, unknown>, value = "home", id = "device_tracker.router_client") =>
  mapTrackerStateToRow(state(id, attributes, value), "Mbps", "auto");

const omadaClient = state("device_tracker.phone", {
  source_type: "router",
  mac: "02-00-00-00-00-01",
  ip: "192.168.0.10",
  ssid: "Home IoT",
  band: "2.4 GHz",
  connected_ap: "EAP670",
  connection_type: "wireless",
});

const options = (
  platforms: Record<string, string> = { "device_tracker.phone": "omada_open_api" },
  isClientRow: (row: MappedTrackerRow) => boolean = () => true,
): ResolveAccessPointOptions => ({ platformOf: (id) => platforms[id], isClientRow });

describe("resolveAccessPointClients", () => {
  it("shows a wired client with one MAC match with its network, band and access point", () => {
    const row = routerRow({ connection: "wired", mac: "02:00:00:00:00:01", ip: "192.168.0.10", ap_name: "*Archer AX72" });
    const [resolved] = resolveAccessPointClients([row], { [omadaClient.entity_id]: omadaClient }, options());
    expect(resolved.connectionType).toBe("iot");
    expect(resolved.connection).toBe("iot");
    expect(resolved.ssid).toBe("Home IoT");
    expect(resolved.bandType).toBe("2g");
    expect(resolved.band).toBe("2G");
    expect(resolved.apName).toBe("EAP670");
    expect(resolved.apIsMainNode).toBe(false);
  });

  it("reads the access point's band written with a space (5 GHz)", () => {
    const five = state("device_tracker.tv", { ...omadaClient.attributes, mac: "aa-bb-cc-00-11-22", band: "5 GHz", ssid: "Home" });
    const row = routerRow({ connection: "wired", mac: "aa:bb:cc:00:11:22" });
    const [resolved] = resolveAccessPointClients([row], { [five.entity_id]: five }, options({ "device_tracker.tv": "tplink_omada" }));
    expect(resolved.bandType).toBe("5g");
    expect(resolved.connectionType).toBe("wifi");
    expect(resolved.connection).toBe("wifi");
  });

  it("labels a main network client like the router's own main network", () => {
    const five = state("device_tracker.tv", { ...omadaClient.attributes, mac: "aa-bb-cc-00-11-22", band: "5 GHz", ssid: "Home" });
    const row = routerRow({ connection: "wired", mac: "aa:bb:cc:00:11:22" });
    const [resolved] = resolveAccessPointClients([row], { [five.entity_id]: five }, {
      ...options({ "device_tracker.tv": "omada_open_api" }),
      mainNetworkLabel: "host",
    });
    expect(resolved).toMatchObject({ connection: "host", connectionType: "wifi", ssid: "Home" });
  });

  it("clears the router name and main badge when the matching AP tracker does not name its AP", () => {
    const row = routerRow({ connection: "wired", mac: "02:00:00:00:00:01", ap_name: "*Archer" });
    const phone = state(omadaClient.entity_id, { mac: row.mac, ssid: "Home", band: "5 GHz" });
    const [resolved] = resolveAccessPointClients([row], { [phone.entity_id]: phone }, options());
    expect(resolved).toMatchObject({
      connectionType: "wifi", band: "5G", apName: "—", apNameValue: null, apIsMainNode: false,
    });
  });

  it("does not match by IP: a different device with the same IP stays wired", () => {
    const row = routerRow({ connection: "wired", mac: "aa:bb:cc:dd:ee:ff", ip: "192.168.0.10" });
    expect(resolveAccessPointClients([row], { [omadaClient.entity_id]: omadaClient }, options())[0]).toBe(row);
  });

  it("skips a MAC reported by more than one access point tracker", () => {
    const other = state("device_tracker.phone_2", { ...omadaClient.attributes, ssid: "Guest", connected_ap: "EAP245" });
    const row = routerRow({ connection: "wired", mac: "02:00:00:00:00:01" });
    const opts = options({ "device_tracker.phone": "omada_open_api", "device_tracker.phone_2": "omada_open_api" });
    expect(resolveAccessPointClients([row], { a: omadaClient, b: other }, opts)[0]).toBe(row);
  });

  it("ignores trackers that are not from a known access point integration", () => {
    const row = routerRow({ connection: "wired", mac: "02:00:00:00:00:01" });
    expect(resolveAccessPointClients([row], { a: omadaClient }, options({ "device_tracker.phone": "tplink_deco" }))[0]).toBe(row);
    expect(resolveAccessPointClients([row], { a: omadaClient }, options({}))[0]).toBe(row);
  });

  it("leaves nodes (router, mesh node, Deco unit) unchanged", () => {
    const node = routerRow({ connection: "wired", mac: "02:00:00:00:00:01" }, "home", "device_tracker.deco_hall");
    const opts = options(undefined, (row) => row.entity_id !== "device_tracker.deco_hall");
    expect(resolveAccessPointClients([node], { a: omadaClient }, opts)[0]).toBe(node);
  });

  it("leaves offline rows, wireless rows and offline access point clients unchanged", () => {
    const offlineRow = routerRow({ connection: "wired", mac: "02:00:00:00:00:01" }, "not_home");
    const wifi = routerRow({ connection: "IoT", band: "2G", mac: "02:00:00:00:00:01" });
    const wired = routerRow({ connection: "wired", mac: "11:22:33:44:55:66" });
    const offlineAp = state("device_tracker.old", { ...omadaClient.attributes, mac: "11-22-33-44-55-66" }, "not_home");
    const opts = options({ "device_tracker.phone": "omada_open_api", "device_tracker.old": "omada_open_api" });
    const rows = resolveAccessPointClients([offlineRow, wifi, wired], { a: omadaClient, b: offlineAp }, opts);
    expect(rows[0]).toBe(offlineRow);
    expect(rows[1]).toBe(wifi);
    expect(rows[2]).toBe(wired);
  });

  it("does nothing without access point trackers", () => {
    const row = routerRow({ connection: "wired", mac: "02:00:00:00:00:01" });
    expect(resolveAccessPointClients([row], {}, options())[0]).toBe(row);
  });

  it("takes RSSI, SNR and signal % of the access point client when the router has none", () => {
    const row = routerRow({ connection: "wired", mac: "02:00:00:00:00:01" });
    expect(row.signalValue).toBeNull();
    const [resolved] = resolveAccessPointClients([row], { [omadaClient.entity_id]: omadaClient }, {
      ...options(),
      metricsOf: (id) => (id === omadaClient.entity_id ? { rssi: -48, snr: 47, signalPercent: 100 } : undefined),
    });
    expect(resolved).toMatchObject({
      signal: "-48 dBm", signalValue: -48, snr: "47 dB", snrValue: 47,
      signalStrength: "100%", signalStrengthValue: 100,
    });
    expect(resolved.signalColor).toBe("var(--signal-excellent)");
  });

  it("prefers radio attributes on the access point tracker over sensor metrics", () => {
    const phone = state(omadaClient.entity_id, { ...omadaClient.attributes, rssi: -71, snr: 22 });
    const row = routerRow({ connection: "wired", mac: "02:00:00:00:00:01" });
    const [resolved] = resolveAccessPointClients([row], { [phone.entity_id]: phone }, {
      ...options(),
      metricsOf: () => ({ rssi: -40, snr: 50, signalPercent: 90 }),
    });
    expect(resolved).toMatchObject({ signalValue: -71, snrValue: 22, signalStrengthValue: 90 });
  });

  it("leaves the radio columns empty when the access point has no metrics", () => {
    const row = routerRow({ connection: "wired", mac: "02:00:00:00:00:01" });
    const [resolved] = resolveAccessPointClients([row], { [omadaClient.entity_id]: omadaClient }, options());
    expect(resolved).toMatchObject({ signal: "—", signalValue: null, snr: "—", snrValue: null, signalStrength: "—" });
  });
});

describe("nameRouterWirelessClients", () => {
  const all = () => true;
  it("names the router as the access point of its own wireless clients", () => {
    const wifi = routerRow({ connection: "IoT", band: "2G", mac: "02:00:00:00:00:09" });
    const wired = routerRow({ connection: "wired", mac: "02:00:00:00:00:0a" });
    const [a, b] = nameRouterWirelessClients([wifi, wired], "Archer AX72", all);
    expect(a).toMatchObject({ apName: "Archer AX72", apNameValue: "Archer AX72", apIsMainNode: true });
    expect(b).toBe(wired);
  });

  it("keeps an access point client's own access point", () => {
    const row = { ...routerRow({ connection: "IoT", mac: "02:00:00:00:00:01" }), apName: "EAP670", apNameValue: "EAP670" };
    expect(nameRouterWirelessClients([row], "Archer AX72", all)[0]).toBe(row);
  });

  it("changes nothing when the entry has a satellite node or no router name", () => {
    const wifi = routerRow({ connection: "IoT", mac: "02:00:00:00:00:09" });
    const node = { ...routerRow({ connection: "wired", mac: "02:00:00:00:00:0b" }), meshRole: "satellite" as const };
    expect(nameRouterWirelessClients([wifi, node], "Archer AX72", all)[0]).toBe(wifi);
    expect(nameRouterWirelessClients([wifi], null, all)[0]).toBe(wifi);
  });

  it("still names the clients when the only node is the main router", () => {
    const wifi = routerRow({ connection: "host", band: "5G", mac: "02:00:00:00:00:09" });
    const main = { ...routerRow({ mac: "02:00:00:00:00:0c" }), meshRole: "main" as const };
    const [a, b] = nameRouterWirelessClients([wifi, main], "Archer AX72", all);
    expect(a.apName).toBe("Archer AX72");
    expect(b).toBe(main);
  });
});
