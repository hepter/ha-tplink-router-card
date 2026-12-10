import type { TemplateResult } from "lit";
import { expect, it } from "vitest";
import type { HomeAssistant, TplinkRouterCardConfig } from "../core/types";
import { TplinkRouterCard } from "./tplink-router-card";

const entryId = "initial-sort";
const clients = [
  { id: "camera", name: "Kamera", ip: "192.0.2.10", down: 100, state: "home" },
  { id: "sensor", name: "Sensör", ip: "0.0.0.0", down: 0, state: "home" },
  { id: "laptop", name: "Dizüstü", ip: "192.0.2.2", down: 4000, state: "home" },
  { id: "printer", name: "Yazıcı", ip: "192.0.2.3", down: 20000, state: "not_home" },
];
const initialOrder = clients.map(({ name }) => name);
const names = new Set(initialOrder);
const config: TplinkRouterCardConfig = {
  type: "custom:tplink-router-card",
  entry_id: entryId,
  column_layout: [{ key: "name" }, { key: "ip" }, { key: "down" }],
};
const hass: HomeAssistant = {
  states: Object.fromEntries(clients.map(({ id, name, ip, down, state }) => {
    const entity_id = `device_tracker.${id}`;
    return [entity_id, {
      entity_id,
      state,
      attributes: { friendly_name: name, ip, connection: "wired", down_speed: down },
    }];
  })),
  callWS: async () => { throw new Error("Unexpected WebSocket request"); },
};

const makeCard = (options: Partial<TplinkRouterCardConfig> = {}) => {
  const card = new TplinkRouterCard();
  card.setConfig({ ...config, ...options });
  card.hass = hass;
  card["_entries"] = [{ entry_id: entryId, domain: "tplink_router", title: "Router" }];
  card["_entityRegistry"] = Object.keys(hass.states).map((entity_id) => ({
    entity_id, platform: "tplink_router", config_entry_id: entryId,
  }));
  card["_loaded"] = true;
  card["_isCardVisible"] = false;
  return card;
};

function* templates(value: unknown): Generator<TemplateResult> {
  if (Array.isArray(value)) {
    for (const item of value) yield* templates(item);
  } else if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const result = value as TemplateResult;
    yield result;
    yield* templates(result.values);
  }
}

const renderedNames = (card: TplinkRouterCard) => {
  for (const template of templates(card.render())) {
    const bodyIndex = template.strings.findIndex((text) => text.trimEnd().endsWith("<tbody>"));
    if (bodyIndex === -1) continue;
    const rows: unknown = template.values[bodyIndex];
    if (!Array.isArray(rows)) throw new Error("Missing table rows");
    return rows.map((row) => Array.from(templates(row)).flatMap((cell) => cell.values)
      .find((value) => typeof value === "string" && names.has(value)));
  }
  throw new Error("Missing table body");
};

const clickColumn = (card: TplinkRouterCard, key: string, shiftKey = false) => {
  card["_toggleSort"]({ shiftKey } as MouseEvent, key);
};

it("opens two cards on the same entry with independent numeric IP sorting and empty IPs last", () => {
  const asc = makeCard({ default_sort: { key: "ip" } });
  const desc = makeCard({ default_sort: { key: "ip", direction: "desc" } });
  expect(renderedNames(asc)).toEqual(["Dizüstü", "Yazıcı", "Kamera", "Sensör"]);
  expect(renderedNames(desc)).toEqual(["Kamera", "Yazıcı", "Dizüstü", "Sensör"]);
});

it("uses the existing offline-last download sorting at startup", () => {
  const card = makeCard({ default_sort: { key: "down", direction: "desc" } });
  expect(renderedNames(card)).toEqual(["Dizüstü", "Kamera", "Sensör", "Yazıcı"]);
});

it("keeps the input order without a preference and honors an ordinary header click", () => {
  const card = makeCard();
  expect(renderedNames(card)).toEqual(initialOrder);
  clickColumn(card, "ip");
  expect(renderedNames(card)).toEqual(["Dizüstü", "Yazıcı", "Kamera", "Sensör"]);
});

it("ignores an initial sort on a hidden or unknown column, or an invalid direction", () => {
  const hidden = makeCard({
    column_layout: [{ key: "name" }],
    default_sort: { key: "ip", direction: "asc" },
  });
  const unknown = makeCard({ default_sort: { key: "unknown" } });
  const invalidDirection = makeCard({
    default_sort: { key: "ip", direction: "sideways" } as unknown as TplinkRouterCardConfig["default_sort"],
  });
  for (const card of [hidden, unknown, invalidDirection]) {
    expect(renderedNames(card)).toEqual(initialOrder);
  }
});

it("honors a manual sort across data updates and unchanged default settings", () => {
  const setting = { key: "ip", direction: "desc" } as const;
  const card = makeCard({ default_sort: setting });
  expect(renderedNames(card)).toEqual(["Kamera", "Yazıcı", "Dizüstü", "Sensör"]);
  clickColumn(card, "name");
  card.hass = { ...hass, states: { ...hass.states } };
  card.setConfig({ ...config, title: "New title", default_sort: { ...setting } });
  expect(renderedNames(card)).toEqual(["Dizüstü", "Kamera", "Sensör", "Yazıcı"]);
});

it("allows manual clearing and reopens with the configured default", () => {
  const setting = { key: "ip", direction: "desc" } as const;
  const card = makeCard({ default_sort: setting });
  clickColumn(card, "ip");
  card.setConfig({ ...config, default_sort: setting });
  expect(renderedNames(card)).toEqual(initialOrder);
  expect(renderedNames(makeCard({ default_sort: setting }))).toEqual([
    "Kamera", "Yazıcı", "Dizüstü", "Sensör",
  ]);
});

it("updates the initial sort on a real config change and removes it when the option is removed", () => {
  const card = makeCard({ default_sort: { key: "ip", direction: "asc" } });
  card.setConfig({ ...config, default_sort: { key: "ip", direction: "desc" } });
  expect(renderedNames(card)).toEqual(["Kamera", "Yazıcı", "Dizüstü", "Sensör"]);
  card.setConfig(config);
  expect(renderedNames(card)).toEqual(initialOrder);
});
