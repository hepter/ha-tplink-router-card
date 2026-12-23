import { describe, expect, it } from "vitest";
import type { HassEntity } from "../core/types";
import { mapTrackerStateToRow, type MappedTrackerRow } from "../adapters/tplink";
import {
  bandOf,
  readAccessPointSource,
  resolveAccessPointClients,
  type ResolveAccessPointOptions,
} from "./access-point-clients";

const state = (entity_id: string, attributes: Record<string, unknown>, value = "home"): HassEntity =>
  ({ entity_id, state: value, attributes }) as HassEntity;

const routerRow = (attributes: Record<string, unknown>, value = "home", id = "device_tracker.router_client") =>
  mapTrackerStateToRow(state(id, attributes, value), "Mbps", "auto");

const wiredRow = (mac = "02:00:00:00:00:01") => routerRow({ connection: "wired", mac, ap_name: "*Archer AX72" });

// Omada (omada_open_api / tplink_omada) client tracker.
const omadaClient = state("device_tracker.phone", {
  source_type: "router",
  mac: "02-00-00-00-00-01",
  ip: "192.168.0.10",
  ssid: "Home IoT",
  band: "2.4 GHz",
  connected_ap: "EAP670",
  connection_type: "wireless",
});

const options = (isClientRow: (row: MappedTrackerRow) => boolean = () => true): ResolveAccessPointOptions => ({
  isClientRow,
});

const resolveOne = (row: MappedTrackerRow, ...sources: HassEntity[]) =>
  resolveAccessPointClients([row], Object.fromEntries(sources.map((s) => [s.entity_id, s])), options())[0];

describe("resolveAccessPointClients", () => {
  it("shows a wired client with one MAC match with its network, band and access point", () => {
    const resolved = resolveOne(routerRow({ connection: "wired", mac: "02:00:00:00:00:01", ip: "192.168.0.10", ap_name: "*Archer AX72" }), omadaClient);
    expect(resolved.connectionType).toBe("iot");
    expect(resolved.connection).toBe("Home IoT");
    expect(resolved.bandType).toBe("2g");
    expect(resolved.band).toBe("2G");
    expect(resolved.apName).toBe("EAP670");
    expect(resolved.apIsMainNode).toBe(false);
  });

  it("takes a Deco client tracker (band5 link type, guest interface, deco_device) as a source", () => {
    const deco = state("device_tracker.deco_tablet", {
      source_type: "router",
      mac: "02:00:00:00:00:01",
      connection_type: "band5",
      interface: "guest",
      deco_device: "Hallway",
    });
    expect(resolveOne(wiredRow(), deco)).toMatchObject({
      connection: "Wi-Fi", connectionType: "guest", bandType: "5g", band: "5G", apName: "Hallway",
    });
  });

  it("takes a client of a second TP-Link router or mesh in access point mode as a source", () => {
    const secondRouter = state("device_tracker.upstairs_phone", {
      source_type: "router",
      mac: "02:00:00:00:00:01",
      connection: "host",
      band: "5G",
      ap_name: "*Deco X50",
    });
    expect(resolveOne(wiredRow(), secondRouter)).toMatchObject({
      connectionType: "wifi", bandType: "5g", apName: "Deco X50", apIsMainNode: false,
    });
  });

  it("accepts a source from an integration it has never seen when the tracker says it is wireless", () => {
    const unknownIntegration = state("device_tracker.other", {
      macaddress: "02:00:00:00:00:01",
      wireless: true,
      access_point: "Garage AP",
      frequency: 5180,
    });
    expect(resolveOne(wiredRow(), unknownIntegration)).toMatchObject({
      connection: "Wi-Fi", connectionType: "wifi", bandType: "5g", apName: "Garage AP",
    });
  });

  it("fills every column the source reports into the matching field", () => {
    const omada = state("device_tracker.laptop", {
      source_type: "router",
      mac: "02:00:00:00:00:01",
      ssid: "Home",
      connected_ap: "EAP670",
      connection_type: "wireless",
      band: "5 GHz",
      channel: 149,
      rssi: -61,
      snr: 34,
      signal_strength_percent: 82,
      wifi_mode: "11ax",
      power_save: "off",
      tx_rate: 1201,
      rx_rate: 864,
      vendor: "Intel",
    });
    const resolved = resolveOne(wiredRow(), omada);
    expect(resolved).toMatchObject({
      ssid: "Home",
      connectedTo: "EAP670",
      channel: "149",
      channelValue: 149,
      signalValue: -61,
      signal: "-61 dBm",
      snrValue: 34,
      snr: "34 dB",
      signalStrengthValue: 82,
      wifiModeValue: 6,
      powerSaveValue: 0,
      powerSave: "Off",
      vendor: "Intel",
    });
    expect(resolved.txRateValue).toBeGreaterThan(0);
    expect(resolved.rxRateValue).toBeGreaterThan(0);
    expect(resolved.signalColor).not.toBe(wiredRow().signalColor);
  });

  it("reads the same fields from router / Deco attribute names", () => {
    const deco = state("device_tracker.deco_laptop", {
      mac: "02:00:00:00:00:01",
      connection_type: "band5",
      deco_device: "Office",
      signal: -55,
      tx_rate: 866000,
      rx_rate: 650000,
    });
    const resolved = resolveOne(wiredRow(), deco);
    expect(resolved).toMatchObject({ connectedTo: "Office", signalValue: -55, apName: "Office" });
    expect(resolved.txRateValue).toBeGreaterThan(0);
  });

  it("keeps a value the router row already has", () => {
    const row = routerRow({ connection: "wired", mac: "02:00:00:00:00:01", signal: -40, tx_rate: 1000 });
    const omada = state("device_tracker.laptop", { ...omadaClient.attributes, rssi: -70, tx_rate: 300 });
    const resolved = resolveOne(row, omada);
    expect(resolved.signalValue).toBe(-40);
    expect(resolved.txRateValue).toBe(row.txRateValue);
  });

  it("leaves a field empty when the source does not report it", () => {
    const resolved = resolveOne(wiredRow(), omadaClient);
    expect(resolved).toMatchObject({ snr: "—", snrValue: null, wifiMode: "—", powerSave: "—", channel: "—" });
  });

  it("clears the router name and main badge when the matching source does not name its AP", () => {
    const phone = state(omadaClient.entity_id, { mac: "02:00:00:00:00:01", ssid: "Home", band: "5 GHz" });
    expect(resolveOne(wiredRow(), phone)).toMatchObject({
      connectionType: "wifi", band: "5G", apName: "—", apNameValue: null, apIsMainNode: false,
    });
  });

  it("does not match by IP: a different device with the same IP stays wired", () => {
    const row = routerRow({ connection: "wired", mac: "aa:bb:cc:dd:ee:ff", ip: "192.168.0.10" });
    expect(resolveOne(row, omadaClient)).toBe(row);
  });

  it("skips a MAC reported by more than one source", () => {
    const deco = state("device_tracker.deco_phone", { mac: "02:00:00:00:00:01", connection_type: "band5" });
    const row = wiredRow();
    expect(resolveOne(row, omadaClient, deco)).toBe(row);
  });

  it("never uses the rows' own trackers as a source", () => {
    const own = routerRow({ connection: "IoT", band: "2G", mac: "02:00:00:00:00:01" }, "home", "device_tracker.own");
    const wired = wiredRow();
    const rows = resolveAccessPointClients(
      [wired, own],
      { [own.entity_id]: state(own.entity_id, { connection: "IoT", band: "2G", mac: "02:00:00:00:00:01" }) },
      options(),
    );
    expect(rows[0]).toBe(wired);
  });

  it("ignores trackers that do not report a Wi-Fi client", () => {
    const row = wiredRow();
    const sources = [
      state("device_tracker.gps", { source_type: "gps", mac: "02:00:00:00:00:01", ssid: "Home" }),
      state("device_tracker.switch_port", { mac: "02:00:00:00:00:01", connection_type: "wired", ssid: "Home" }),
      state("device_tracker.flagged", { mac: "02:00:00:00:00:01", wireless: false, band: "5G" }),
      state("device_tracker.no_hint", { source_type: "router", mac: "02:00:00:00:00:01", ip: "192.168.0.10" }),
      state("device_tracker.mesh_node", { mac: "02:00:00:00:00:01", is_main_router: false, connection_type: "band5" }),
      state("device_tracker.deco_unit", { mac: "02:00:00:00:00:01", device_type: "deco", connection_type: "band5" }),
      state("sensor.not_a_tracker", { mac: "02:00:00:00:00:01", ssid: "Home" }),
      // The access point's own tracker (omada_open_api network device): no Wi-Fi client data.
      state("device_tracker.eap670", { source_type: "router", mac: "02:00:00:00:00:01", host_name: "EAP670", model: "EAP670(US) v2.0", detail_status: "Connected" }),
    ];
    for (const source of sources) expect(resolveOne(row, source)).toBe(row);
  });

  it("leaves nodes (router, mesh node, Deco unit) unchanged", () => {
    const node = routerRow({ connection: "wired", mac: "02:00:00:00:00:01" }, "home", "device_tracker.deco_hall");
    const opts = options((row) => row.entity_id !== "device_tracker.deco_hall");
    expect(resolveAccessPointClients([node], { a: omadaClient }, opts)[0]).toBe(node);
  });

  it("leaves offline rows, wireless rows and offline sources unchanged", () => {
    const offlineRow = routerRow({ connection: "wired", mac: "02:00:00:00:00:01" }, "not_home");
    const wifi = routerRow({ connection: "IoT", band: "2G", mac: "02:00:00:00:00:01" });
    const wired = routerRow({ connection: "wired", mac: "11:22:33:44:55:66" });
    const offlineAp = state("device_tracker.old", { ...omadaClient.attributes, mac: "11-22-33-44-55-66" }, "not_home");
    const rows = resolveAccessPointClients([offlineRow, wifi, wired], { a: omadaClient, b: offlineAp }, options());
    expect(rows[0]).toBe(offlineRow);
    expect(rows[1]).toBe(wifi);
    expect(rows[2]).toBe(wired);
  });

  it("does nothing without sources", () => {
    const row = wiredRow();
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

describe("readAccessPointSource", () => {
  it("reads the SSID, AP and band from Omada attributes", () => {
    expect(readAccessPointSource(omadaClient)).toEqual({
      ssid: "Home IoT", apName: "EAP670", bandType: "2g", interfaceName: null,
    });
  });
});

describe("bandOf", () => {
  it.each([
    ["2.4 GHz", "2g"], ["2.4GHz", "2g"], ["2G", "2g"], ["band2_4", "2g"], ["24GHz", "2g"], ["2412", "2g"],
    ["5 GHz", "5g"], ["5G", "5g"], ["band5", "5g"], ["5180 MHz", "5g"],
    ["6 GHz", "6g"], ["6G", "6g"], ["band6", "6g"], ["5955", "6g"],
    ["80MHz", "unknown"], ["host", "unknown"], [null, "unknown"],
  ])("%s -> %s", (input, expected) => {
    expect(bandOf(input)).toBe(expected);
  });
});
