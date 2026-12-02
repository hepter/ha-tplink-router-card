import { describe, expect, it } from "vitest";
import type { HassEntity } from "../core/types";
import { mapTrackerStateToRow } from "../adapters/tplink";
import { resolveAccessPointClients } from "./access-point-clients";

const state = (entity_id: string, attributes: Record<string, unknown>, value = "home"): HassEntity =>
  ({ entity_id, state: value, attributes }) as HassEntity;

const routerRow = (attributes: Record<string, unknown>) =>
  mapTrackerStateToRow(state("device_tracker.router_client", attributes), "Mbps", "auto");

const omadaClient = state("device_tracker.phone", {
  source_type: "router",
  mac: "02-00-00-00-00-01",
  ip: "192.168.0.10",
  ssid: "Home IoT",
  band: "2.4 GHz",
  connected_ap: "EAP670",
  connection_type: "wireless",
});

describe("resolveAccessPointClients", () => {
  it("shows a wired router client that an access point reports with its network, band and access point", () => {
    const row = routerRow({ connection: "wired", mac: "02:00:00:00:00:01", ip: "192.168.0.10", ap_name: "*Archer AX72" });
    const [resolved] = resolveAccessPointClients([row], { [omadaClient.entity_id]: omadaClient });
    expect(resolved.connectionType).toBe("iot");
    expect(resolved.connection).toBe("Home IoT");
    expect(resolved.bandType).toBe("2g");
    expect(resolved.band).toBe("2G");
    expect(resolved.apName).toBe("EAP670");
    expect(resolved.apIsMainNode).toBe(false);
  });

  it("reads the access point's band written with a space (5 GHz)", () => {
    const five = state("device_tracker.tv", { ...omadaClient.attributes, mac: "aa-bb-cc-00-11-22", ip: "192.168.0.50", band: "5 GHz", ssid: "Home" });
    const row = routerRow({ connection: "wired", mac: "aa:bb:cc:00:11:22", ip: "192.168.0.50" });
    const [resolved] = resolveAccessPointClients([row], { [five.entity_id]: five });
    expect(resolved.bandType).toBe("5g");
    expect(resolved.connectionType).toBe("wifi");
  });

  it("matches by IP when the MAC differs (randomised MAC)", () => {
    const row = routerRow({ connection: "wired", mac: "aa:bb:cc:dd:ee:ff", ip: "192.168.0.10" });
    const [resolved] = resolveAccessPointClients([row], { [omadaClient.entity_id]: omadaClient });
    expect(resolved.apName).toBe("EAP670");
  });

  it("leaves truly wired clients, wireless router clients and offline access point clients alone", () => {
    const wired = routerRow({ connection: "wired", mac: "11:22:33:44:55:66", ip: "192.168.0.23" });
    const wifi = routerRow({ connection: "IoT", band: "2G", mac: "02:00:00:00:00:01", ip: "192.168.0.10" });
    const offline = state("device_tracker.old", { ...omadaClient.attributes, mac: "11-22-33-44-55-66", ip: "192.168.0.23" }, "not_home");
    const rows = resolveAccessPointClients([wired, wifi], { a: omadaClient, b: offline });
    expect(rows[0]).toBe(wired);
    expect(rows[1]).toBe(wifi);
  });

  it("does nothing without access point trackers", () => {
    const row = routerRow({ connection: "wired", mac: "02:00:00:00:00:01" });
    expect(resolveAccessPointClients([row], {})[0]).toBe(row);
  });
});
