import { describe, expect, it } from "vitest";
import type { EntityRegistryEntry, HassEntity } from "../core/types";
import { mapTrackerStateToRow, type MappedTrackerRow } from "../adapters/tplink";
import { buildOmadaDeviceMetrics, mapOmadaStateToRow } from "../adapters/omada";
import { resolveAccessPointClients, type ResolveAccessPointOptions } from "./access-point-clients";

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
    expect(resolved.connection).toBe("Home IoT");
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

  it("takes signal and TX/RX from the access point, which measures the radio link the router cannot see", () => {
    const row = routerRow({ connection: "wired", mac: "02:00:00:00:00:01", tx_rate: null, rx_rate: null });
    const measured = state(omadaClient.entity_id, {
      ...omadaClient.attributes, rssi_dbm: -70, snr_db: 25, tx_rate: 144_000, rx_rate: 72_000,
    });
    const [resolved] = resolveAccessPointClients([row], { [measured.entity_id]: measured }, {
      ...options(),
      accessPointRowOf: (source) => mapOmadaStateToRow(source, "Mbps"),
    });
    expect(resolved.signalValue).toBe(-70);
    expect(resolved.signal).toBe("-70 dBm");
    expect(resolved.txRateValue).not.toBeNull();
    expect(resolved.rxRateValue).not.toBeNull();
    expect(resolved.txRate).not.toBe("—");
    expect(resolved.connection).toBe("Home IoT");
  });

  it("keeps the router's values for anything the access point did not measure", () => {
    const row = routerRow({ connection: "wired", mac: "02:00:00:00:00:01", up_speed: 1000, down_speed: 2000 });
    const [resolved] = resolveAccessPointClients([row], { [omadaClient.entity_id]: omadaClient }, {
      ...options(),
      accessPointRowOf: (source) => mapOmadaStateToRow(source, "Mbps"),
    });
    expect(resolved.upSpeedValue).toBe(row.upSpeedValue);
    expect(resolved.downSpeedValue).toBe(row.downSpeedValue);
    expect(resolved.signalValue).toBeNull();
  });

  it("reads the access point's RSSI and TX/RX activity from the client's sensors on the same device", () => {
    const row = routerRow({ connection: "wired", mac: "02:00:00:00:00:01" });
    const sensor = (entity_id: string, value: string, unit: string, name: string) =>
      ({ entity_id, state: value, attributes: { unit_of_measurement: unit, friendly_name: name } }) as HassEntity;
    const states: Record<string, HassEntity> = {
      [omadaClient.entity_id]: omadaClient,
      "sensor.phone_rssi": sensor("sensor.phone_rssi", "-70", "dBm", "Phone RSSI"),
      "sensor.phone_tx_activity": sensor("sensor.phone_tx_activity", "0.01", "MB/s", "Phone TX activity"),
      "sensor.phone_rx_activity": sensor("sensor.phone_rx_activity", "0.02", "MB/s", "Phone RX activity"),
    };
    const registry = Object.keys(states).map(
      (entity_id) => ({ entity_id, device_id: "phone", config_entry_id: "omada" }) as EntityRegistryEntry,
    );
    const [resolved] = resolveAccessPointClients([row], states, {
      ...options(),
      accessPointRowOf: (source) =>
        mapOmadaStateToRow(source, "Mbps", buildOmadaDeviceMetrics(states, registry, "phone")),
    });
    expect(resolved.signal).toBe("-70 dBm");
    expect(resolved.upSpeedValue).not.toBeNull();
    expect(resolved.downSpeedValue).not.toBeNull();
  });

  it("does nothing without access point trackers", () => {
    const row = routerRow({ connection: "wired", mac: "02:00:00:00:00:01" });
    expect(resolveAccessPointClients([row], {}, options())[0]).toBe(row);
  });
});
