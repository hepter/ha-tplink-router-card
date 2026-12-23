import { describe, expect, it } from "vitest";
import type { HassEntity } from "../core/types";
import { mapTrackerStateToRow, type MappedTrackerRow } from "../adapters/tplink";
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
    expect(resolveAccessPointClients([row], { a: omadaClient }, options({ "device_tracker.phone": "unifi" }))[0]).toBe(row);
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

describe("resolveAccessPointClients: Deco and second router sources", () => {
  const wiredRow = () =>
    routerRow({ connection: "wired", mac: "AA-BB-CC-DD-EE-FF", ip: "192.168.0.60" });
  const decoClient = state("device_tracker.guest_tv", {
    source_type: "router",
    device_type: "client",
    mac: "AA-BB-CC-DD-EE-FF",
    interface: "iot",
    connection_type: "band5",
    deco_device: "Living Room",
  });
  const secondRouterClient = state("device_tracker.ap_laptop", {
    source_type: "router",
    mac: "AA-BB-CC-DD-EE-FF",
    connection: "host",
    band: "2G",
    signal: -40,
    ap_name: "Archer AX55",
  });

  it("shows the network, band and Deco of a Deco client", () => {
    const [row] = resolveAccessPointClients(
      [wiredRow()],
      { [decoClient.entity_id]: decoClient },
      options({ [decoClient.entity_id]: "tplink_deco" }),
    );
    expect(row.connectionType).toBe("iot");
    expect(row.bandType).toBe("5g");
    expect(row.band).toBe("5G");
    expect(row.apName).toBe("Living Room");
  });

  it("uses a client of a second tplink_router entry, but never a tracker of the card's own entry", () => {
    const sources = { [secondRouterClient.entity_id]: secondRouterClient };
    const platforms = { [secondRouterClient.entity_id]: "tplink_router" };
    const [row] = resolveAccessPointClients([wiredRow()], sources, options(platforms));
    expect(row.bandType).toBe("2g");
    expect(row.apName).toBe("Archer AX55");
    const own = {
      ...options(platforms),
      isOwnTracker: (id: string) => id === secondRouterClient.entity_id,
    };
    const [unchanged] = resolveAccessPointClients([wiredRow()], sources, own);
    expect(unchanged.connectionType).toBe("wired");
  });

  it("copies only the network, band and access point, not the source's other fields", () => {
    const [row] = resolveAccessPointClients(
      [wiredRow()],
      { [secondRouterClient.entity_id]: secondRouterClient },
      options({ [secondRouterClient.entity_id]: "tplink_router" }),
    );
    expect(row.signalValue).toBeNull();
    expect(row.signal).toBe(wiredRow().signal);
  });

  it("keeps the Omada match when a Deco reports the same client", () => {
    const omada = state("device_tracker.phone", {
      ...omadaClient.attributes,
      mac: "AA-BB-CC-DD-EE-FF",
    });
    const [row] = resolveAccessPointClients(
      [wiredRow()],
      { [omada.entity_id]: omada, [decoClient.entity_id]: decoClient },
      options({ [omada.entity_id]: "omada_open_api", [decoClient.entity_id]: "tplink_deco" }),
    );
    expect(row.apName).toBe("EAP670");
    expect(row.connection).toBe("Home IoT");
  });

  it("skips a MAC reported by two Deco or router clients", () => {
    const other = state("device_tracker.guest_tv_2", { ...decoClient.attributes });
    const [row] = resolveAccessPointClients(
      [wiredRow()],
      { [decoClient.entity_id]: decoClient, [other.entity_id]: other },
      options({ [decoClient.entity_id]: "tplink_deco", [other.entity_id]: "tplink_router" }),
    );
    expect(row.connectionType).toBe("wired");
  });

  it("ignores Deco units, mesh nodes, wired clients and clients with no band", () => {
    const sources = {
      "device_tracker.deco_unit": state("device_tracker.deco_unit", {
        device_type: "deco",
        mac: "AA-BB-CC-DD-EE-FF",
        connection_type: ["band5"],
        deco_device: "Living Room",
      }),
      "device_tracker.node": state("device_tracker.node", {
        is_main_router: false,
        mac: "AA-BB-CC-DD-EE-FF",
        band: "5G",
        connection: "host",
      }),
    };
    const platforms = {
      "device_tracker.deco_unit": "tplink_deco",
      "device_tracker.node": "tplink_router",
    };
    expect(
      resolveAccessPointClients([wiredRow()], sources, options(platforms))[0].connectionType,
    ).toBe("wired");
    for (const attributes of [
      { mac: "AA-BB-CC-DD-EE-FF", connection_type: "wired", deco_device: "Living Room" },
      { mac: "AA-BB-CC-DD-EE-FF", connection: "host" },
    ]) {
      const tracker = state("device_tracker.client", attributes);
      const [row] = resolveAccessPointClients(
        [wiredRow()],
        { [tracker.entity_id]: tracker },
        options({ [tracker.entity_id]: "tplink_deco" }),
      );
      expect(row.connectionType).toBe("wired");
    }
  });

  it('does not count ssid "unknown" as Wi-Fi', () => {
    const unknown = state("device_tracker.phone", {
      source_type: "router",
      mac: "AA-BB-CC-DD-EE-FF",
      ssid: "unknown",
    });
    const [row] = resolveAccessPointClients(
      [wiredRow()],
      { [unknown.entity_id]: unknown },
      options(),
    );
    expect(row.connectionType).toBe("wired");
    const named = state("device_tracker.phone", { ...unknown.attributes, connected_ap: "EAP670" });
    const [withAp] = resolveAccessPointClients(
      [wiredRow()],
      { [named.entity_id]: named },
      options(),
    );
    expect(withAp.connection).toBe("Wi-Fi");
    expect(withAp.apName).toBe("EAP670");
  });
});
