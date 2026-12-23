import { LitElement, html, nothing } from "lit";
import { cardStyles } from "./styles";
import { localize, localizeLabel } from "../i18n";
import { buildDiagnosticPackage } from "../utils/export-utils";
import {
  DEFAULT_HEADER_ACTION_GROUPS,
  HEADER_ACTION_GROUPS,
  matchAction,
  resolveHeaderActionGroups,
  type HeaderActionGroup,
} from "../utils/action-matcher";
import {
  isInvertedBlockSwitch,
  requiresHoldForAction,
  resolveActionRole,
} from "../utils/action-role";
import { selectDefaultColumnKeys } from "../utils/default-columns";
import { buildColumnMaxWidthStyle } from "../utils/column-style";
import { collapseDoubledDeviceName } from "../utils/entity-name";
import { resolveActionIcon } from "../utils/action-icon";
import { countIntegrationDisabledTrackers } from "../utils/disabled-trackers";
import { ipSortKey } from "../utils/ip-sort";
import { buildServiceRowActions } from "../utils/service-row-actions";
import {
  buildActionDeviceOptions,
  type ActionDeviceOption,
} from "../utils/action-device-options";
import { formatBytes, formatDuration, formatSpeed } from "../utils/format";
import { buildOmadaClientMetrics, buildOmadaRows, isLikelyOmadaTrackerByAttrs } from "../adapters/omada";
import {
  applyMeshParentNames,
  applyMeshSignalScale,
  detectLinkRateUnit,
  mapTrackerStateToRow,
  meshSignalLevelColor,
  normalizeMac,
  preferredRouterDeviceIds,
  selectRouterTrackers,
  toNumber,
} from "../adapters/tplink";
import {
  ALL_COLUMN_KEYS,
  getAllowedColumnsForDomain,
  isOmadaIntegrationDomain,
} from "../adapters/integration-profile";
import type { MappedTrackerRow } from "../adapters/tplink";
import {
  buildLinkedDeviceIndex,
  resolveDeviceIconTarget,
  routerHardwareDevices,
} from "../utils/linked-device";
import type { LinkedDevice } from "../utils/linked-device";
import { resolveAccessPointClients } from "../utils/access-point-clients";
import {
  collectUpnpStats,
  findUpnpDevice,
  isWanDown,
  mainRouterDevice,
  type UpnpStats,
} from "../utils/upnp-stats";
import type {
  ConfigEntry,
  DeviceRegistryEntry,
  EntityRegistryEntry,
  HassEntity,
  HomeAssistant,
  TplinkRouterCardConfig,
} from "../core/types";

const inferSpeedScaleMax = (values: number[]) => {
  const max = values.length > 0 ? Math.max(...values) : 0;
  if (max <= 120) return 100;
  if (max <= 600) return 300;
  if (max <= 1200) return 1000;
  if (max <= 2500) return 2000;
  if (max <= 5000) return 5000;
  return 10000;
};

const resolveSpeedScale = (values: number[], maxOverride?: number) => {
  const autoMax = inferSpeedScaleMax(values);
  const min = 0;
  const max = typeof maxOverride === "number" ? maxOverride : autoMax;
  if (max <= min) {
    return { min, max: Math.max(min + 1, autoMax) };
  }
  return { min, max };
};

const updownRateClass = (mbps: number | null, min: number, max: number) => {
  if (mbps === null || !Number.isFinite(mbps) || mbps <= 0) return "rate--na";
  const clamped = Math.min(Math.max(mbps, min), max);
  const span = Math.max(max - min, 1);
  const ratio = (clamped - min) / span;
  if (ratio < 0.1) return "ud-rate--bad";
  if (ratio < 0.22) return "ud-rate--poor";
  if (ratio < 0.38) return "ud-rate--fair";
  if (ratio < 0.54) return "ud-rate--good";
  if (ratio < 0.66) return "ud-rate--great";
  if (ratio < 0.75) return "ud-rate--excellent";
  return "ud-rate--ultra";
};

const formatTooltipMetric = (value: number) => {
  if (!Number.isFinite(value)) return "0";
  const abs = Math.abs(value);
  if (abs >= 100) return value.toFixed(0);
  if (abs >= 10) return value.toFixed(1);
  return value.toFixed(2);
};

const txrxRateClass = (mbps: number | null) => {
  if (mbps === null || !Number.isFinite(mbps) || mbps <= 0) return "rate--na";
  if (mbps < 10) return "rate--bad";
  if (mbps < 30) return "rate--poor";
  if (mbps < 100) return "rate--fair";
  if (mbps < 300) return "rate--good";
  if (mbps < 1000) return "rate--great";
  if (mbps < 2000) return "rate--excellent";
  return "rate--ultra";
};

type SortDirection = "asc" | "desc";
type SortState = { key: string; direction: SortDirection };
type FilterState = {
  band: "all" | "2g" | "5g" | "6g";
  connection: "all" | "wifi" | "wired" | "iot" | "guest";
  status: "all" | "online" | "offline";
};
type FilterBand = FilterState["band"];
type FilterConnection = FilterState["connection"];
type FilterStatus = FilterState["status"];
type ColumnFixed = "start" | "end";
type ActionRenderMode = "icon" | "name" | "icon_name";
type ActionOutcome = "button_press" | "switch_on" | "switch_off";

type ColumnLayoutItem = {
  key: string;
  fixed?: ColumnFixed;
  name?: string;
  max_width?: string;
};
const DEFAULT_FILTERS: FilterState = {
  band: "all",
  connection: "all",
  status: "all",
};
const FILTER_BAND_VALUES = new Set<FilterBand>(["all", "2g", "5g", "6g"]);
const FILTER_CONNECTION_VALUES = new Set<FilterConnection>([
  "all",
  "wifi",
  "wired",
  "iot",
  "guest",
]);
const FILTER_STATUS_VALUES = new Set<FilterStatus>(["all", "online", "offline"]);
const COLUMN_FIXED_NONE = "none";

type ActionServiceCall = {
  domain: string;
  service: string;
  data: Record<string, unknown>;
};

type ActionItem = {
  entity_id: string;
  domain: "switch" | "button" | "service";
  label: string;
  icon: string;
  isOn: boolean;
  available: boolean;
  requiresHold: boolean;
  band?: "2g" | "5g" | "6g";
  deviceId?: string;
  deviceName?: string;
  role?: "block" | "reconnect" | "wlanOptimization" | "reboot" | "toggle";
  // Block switches whose "on" state means "allowed" (omada_open_api); isOn is already flipped.
  inverted?: boolean;
  service?: ActionServiceCall;
};

type HeaderActionItem = ActionItem & {
  kind: "host" | "guest" | "iot" | "router";
  group: HeaderActionGroup;
  band?: "2g" | "5g" | "6g";
  isGlobalCommon: boolean;
};

const BAND_ORDER: Record<string, number> = { "2g": 1, "5g": 2, "6g": 3 };
const ROUTER_ACTION_PRIORITY = (item: ActionItem) => {
  const text = `${item.entity_id} ${item.label}`.toLowerCase();
  if (text.includes("reconnect")) return 0;
  if (text.includes("wlan optimization") || text.includes("rf planning")) return 1;
  if (text.includes("reboot") || text.includes("restart")) return 2;
  return 10;
};

type SpeedTooltipState = {
  visible: boolean;
  x: number;
  y: number;
  percent: string;
  transfer: string;
  mbps: string;
  max: string;
};

const HOLD_DURATION_MS = 1000;
const CARD_VERSION = import.meta.env.VITE_CARD_VERSION ?? "dev";
type RowData = MappedTrackerRow;
const ROWS_CACHE_BY_ENTRY = new Map<string, RowData[]>();
const ENTRY_TITLE_CACHE = new Map<string, string>();
const DEFAULT_FILTER_UNSET = "__saved__";
type EntityRegistryEntriesResponse = Record<string, Record<string, unknown> | null>;
const SUPPORTED_ENTRY_DOMAINS = new Set([
  "tplink_router",
  "tplink_deco",
  "omada",
  "tplink_omada",
  "omada_open_api",
]);
const SHIFT_ENTITY_CLICKABLE_COLUMNS = new Set([
  "down",
  "up",
  "tx",
  "rx",
  "downloaded",
  "uploaded",
  "online",
  "traffic",
  "signal",
  "signalStrength",
  "snr",
  "powerSave",
  "ssid",
  "connectedTo",
  "clients",
  "cpu",
  "memory",
  "uplink",
]);
const AUTO_REFRESH_INTERVAL_MS = 5 * 60 * 1000;// minutes
const HIDDEN_ENTITY_POLL_INTERVAL_MS = 20 * 1000;
const HAPTIC_PATTERNS = {
  tap: 8,
  holdStart: 12,
  holdCommit: [16, 22, 16],
  actionPress: [12, 24, 10],
  actionOn: [16, 20, 16],
  actionOff: 46,
  error: [26, 40, 26],
};

const looksLikeMac = (value: string) => /^[0-9a-f:-]+$/i.test(value);

const looksLikeIp = (value: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(value);

const extractIp = (value?: string) => {
  if (!value) return undefined;
  const raw = value.trim();
  if (!raw) return undefined;
  if (looksLikeIp(raw)) return raw;
  try {
    const url = new URL(raw);
    if (looksLikeIp(url.hostname)) return url.hostname;
  } catch {
    // ignore
  }
  const match = raw.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
  return match ? match[1] : undefined;
};

const compareValues = (a: unknown, b: unknown) => {
  if (a === null || a === undefined) return b === null || b === undefined ? 0 : 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  return collator.compare(String(a), String(b));
};

const parseActionBand = (text: string): "2g" | "5g" | "6g" | undefined => {
  if (/(2\.4|2_4|2g|2ghz|24g)/i.test(text)) return "2g";
  if (/(5g|5ghz)/i.test(text)) return "5g";
  if (/(6g|6ghz)/i.test(text)) return "6g";
  return undefined;
};

// Cells hidden for offline or wired rows must sort as empty too, or a stale RSSI wins the sort.
const showsRadioMetrics = (row: RowData) => row.isOnline && row.connectionType !== "wired";

const isEmptySortValue = (value: unknown) => {
  if (value === null || value === undefined) return true;
  if (typeof value === "number") return !Number.isFinite(value);
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length === 0 || trimmed === "—";
  }
  return false;
};

/** Seconds per unit of a duration sensor, for the UPnP/IGD uptime chip. */
const DURATION_SECONDS: Record<string, number> = { s: 1, min: 60, h: 3600, d: 86400 };

export class TplinkRouterCard extends LitElement {
  static properties = {
    hass: { attribute: false },
    _config: { state: true },
    _entries: { state: true },
    _entityRegistry: { state: true },
    _error: { state: true },
    _filter: { state: true },
    _sorts: { state: true },
    _filters: { state: true },
    _showExportButton: { state: true },
    _speedTooltip: { state: true },
    _selectedActionDeviceId: { state: true },
    _isShiftPressed: { state: true },
    _tableScrolledLeft: { state: true },
    _tableScrolledRight: { state: true },
  } as const;

  static styles = cardStyles;

  hass?: HomeAssistant;
  private _config?: TplinkRouterCardConfig;
  private _entries: ConfigEntry[] = [];
  private _entityRegistry: EntityRegistryEntry[] = [];
  private _error: string | null = null;
  private _filter = "";
  private _sorts: SortState[] = [];
  private _filters: FilterState = { ...DEFAULT_FILTERS };
  private _holdStates: Record<string, { progress: number; completed: boolean }> = {};
  private _holdTimers: Record<string, number> = {};
  private _holdAnimationIds: Record<string, number> = {};
  private _loading = false;
  private _loaded = false;
  private _registryFailed = false;
  private _deviceRegistry: DeviceRegistryEntry[] = [];
  // Every config entry, not only the supported ones: names the integration of a linked device.
  private _entryDomainById = new Map<string, string>();
  private _linkedDeviceCache?: {
    devices: DeviceRegistryEntry[];
    entities: EntityRegistryEntry[];
    domains: Map<string, string>;
    entryId: string;
    index: Map<string, LinkedDevice>;
  };
  private _filtersLoaded = false;
  private _showExportButton = false;
  private _speedTooltip: SpeedTooltipState | null = null;
  private _selectedActionDeviceId: string | null = null;
  private _isShiftPressed = false;
  private _tableScrolledLeft = false;
  private _tableScrolledRight = false;
  private _speedTooltipOpenTimer?: number;
  private _speedTooltipHideTimer?: number;
  private _refreshTimer?: number;
  private _lastRegistryRefreshAt = 0;
  private _pendingVisibilityRefresh = false;
  private _isPageVisible = true;
  private _isCardVisible = true;
  private _visibilityObserver?: IntersectionObserver;
  private _tableResizeObserver?: ResizeObserver;
  private _stickyStartColumnKeys: string[] = [];
  private _stickyEndColumnKeys: string[] = [];

  setConfig(config: TplinkRouterCardConfig): void {
    const previousEntryId = this._config?.entry_id;
    const previousConfig = this._config ?? {};
    const normalizedInput = {
      ...previousConfig,
      ...(config ?? {}),
      type: "custom:tplink-router-card",
    };
    const allColumnKeys = new Set<string>(["name", ...ALL_COLUMN_KEYS]);
    const previousDefaultSort = this._config?.default_sort;
    const sortKey = config?.default_sort?.key;
    const sortDirection = config?.default_sort?.direction ?? "asc";
    const defaultSort: SortState | undefined =
      typeof sortKey === "string" && allColumnKeys.has(sortKey) &&
        (sortDirection === "asc" || sortDirection === "desc")
        ? { key: sortKey, direction: sortDirection }
        : undefined;
    // Backward compatibility:
    // - Prefer the new object-based `column_layout` as the primary source.
    // - If missing, transparently map legacy string-array `columns` into `column_layout`.
    const normalizedColumnLayout =
      this._resolveConfiguredColumnLayoutFromInput(normalizedInput.column_layout, allColumnKeys) ??
      this._normalizeLegacyColumnsToLayout(normalizedInput.columns, allColumnKeys);
    const normalized = normalizedInput;
    const normalizedDefaultFilters = this._resolveConfiguredDefaultFilters(normalizedInput);
    const uploadSpeedColorMax =
      typeof normalized.upload_speed_color_max === "number"
        ? normalized.upload_speed_color_max
        : 1000;
    const downloadSpeedColorMax =
      typeof normalized.download_speed_color_max === "number"
        ? normalized.download_speed_color_max
        : 100;
    this._config = {
      speed_unit: "MBps",
      txrx_color: true,
      updown_color: true,
      shift_click_underline: true,
      show_hidden_entities: false,
      header_action_render: "icon",
      row_action_render: "icon",
      ...normalized,
      linked_client_icons_only: config?.linked_client_icons_only === true,
      resolve_access_point_clients: config?.resolve_access_point_clients === true,
      show_upnp_stats: config?.show_upnp_stats === true,
      columns: undefined,
      column_layout: normalizedColumnLayout.length > 0 ? normalizedColumnLayout : undefined,
      default_filters: normalizedDefaultFilters ?? undefined,
      default_sort: defaultSort,
      upload_speed_color_max: uploadSpeedColorMax,
      download_speed_color_max: downloadSpeedColorMax,
    };
    if (
      previousDefaultSort?.key !== defaultSort?.key ||
      previousDefaultSort?.direction !== defaultSort?.direction
    ) {
      this._sorts = defaultSort ? [defaultSort] : [];
    }
    this._initializeFilters(previousEntryId);
    this._loadRegistries();
    if (this._loaded && previousEntryId !== this._config.entry_id) {
      if (this._isVisibleForRefresh()) {
        void this._refreshRegistriesIncremental();
      } else {
        this._pendingVisibilityRefresh = true;
      }
    }
    this._updateRefreshScheduling();
  }

  updated(changed: Map<string, unknown>): void {
    if (changed.has("hass")) {
      this._loadRegistries();
    }
    this._ensureStickyResizeObserver();
    this._applyStickyColumnOffsets();
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (typeof document !== "undefined") {
      this._isPageVisible = !document.hidden;
      document.addEventListener("visibilitychange", this._handleVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this._handleWindowKeyDown);
      window.addEventListener("keyup", this._handleWindowKeyUp);
      window.addEventListener("blur", this._handleWindowBlur);
    }
    this._attachVisibilityObserver();
    this._updateRefreshScheduling();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this._speedTooltipOpenTimer !== undefined) {
      window.clearTimeout(this._speedTooltipOpenTimer);
      this._speedTooltipOpenTimer = undefined;
    }
    if (this._speedTooltipHideTimer !== undefined) {
      window.clearTimeout(this._speedTooltipHideTimer);
      this._speedTooltipHideTimer = undefined;
    }
    this._clearRefreshTimer();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this._handleVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", this._handleWindowKeyDown);
      window.removeEventListener("keyup", this._handleWindowKeyUp);
      window.removeEventListener("blur", this._handleWindowBlur);
    }
    if (this._visibilityObserver) {
      this._visibilityObserver.disconnect();
      this._visibilityObserver = undefined;
    }
    if (this._tableResizeObserver) {
      this._tableResizeObserver.disconnect();
      this._tableResizeObserver = undefined;
    }
  }

  private _handleVisibilityChange = () => {
    this._isPageVisible = typeof document === "undefined" ? true : !document.hidden;
    if (this._isPageVisible) {
      this._maybeRefreshOnVisible();
    }
    this._updateRefreshScheduling();
  };

  private _handleWindowKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === "Shift" && !this._isShiftPressed) {
      this._isShiftPressed = true;
    }
  };

  private _handleWindowKeyUp = (ev: KeyboardEvent) => {
    if (ev.key === "Shift" && this._isShiftPressed) {
      this._isShiftPressed = false;
    }
  };

  private _handleWindowBlur = () => {
    if (this._isShiftPressed) {
      this._isShiftPressed = false;
    }
  };

  private _attachVisibilityObserver() {
    if (typeof IntersectionObserver === "undefined") {
      this._isCardVisible = true;
      return;
    }
    if (this._visibilityObserver) return;
    this._visibilityObserver = new IntersectionObserver((entries) => {
      const entry = entries.find((item) => item.target === this);
      if (!entry) return;
      const visible = entry.isIntersecting && entry.intersectionRatio > 0;
      if (visible === this._isCardVisible) return;
      this._isCardVisible = visible;
      if (visible) {
        this._maybeRefreshOnVisible();
      }
      this._updateRefreshScheduling();
    });
    this._visibilityObserver.observe(this);
  }

  private _isVisibleForRefresh() {
    return this._isPageVisible && this._isCardVisible;
  }

  private _clearRefreshTimer() {
    if (this._refreshTimer !== undefined) {
      window.clearTimeout(this._refreshTimer);
      this._refreshTimer = undefined;
    }
  }

  private _getRegistryRefreshIntervalMs() {
    if (this._config?.show_hidden_entities) return AUTO_REFRESH_INTERVAL_MS;
    return HIDDEN_ENTITY_POLL_INTERVAL_MS;
  }

  private _updateRefreshScheduling() {
    this._clearRefreshTimer();
    if (!this._loaded || !this._isVisibleForRefresh()) return;
    const elapsed = Date.now() - this._lastRegistryRefreshAt;
    const interval = this._getRegistryRefreshIntervalMs();
    const delay = Math.max(interval - elapsed, 0);
    this._refreshTimer = window.setTimeout(() => {
      void this._runScheduledRefresh();
    }, delay);
  }

  private _vibrate(pattern: number | number[]) {
    try {
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        if (Array.isArray(pattern)) {
          navigator.vibrate([...pattern]);
        } else {
          navigator.vibrate(pattern);
        }
      }
    } catch {
      // Ignore vibration errors across browsers/webviews.
    }
  }

  private _hapticTap() {
    this._vibrate(HAPTIC_PATTERNS.tap);
  }

  private _hapticHoldStart() {
    this._vibrate(HAPTIC_PATTERNS.holdStart);
  }

  private _hapticHoldCommit() {
    this._vibrate(HAPTIC_PATTERNS.holdCommit);
  }

  private _hapticActionOutcome(outcome: ActionOutcome) {
    if (outcome === "switch_on") {
      this._vibrate(HAPTIC_PATTERNS.actionOn);
      return;
    }
    if (outcome === "switch_off") {
      this._vibrate(HAPTIC_PATTERNS.actionOff);
      return;
    }
    this._vibrate(HAPTIC_PATTERNS.actionPress);
  }

  private _hapticError() {
    this._vibrate(HAPTIC_PATTERNS.error);
  }

  private _ensureStickyResizeObserver() {
    if (typeof ResizeObserver === "undefined") return;
    if (!this.renderRoot) return;
    const wrapper = this.renderRoot.querySelector(".table-wrapper");
    if (!wrapper) return;
    if (this._tableResizeObserver) return;
    this._tableResizeObserver = new ResizeObserver(() => {
      this._applyStickyColumnOffsets();
    });
    this._tableResizeObserver.observe(wrapper);
  }

  private _applyStickyColumnOffsets() {
    if (!this.renderRoot) return;
    const wrapper = this.renderRoot.querySelector(".table-wrapper");
    this._updateTableScrollState(wrapper instanceof HTMLElement ? wrapper : null);
    const table = this.renderRoot.querySelector("table");
    if (!table) return;
    const allCells = Array.from(table.querySelectorAll<HTMLElement>("[data-col-key]"));
    for (const cell of allCells) {
      if (!cell.classList.contains("sticky-start")) {
        cell.style.left = "";
      }
      if (!cell.classList.contains("sticky-end")) {
        cell.style.right = "";
      }
    }
    const headerCells = Array.from(
      table.querySelectorAll<HTMLElement>("thead th[data-col-key]"),
    );
    if (headerCells.length === 0) return;

    const widthByKey = new Map<string, number>();
    for (const cell of headerCells) {
      const key = cell.dataset.colKey;
      if (!key) continue;
      widthByKey.set(key, cell.getBoundingClientRect().width);
    }

    let leftOffset = 0;
    for (const key of this._stickyStartColumnKeys) {
      const width = widthByKey.get(key) ?? 0;
      this._setStickyOffset(table, key, "start", leftOffset);
      leftOffset += width;
    }

    let rightOffset = 0;
    for (const key of [...this._stickyEndColumnKeys].reverse()) {
      const width = widthByKey.get(key) ?? 0;
      this._setStickyOffset(table, key, "end", rightOffset);
      rightOffset += width;
    }
  }

  private _setStickyOffset(
    table: Element,
    key: string,
    side: ColumnFixed,
    offset: number,
  ) {
    const selector = `[data-col-key="${key}"]`;
    const cells = Array.from(table.querySelectorAll<HTMLElement>(selector));
    for (const cell of cells) {
      if (side === "start" && cell.classList.contains("sticky-start")) {
        cell.style.left = `${offset}px`;
      }
      if (side === "end" && cell.classList.contains("sticky-end")) {
        cell.style.right = `${offset}px`;
      }
    }
  }

  private _maybeRefreshOnVisible() {
    if (!this._loaded || !this._isVisibleForRefresh()) return;
    const due = Date.now() - this._lastRegistryRefreshAt >= this._getRegistryRefreshIntervalMs();
    if (!due && !this._pendingVisibilityRefresh) return;
    if (this._loading) {
      this._pendingVisibilityRefresh = true;
      return;
    }
    this._pendingVisibilityRefresh = false;
    void this._refreshRegistriesIncremental();
  }

  private async _runScheduledRefresh() {
    this._refreshTimer = undefined;
    try {
      if (!this._loaded || !this._isVisibleForRefresh()) return;
      const due = Date.now() - this._lastRegistryRefreshAt >= this._getRegistryRefreshIntervalMs();
      if (!due) return;
      if (this._loading) {
        this._pendingVisibilityRefresh = true;
        return;
      }
      await this._refreshRegistriesIncremental();
    } finally {
      this._updateRefreshScheduling();
    }
  }

  private _looksLikeOmadaTracker(state: HassEntity) {
    return isLikelyOmadaTrackerByAttrs(state);
  }

  private _buildIncrementalEntityCandidates(entryId: string, entryDomain?: string) {
    const knownEntryEntityIds = this._entityRegistry
      .filter((entry) => entry.config_entry_id === entryId)
      .map((entry) => entry.entity_id);
    const trackerCandidateIds = Object.values(this.hass?.states ?? {})
      .filter((state) => state.entity_id.startsWith("device_tracker."))
      .filter((state) => {
        if (this._isOmadaDomain(entryDomain)) {
          return this._looksLikeOmadaTracker(state);
        }
        const attrs = state.attributes as Record<string, unknown>;
        return attrs.source_type === "router";
      })
      .map((state) => state.entity_id);

    return Array.from(new Set([...knownEntryEntityIds, ...trackerCandidateIds]));
  }

  private _mergeEntityRegistryFromResponse(
    requestedEntityIds: string[],
    response: EntityRegistryEntriesResponse,
  ) {
    const byId = new Map(this._entityRegistry.map((entry) => [entry.entity_id, entry] as const));
    for (const entityId of requestedEntityIds) {
      const raw = response[entityId];
      if (!raw || typeof raw !== "object") {
        byId.delete(entityId);
        continue;
      }
      const mapped: EntityRegistryEntry = {
        entity_id:
          typeof raw.entity_id === "string" && raw.entity_id.trim()
            ? raw.entity_id
            : entityId,
        platform:
          typeof raw.platform === "string" && raw.platform.trim()
            ? raw.platform
            : byId.get(entityId)?.platform ?? "",
        config_entry_id:
          typeof raw.config_entry_id === "string" ? raw.config_entry_id : undefined,
        device_id: typeof raw.device_id === "string" ? raw.device_id : undefined,
        hidden_by:
          typeof raw.hidden_by === "string"
            ? raw.hidden_by
            : raw.hidden_by === null
              ? null
              : undefined,
        disabled_by:
          typeof raw.disabled_by === "string"
            ? raw.disabled_by
            : raw.disabled_by === null
              ? null
              : undefined,
        options:
          raw.options && typeof raw.options === "object"
            ? (raw.options as Record<string, unknown>)
            : undefined,
      };
      if (!mapped.platform) continue;
      byId.set(entityId, mapped);
    }
    this._entityRegistry = [...byId.values()];
  }

  private async _refreshRegistriesIncremental() {
    if (!this.hass || this._loading) return;
    const entryId = this._selectedEntryId;
    if (!entryId) return;
    this._loading = true;
    try {
      const entryDomain = this._resolveEntryDomain(entryId);
      try {
        if (entryDomain) {
          const refreshedEntries = await this.hass.callWS<ConfigEntry[]>({
            type: "config_entries/get",
            domain: entryDomain,
          });
          const nextEntries = refreshedEntries.filter((entry) =>
            SUPPORTED_ENTRY_DOMAINS.has(entry.domain),
          );
          if (nextEntries.length > 0) {
            const mergedEntries = new Map(
              this._entries.map((entry) => [entry.entry_id, entry] as const),
            );
            nextEntries.forEach((entry) => mergedEntries.set(entry.entry_id, entry));
            this._entries = [...mergedEntries.values()];
            this._entries.forEach((entry) => ENTRY_TITLE_CACHE.set(entry.entry_id, entry.title));
          }
        }
      } catch {
        // Best-effort incremental refresh
      }

      const requestedEntityIds = this._buildIncrementalEntityCandidates(entryId, entryDomain);
      if (requestedEntityIds.length > 0) {
        try {
          const response = await this.hass.callWS<EntityRegistryEntriesResponse>({
            type: "config/entity_registry/get_entries",
            entity_ids: requestedEntityIds,
          });
          this._mergeEntityRegistryFromResponse(requestedEntityIds, response);
        } catch {
          // Best-effort incremental refresh
        }
      }
      const knownDeviceIds = new Set(this._deviceRegistry.map((device) => device.id));
      const hasUnknownDevice = this._entityRegistry.some(
        (entry) =>
          entry.config_entry_id === entryId &&
          typeof entry.device_id === "string" &&
          !knownDeviceIds.has(entry.device_id),
      );
      if (hasUnknownDevice) {
        try {
          this._deviceRegistry = await this.hass.callWS<DeviceRegistryEntry[]>({
            type: "config/device_registry/list",
          });
        } catch {
          // Best-effort incremental refresh
        }
      }
      this._lastRegistryRefreshAt = Date.now();
    } finally {
      this._loading = false;
      if (this._pendingVisibilityRefresh) {
        this._maybeRefreshOnVisible();
      }
      this._updateRefreshScheduling();
    }
  }

  private async _loadRegistries() {
    if (!this.hass || this._loading || this._loaded) return;
    this._loading = true;
    this._error = null;
    try {
      let entries: ConfigEntry[] | null = null;
      let entities: EntityRegistryEntry[] | null = null;
      let devices: DeviceRegistryEntry[] | null = null;

      try {
        entries = await this.hass.callWS<ConfigEntry[]>({ type: "config_entries/get" });
      } catch {
        if (this.hass.callApi) {
          try {
            entries = await this.hass.callApi<ConfigEntry[]>(
              "GET",
              "config/config_entries/entry",
            );
          } catch {
            entries = null;
          }
        }
      }

      try {
        entities = await this.hass.callWS<EntityRegistryEntry[]>({
          type: "config/entity_registry/list",
        });
      } catch {
        entities = null;
      }

      try {
        devices = await this.hass.callWS<DeviceRegistryEntry[]>({
          type: "config/device_registry/list",
        });
      } catch {
        devices = null;
      }

      if (entries) {
        this._entryDomainById = new Map(
          entries.map((entry) => [entry.entry_id, entry.domain] as const),
        );
        this._entries = entries.filter((entry) => SUPPORTED_ENTRY_DOMAINS.has(entry.domain));
        this._entries.forEach((entry) => ENTRY_TITLE_CACHE.set(entry.entry_id, entry.title));
      }

      if (entities) {
        this._entityRegistry = entities;
        this._registryFailed = false;
      } else {
        this._registryFailed = true;
      }

      if (devices) {
        this._deviceRegistry = devices;
      }

      if (!this._filtersLoaded) {
        this._restoreFilters(this._selectedEntryId);
      }

      if (!entries && !entities) {
        this._error = localize(this.hass, "errors.lists");
      }
      this._loaded = true;
      this._lastRegistryRefreshAt = Date.now();
    } catch {
      this._error = localize(this.hass, "errors.lists");
    } finally {
      this._loading = false;
      this._updateRefreshScheduling();
    }
  }

  private get _selectedEntryId(): string | undefined {
    if (this._config?.entry_id) return this._config.entry_id;
    const entityId = this._config?.entity_id;
    if (entityId && this._entityRegistry.length > 0) {
      const entry = this._entityRegistry.find((item) => item.entity_id === entityId);
      return entry?.config_entry_id;
    }
    return undefined;
  }

  private _resolveEntryDomain(entryId: string | undefined) {
    if (!entryId) return undefined;
    const fromEntries = this._entries.find((entry) => entry.entry_id === entryId)?.domain;
    if (fromEntries) return fromEntries;

    const registryRows = this._entityRegistry.filter((entry) => entry.config_entry_id === entryId);
    if (registryRows.length === 0) return undefined;
    const platforms = new Set(
      registryRows
        .map((entry) => (entry.platform ? String(entry.platform).toLowerCase() : ""))
        .filter((value) => value.length > 0),
    );

    for (const domain of ["omada", "tplink_omada", "omada_open_api", "tplink_router", "tplink_deco"]) {
      if (platforms.has(domain)) return domain;
    }
    return undefined;
  }

  private _normalizeBandFilter(value: unknown): FilterBand | null {
    if (typeof value !== "string") return null;
    const normalized = value.trim().toLowerCase();
    return FILTER_BAND_VALUES.has(normalized as FilterBand) ? (normalized as FilterBand) : null;
  }

  private _normalizeConnectionFilter(value: unknown): FilterConnection | null {
    if (typeof value !== "string") return null;
    const normalized = value.trim().toLowerCase();
    if (normalized === "lan") return "wired";
    return FILTER_CONNECTION_VALUES.has(normalized as FilterConnection)
      ? (normalized as FilterConnection)
      : null;
  }

  private _normalizeStatusFilter(value: unknown): FilterStatus | null {
    if (typeof value !== "string") return null;
    const normalized = value.trim().toLowerCase();
    return FILTER_STATUS_VALUES.has(normalized as FilterStatus)
      ? (normalized as FilterStatus)
      : null;
  }

  private _normalizeColumnFixed(value: unknown): ColumnFixed | undefined {
    if (typeof value === "number") {
      if (value === 1) return "start";
      if (value === 2) return "end";
      return undefined;
    }
    if (typeof value !== "string") return undefined;
    const normalized = value.trim().toLowerCase();
    if (!normalized || normalized === COLUMN_FIXED_NONE) return undefined;
    if (normalized === "start" || normalized === "end") return normalized;
    return undefined;
  }

  private _normalizeColumnName(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const normalized = value.trim();
    return normalized.length > 0 ? normalized : undefined;
  }

  private _normalizeColumnMaxWidth(value: unknown): string | undefined {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      return `${value}px`;
    }
    if (typeof value !== "string") return undefined;
    const normalized = value.trim();
    if (!normalized) return undefined;
    if (/^\d+(\.\d+)?$/.test(normalized)) {
      return `${normalized}px`;
    }
    if (/[;{}]/.test(normalized)) return undefined;
    if (!/^[0-9a-zA-Z%._\-+/*(),\s]+$/.test(normalized)) return undefined;
    return normalized;
  }

  private _resolveConfiguredColumnLayoutFromInput(
    input: unknown,
    allowedColumns: Set<string>,
  ): ColumnLayoutItem[] | null {
    if (!Array.isArray(input) || input.length === 0) return null;
    const deduped = new Set<string>();
    const parsed: ColumnLayoutItem[] = [];

    for (const item of input) {
      let keyRaw: unknown;
      let fixedRaw: unknown;
      let nameRaw: unknown;
      let maxWidthRaw: unknown;
      if (typeof item === "string") {
        keyRaw = item;
      } else if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        keyRaw = obj.key;
        fixedRaw = obj.fixed;
        nameRaw = obj.name;
        maxWidthRaw = obj.max_width ?? obj.maxWidth;
        // Backward compatibility for malformed object-array rows produced by older editor states:
        // { "0": "<key>", "1": "<fixed>", "2": "<name>", "3": "<max_width>" }
        if (keyRaw === undefined && obj["0"] !== undefined) {
          keyRaw = obj["0"];
          fixedRaw = obj["1"];
          nameRaw = obj["2"];
          maxWidthRaw = obj["3"];
        }
      } else {
        continue;
      }
      if (typeof keyRaw !== "string") continue;
      const key = keyRaw.trim();
      if (!key || deduped.has(key) || !allowedColumns.has(key)) continue;
      const fixed = this._normalizeColumnFixed(fixedRaw);
      const name = this._normalizeColumnName(nameRaw);
      const maxWidth = this._normalizeColumnMaxWidth(maxWidthRaw);
      const layoutItem: ColumnLayoutItem = { key };
      if (fixed !== undefined) {
        layoutItem.fixed = fixed;
      }
      if (name !== undefined) {
        layoutItem.name = name;
      }
      if (maxWidth !== undefined) {
        layoutItem.max_width = maxWidth;
      }
      parsed.push(layoutItem);
      deduped.add(key);
    }

    return parsed.length > 0 ? parsed : null;
  }

  private _normalizeLegacyColumnsToLayout(
    input: unknown,
    allowedColumns: Set<string>,
  ): ColumnLayoutItem[] {
    // Legacy migration path:
    // Accept old `columns: string[]` and convert to the modern `column_layout` structure.
    if (!Array.isArray(input) || input.length === 0) return [];
    const deduped = new Set<string>();
    const parsed: ColumnLayoutItem[] = [];
    for (const item of input) {
      if (typeof item !== "string") continue;
      const key = item.trim();
      if (!key || deduped.has(key) || !allowedColumns.has(key)) continue;
      parsed.push({ key });
      deduped.add(key);
    }
    return parsed;
  }

  private _resolveConfiguredColumnLayout(
    allowedColumns: Set<string>,
  ): ColumnLayoutItem[] | null {
    return this._resolveConfiguredColumnLayoutFromInput(this._config?.column_layout, allowedColumns);
  }

  private _resolveConfiguredDefaultFilters(
    config?: TplinkRouterCardConfig,
  ): FilterState | null {
    if (!config) return null;
    const nested = (config.default_filters ?? {}) as Record<string, unknown>;
    const sanitize = (value: unknown) =>
      typeof value === "string" &&
      (value.trim().length === 0 || value.trim() === DEFAULT_FILTER_UNSET)
        ? undefined
        : value;
    const rawBand =
      config.default_filter_band !== undefined ? config.default_filter_band : nested.band;
    const rawConnection =
      config.default_filter_connection !== undefined
        ? config.default_filter_connection
        : nested.connection;
    const rawStatus =
      config.default_filter_status !== undefined ? config.default_filter_status : nested.status;
    const bandValue = sanitize(rawBand);
    const connectionValue = sanitize(rawConnection);
    const statusValue = sanitize(rawStatus);

    const hasAny =
      bandValue !== undefined || connectionValue !== undefined || statusValue !== undefined;
    if (!hasAny) return null;

    return {
      band: this._normalizeBandFilter(bandValue) ?? DEFAULT_FILTERS.band,
      connection: this._normalizeConnectionFilter(connectionValue) ?? DEFAULT_FILTERS.connection,
      status: this._normalizeStatusFilter(statusValue) ?? DEFAULT_FILTERS.status,
    };
  }

  private _hasConfiguredDefaultFilters(config?: TplinkRouterCardConfig) {
    return this._resolveConfiguredDefaultFilters(config ?? this._config) !== null;
  }

  private _initializeFilters(previousEntryId?: string) {
    const defaults = this._resolveConfiguredDefaultFilters(this._config);
    if (defaults) {
      this._filters = { ...defaults };
      this._filtersLoaded = true;
      return;
    }

    this._filtersLoaded = false;
    if (previousEntryId !== this._config?.entry_id) {
      this._filters = { ...DEFAULT_FILTERS };
    }

    this._restoreFilters(this._config?.entry_id);
  }

  private _filterChanged(ev: Event) {
    const target = ev.target as HTMLInputElement;
    this._filter = target.value ?? "";
  }

  private _parseRegexSearch(rawFilter: string): RegExp | null {
    if (rawFilter.length < 2) return null;
    if (!rawFilter.startsWith("/") || !rawFilter.endsWith("/")) return null;
    const pattern = rawFilter.slice(1, -1);
    if (!pattern) return null;
    try {
      return new RegExp(pattern, "i");
    } catch {
      return null;
    }
  }

  private _searchValueToText(value: unknown): string {
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    if (Array.isArray(value)) {
      return value.map((item) => this._searchValueToText(item)).join(" ");
    }
    if (typeof value === "object") {
      try {
        return JSON.stringify(value);
      } catch {
        return "";
      }
    }
    return String(value);
  }

  private _buildRowSearchValues(row: RowData): string[] {
    return Object.values(row)
      .map((value) => this._searchValueToText(value))
      .filter((value) => value.length > 0);
  }

  private _buildRowSearchText(row: RowData): string {
    return this._buildRowSearchValues(row).join(" ");
  }

  private _setFilter(group: keyof FilterState, value: FilterState[keyof FilterState]) {
    this._filters = { ...this._filters, [group]: value } as FilterState;
    this._saveFilters();
  }

  private _filterButtonClick(ev: Event) {
    const target = ev.currentTarget as HTMLElement;
    const group = target.dataset.group as keyof FilterState | undefined;
    const value = target.dataset.value as FilterState[keyof FilterState] | undefined;
    if (!group || value === undefined) return;
    this._hapticTap();
    this._setFilter(group, value);
  }

  private _filtersStorageKey(entryId?: string) {
    const key = entryId ?? this._selectedEntryId ?? "global";
    return `tplink-router-card:filters:${key}`;
  }

  private _restoreFilters(entryId?: string) {
    if (this._filtersLoaded) return;
    if (this._hasConfiguredDefaultFilters()) {
      this._filtersLoaded = true;
      return;
    }
    try {
      const raw = localStorage.getItem(this._filtersStorageKey(entryId));
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<FilterState>;
      if (!parsed || typeof parsed !== "object") return;
      const band = this._normalizeBandFilter(parsed.band) ?? DEFAULT_FILTERS.band;
      const connection =
        this._normalizeConnectionFilter(parsed.connection) ?? DEFAULT_FILTERS.connection;
      const status = this._normalizeStatusFilter(parsed.status) ?? DEFAULT_FILTERS.status;
      this._filters = { band, connection, status };
      this._filtersLoaded = true;
    } catch {
      // ignore storage errors
    }
  }

  private _saveFilters() {
    if (this._hasConfiguredDefaultFilters()) return;
    try {
      localStorage.setItem(this._filtersStorageKey(), JSON.stringify(this._filters));
      this._filtersLoaded = true;
    } catch {
      // ignore storage errors
    }
  }

  private _toggleExportButton(ev: MouseEvent) {
    ev.preventDefault();
    this._hapticTap();
    this._showExportButton = !this._showExportButton;
  }

  private _toggleSort(ev: MouseEvent, key: string) {
    this._hapticTap();
    const shift = ev.shiftKey;
    const existingIndex = this._sorts.findIndex((sort) => sort.key === key);
    const existing = existingIndex >= 0 ? this._sorts[existingIndex] : null;
    let nextDirection: SortDirection | null = "asc";
    if (existing) {
      nextDirection = existing.direction === "asc" ? "desc" : null;
    }

    if (!shift) {
      this._sorts = nextDirection ? [{ key, direction: nextDirection }] : [];
      return;
    }

    const nextSorts = [...this._sorts];
    if (!nextDirection) {
      if (existingIndex >= 0) nextSorts.splice(existingIndex, 1);
    } else if (existingIndex >= 0) {
      nextSorts[existingIndex] = { key, direction: nextDirection };
    } else {
      nextSorts.push({ key, direction: nextDirection });
    }
    this._sorts = nextSorts;
  }

  private _openSpeedTooltip(
    event: MouseEvent,
    details: Omit<SpeedTooltipState, "visible" | "x" | "y">,
  ) {
    const target = event.currentTarget as HTMLElement | null;
    if (!target) return;
    if (this._speedTooltipHideTimer !== undefined) {
      window.clearTimeout(this._speedTooltipHideTimer);
      this._speedTooltipHideTimer = undefined;
    }
    if (this._speedTooltipOpenTimer !== undefined) {
      window.clearTimeout(this._speedTooltipOpenTimer);
      this._speedTooltipOpenTimer = undefined;
    }
    const rect = target.getBoundingClientRect();
    const tooltipWidth = 180;
    const viewportPadding = 10;
    const centerX = rect.left + rect.width / 2;
    const minX = tooltipWidth / 2 + viewportPadding;
    const maxX = window.innerWidth - tooltipWidth / 2 - viewportPadding;
    const clampedX = Math.max(minX, Math.min(maxX, centerX));
    const nextTooltip: SpeedTooltipState = {
      visible: false,
      x: clampedX,
      y: rect.top - 8,
      ...details,
    };
    this._speedTooltip = nextTooltip;
    this._speedTooltipOpenTimer = window.setTimeout(() => {
      this._speedTooltip = { ...nextTooltip, visible: true };
      this._speedTooltipOpenTimer = undefined;
    }, 160);
  }

  private _closeSpeedTooltip() {
    if (this._speedTooltipOpenTimer !== undefined) {
      window.clearTimeout(this._speedTooltipOpenTimer);
      this._speedTooltipOpenTimer = undefined;
    }
    if (!this._speedTooltip) return;
    this._speedTooltip = { ...this._speedTooltip, visible: false };
    if (this._speedTooltipHideTimer !== undefined) {
      window.clearTimeout(this._speedTooltipHideTimer);
    }
    this._speedTooltipHideTimer = window.setTimeout(() => {
      this._speedTooltip = null;
      this._speedTooltipHideTimer = undefined;
    }, 200);
  }

  private _showMoreInfo(entityId: string) {
    this._hapticTap();
    this.dispatchEvent(
      new CustomEvent("hass-action", {
        detail: {
          config: {
            entity: entityId,
            tap_action: { action: "more-info" },
          },
          action: "tap",
        },
        bubbles: true,
        composed: true,
      }),
    );
  }

  /** The UPnP/IGD figures of the selected router, when `show_upnp_stats` is on (not for Omada). */
  private _getUpnpStats(
    entryDomain: string | undefined,
    routerDevice: DeviceRegistryEntry | undefined,
    entryId?: string,
  ): UpnpStats {
    if (this._config?.show_upnp_stats !== true || this._isOmadaDomain(entryDomain)) return {};
    // On a Deco mesh the selected device can be a satellite; the IGD device has the main Deco's MAC.
    const matchDevice = mainRouterDevice(this._deviceRegistry, routerDevice, entryId);
    const device = findUpnpDevice(this._deviceRegistry, matchDevice);
    return collectUpnpStats(this._entityRegistry, this.hass?.states ?? {}, device?.id);
  }

  /** WAN chips from the UPnP/IGD integration (`show_upnp_stats`); each opens its entity. */
  private _renderUpnpChips(stats: UpnpStats) {
    const t = (key: string, vars?: Record<string, string | number>) => localize(this.hass, key, vars);
    const format = (state: HassEntity | undefined) => {
      if (!state) return "";
      // The uptime sensor reports seconds; a duration reads better than "864,000 s".
      const seconds = DURATION_SECONDS[String(state.attributes.unit_of_measurement ?? "")];
      if (seconds && Number.isFinite(Number(state.state)) && state.state !== "") {
        return formatDuration(Number(state.state) * seconds);
      }
      // Byte counters read better scaled (GB) than as a raw count of bytes.
      if (state.attributes.unit_of_measurement === "B" && Number.isFinite(Number(state.state))) {
        return formatBytes(Number(state.state));
      }
      const formatter = (this.hass as { formatEntityState?: (s: HassEntity) => string } | undefined)
        ?.formatEntityState;
      if (formatter) return formatter(state);
      const unit = state.attributes.unit_of_measurement;
      return unit ? `${state.state} ${String(unit)}` : state.state;
    };
    const chip = (
      key: string,
      state: HassEntity | undefined,
      icon: string,
      title: string,
      extraClass = "",
    ) =>
      state
        ? html`
            <button
              class="chip stat upnp ${extraClass}"
              data-upnp=${key}
              title=${title}
              @click=${() => this._showMoreInfo(state.entity_id)}
            >
              <ha-icon icon=${icon}></ha-icon>${format(state)}
            </button>
          `
        : nothing;
    const wanDown = isWanDown(stats.wanStatus);
    return html`
      ${chip(
        "wan",
        stats.wanStatus,
        wanDown ? "mdi:web-off" : "mdi:web",
        t("card.upnpWanStatus", { value: format(stats.wanStatus) }),
        wanDown ? "down" : "",
      )}
      ${chip(
        "download",
        stats.downloadSpeed,
        "mdi:download",
        t("card.upnpDownload", { value: format(stats.dataReceived) || "—" }),
      )}
      ${chip(
        "upload",
        stats.uploadSpeed,
        "mdi:upload",
        t("card.upnpUpload", { value: format(stats.dataSent) || "—" }),
      )}
      ${chip("uptime", stats.uptime, "mdi:timer-outline", t("card.upnpUptime"))}
    `;
  }

  private _showDeviceInfo(deviceId: string) {
    this.dispatchEvent(
      new CustomEvent("hass-more-info", {
        detail: { deviceId },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private _openUrl(url: string) {
    this._hapticTap();
    window.open(url, "_blank", "noopener,noreferrer");
  }

  private _navigateInApp(path: string) {
    this._hapticTap();
    const maybeNavigate = (this.hass as unknown as { navigate?: (target: string) => void })
      ?.navigate;
    if (typeof maybeNavigate === "function") {
      maybeNavigate(path);
      return;
    }
    window.history.pushState(null, "", path);
    window.dispatchEvent(new Event("location-changed"));
  }

  private _openDevicePage(deviceId: string) {
    this._navigateInApp(`/config/devices/device/${deviceId}`);
  }

  private _isOmadaDomain(entryDomain: string | undefined) {
    return isOmadaIntegrationDomain(entryDomain);
  }

  private _isRouterClientDomain(entryDomain: string | undefined) {
    return entryDomain === "tplink_router" || entryDomain === "tplink_deco";
  }

  private _nameDeviceIconId(row: RowData, entryDomain: string | undefined) {
    if (entryDomain !== "tplink_router") return undefined;
    if (this._config?.linked_client_icons_only && row.unlinkedClient) return undefined;
    return row.linkedIconDeviceId ?? row.deviceId;
  }

  private _isNameClickable(row: RowData, entryDomain: string | undefined) {
    if (this._isOmadaDomain(entryDomain)) {
      return Boolean(row.deviceId);
    }
    if (this._isRouterClientDomain(entryDomain)) {
      return Boolean(row.entity_id);
    }
    return Boolean(row.entity_id);
  }

  private _hasMeaningfulCellValue(row: RowData, columnKey: string) {
    switch (columnKey) {
      case "down":
        return row.downSpeed !== "—";
      case "up":
        return row.upSpeed !== "—";
      case "tx":
        return row.txRate !== "—";
      case "rx":
        return row.rxRate !== "—";
      case "downloaded":
        return row.downloaded !== "—";
      case "uploaded":
        return row.uploaded !== "—";
      case "online":
        return row.onlineTime !== "—";
      case "traffic":
        return row.trafficUsage !== "—";
      case "signal":
        return row.signal !== "—";
      case "signalStrength":
        return row.signalStrength !== "—";
      case "snr":
        return row.snr !== "—";
      case "powerSave":
        return row.powerSave !== "—";
      case "ssid":
        return row.ssid !== "—";
      case "connectedTo":
        return row.connectedTo !== "—";
      case "clients":
        return row.clientCount !== "—";
      case "cpu":
        return row.cpu !== "—";
      case "memory":
        return row.memory !== "—";
      case "uplink":
        return row.uplink !== "—";
      default:
        return false;
    }
  }

  private _findEntityByKeywords(
    states: HassEntity[],
    keywords: string[],
    allowedDomains?: string[],
  ): string | undefined {
    const domains = allowedDomains ? new Set(allowedDomains) : null;
    for (const state of states) {
      const domain = state.entity_id.split(".", 1)[0];
      if (domains && !domains.has(domain)) continue;
      const text = `${state.entity_id} ${String(state.attributes.friendly_name ?? "")}`.toLowerCase();
      if (keywords.some((keyword) => text.includes(keyword))) {
        return state.entity_id;
      }
    }
    return undefined;
  }

  private _resolveShiftEntityForColumn(
    row: RowData,
    columnKey: string,
    entryId: string | undefined,
  ): string | null {
    if (!this._isOmadaDomain(this._resolveEntryDomain(entryId))) return null;
    const states = row.deviceId
      ? this._getStatesForDevice(entryId, row.deviceId)
      : this._getEntryStates(entryId).filter((state) => state.entity_id === row.entity_id);
    if (states.length === 0) return null;

    switch (columnKey) {
      case "down":
        return this._findEntityByKeywords(
          states,
          ["rx_activity", "rx activity", "download"],
          ["sensor"],
        ) ?? null;
      case "up":
        return this._findEntityByKeywords(
          states,
          ["tx_activity", "tx activity", "upload"],
          ["sensor"],
        ) ?? null;
      case "tx":
        return this._findEntityByKeywords(
          states,
          ["tx_activity", "tx activity", "tx_rate", "tx rate"],
          ["sensor"],
        ) ?? null;
      case "rx":
        return this._findEntityByKeywords(
          states,
          ["rx_activity", "rx activity", "rx_rate", "rx rate"],
          ["sensor"],
        ) ?? null;
      case "online":
        return this._findEntityByKeywords(states, ["uptime"], ["sensor"]) ??
          this._findEntityByKeywords(states, ["duration", "connected"], ["sensor"]) ??
          null;
      case "traffic":
        return this._findEntityByKeywords(
          states,
          ["downloaded", "uploaded", "traffic"],
          ["sensor"],
        ) ?? null;
      case "downloaded":
        return this._findEntityByKeywords(states, ["downloaded"], ["sensor"]) ?? null;
      case "uploaded":
        return this._findEntityByKeywords(states, ["uploaded"], ["sensor"]) ?? null;
      case "signal":
        return this._findEntityByKeywords(states, ["rssi"], ["sensor"]) ??
          this._findEntityByKeywords(states, ["signal"], ["sensor"]) ??
          null;
      case "snr":
        return this._findEntityByKeywords(states, ["snr"], ["sensor"]) ?? null;
      case "signalStrength":
        return this._findEntityByKeywords(
          states,
          ["signal_strength", "signal strength"],
          ["sensor"],
        ) ?? null;
      case "powerSave":
        return this._findEntityByKeywords(
          states,
          ["power_save", "power save"],
          ["binary_sensor", "switch"],
        ) ?? null;
      case "ssid":
        return this._findEntityByKeywords(states, ["ssid"], ["sensor"]) ?? null;
      case "connectedTo":
        return this._findEntityByKeywords(
          states,
          ["connected_to", "connected to"],
          ["sensor"],
        ) ?? null;
      case "clients":
        return this._findEntityByKeywords(
          states,
          ["connected_clients", "connected clients", "client_num"],
          ["sensor"],
        ) ?? null;
      case "cpu":
        return this._findEntityByKeywords(states, ["cpu"], ["sensor"]) ?? null;
      case "memory":
        return this._findEntityByKeywords(states, ["memory", "mem_util", "mem usage"], ["sensor"]) ?? null;
      case "uplink":
        return this._findEntityByKeywords(
          states,
          ["uplink_device", "uplink device"],
          ["sensor"],
        ) ?? null;
      default:
        return null;
    }
  }

  private _isShiftEntityCellClickable(
    entryDomain: string | undefined,
    columnKey: string,
    row: RowData,
    entryId: string | undefined,
  ) {
    return (
      this._isOmadaDomain(entryDomain) &&
      SHIFT_ENTITY_CLICKABLE_COLUMNS.has(columnKey) &&
      this._hasMeaningfulCellValue(row, columnKey) &&
      Boolean(this._resolveShiftEntityForColumn(row, columnKey, entryId))
    );
  }

  private _handleShiftEntityCellClick(
    ev: MouseEvent,
    row: RowData,
    columnKey: string,
    entryId: string | undefined,
  ) {
    if (!(ev.shiftKey || this._isShiftPressed)) return;
    const target = ev.target as HTMLElement | null;
    if (target?.closest("button, a, input, select, textarea")) return;
    const entityId = this._resolveShiftEntityForColumn(row, columnKey, entryId);
    if (!entityId) return;
    ev.preventDefault();
    ev.stopPropagation();
    this._showMoreInfo(entityId);
  }

  private _handleNameClick(ev: MouseEvent, row: RowData, entryDomain: string | undefined) {
    if (this._isOmadaDomain(entryDomain)) {
      if (row.deviceId) this._openDevicePage(row.deviceId);
      return;
    }

    this._showMoreInfo(row.entity_id);
  }

  private _getEntityRows(): RowData[] {
    if (!this.hass) return [];

    const entryId = this._selectedEntryId;
    if (!entryId) return [];
    const resolveAP = this._config?.resolve_access_point_clients === true;
    const cacheKey = `${resolveAP ? "ap" : "router"}:${entryId}`;
    const cachedRows = ROWS_CACHE_BY_ENTRY.get(cacheKey);
    const registryPending =
      this._loading && this._entityRegistry.length === 0 && !this._registryFailed;
    if (registryPending && cachedRows) {
      return cachedRows;
    }
    const entryDomain = this._resolveEntryDomain(entryId);
    if (!entryDomain) {
      if (cachedRows) return cachedRows;
      return [];
    }
    let rows: RowData[] = [];

    if (this._isOmadaDomain(entryDomain)) {
      rows = buildOmadaRows(
        this.hass.states,
        this._entityRegistry,
        this._deviceRegistry,
        entryId,
        this._registryFailed,
        this._config?.speed_unit ?? "MBps",
        {
          assumeWirelessClients: entryDomain === "tplink_omada",
          locale: this.hass.locale?.language ?? this.hass.language,
          connectedToFromViaDevice: entryDomain === "omada_open_api",
        },
      );
    } else {
      const entities = selectRouterTrackers(
        this.hass.states,
        this._entityRegistry,
        entryId,
        this._registryFailed,
      );

      const linkRateUnit = detectLinkRateUnit(entities);
      const trackerDeviceIdByEntity = new Map(
        this._entityRegistry
          .filter((item) => item.entity_id.startsWith("device_tracker.") && item.device_id)
          .map((item) => [item.entity_id, item.device_id as string] as const),
      );

      const linkedDevices = this._getLinkedDeviceIndex(entryId);
      const clientEntityIds = new Set<string>();
      const routerHardware = entryDomain === "tplink_router"
        ? routerHardwareDevices(this._deviceRegistry, SUPPORTED_ENTRY_DOMAINS)
        : undefined;
      rows = applyMeshSignalScale(
        applyMeshParentNames(
          entities.map((state) => {
            const row = mapTrackerStateToRow(
              state,
              this._config?.speed_unit ?? "MBps",
              linkRateUnit,
            );
            const deviceId = trackerDeviceIdByEntity.get(state.entity_id);
            const ownHardware = Boolean(deviceId && routerHardware?.has(deviceId));
            // A Deco client tracker can belong to its parent node's HA device.
            const isDecoNode = entryDomain === "tplink_deco" &&
              String(state.attributes.device_type ?? state.attributes.type ?? "").toLowerCase() === "deco";
            const isClient = !row.meshRole && !ownHardware && !isDecoNode;
            if (isClient) clientEntityIds.add(state.entity_id);
            const linked = linkedDevices.get(row.macNormalized);
            const icon = entryDomain === "tplink_router" && linked
              ? resolveDeviceIconTarget({ deviceId, linkedDeviceId: linked.deviceId, meshRole: row.meshRole }, ownHardware)
              : null;
            return {
              ...row,
              deviceId,
              linkedDeviceId: isClient ? linked?.deviceId : undefined,
              unlinkedClient: isClient && !linked,
              linkedIconDeviceId: icon?.linked ? icon.deviceId : undefined,
              linkedDeviceName: linked ? linked.name || row.name : undefined,
              linkedIntegration: linked?.integration,
            } as RowData;
          }),
        ),
      );
      if (resolveAP) {
        const states = this.hass.states;
        const registryByEntity = new Map(
          this._entityRegistry.map((item) => [item.entity_id, item] as const),
        );
        const metricsByEntry = new Map<string, ReturnType<typeof buildOmadaClientMetrics>>();
        rows = resolveAccessPointClients(rows, states, {
          platformOf: (entityId) => registryByEntity.get(entityId)?.platform,
          isOwnTracker: (entityId) => registryByEntity.get(entityId)?.config_entry_id === entryId,
          isClientRow: (row) => clientEntityIds.has(row.entity_id),
          metricsOf: (trackerEntityId) => {
            const tracker = registryByEntity.get(trackerEntityId);
            if (!tracker?.config_entry_id || !tracker.device_id) return undefined;
            const metrics = metricsByEntry.get(tracker.config_entry_id) ??
              buildOmadaClientMetrics(states, this._entityRegistry, tracker.config_entry_id);
            metricsByEntry.set(tracker.config_entry_id, metrics);
            return metrics.get(tracker.device_id);
          },
        });
      }
    }

    if (rows.length > 0 || !this._loading) {
      ROWS_CACHE_BY_ENTRY.set(cacheKey, rows);
    }

    if (rows.length === 0 && cachedRows && this._loading) {
      return cachedRows;
    }
    return rows;
  }

  // The device of another integration that declares the MAC of a router client; rebuilt only
  // when a registry or the selected entry changes.
  private _getLinkedDeviceIndex(entryId: string): Map<string, LinkedDevice> {
    const cache = this._linkedDeviceCache;
    if (
      cache &&
      cache.devices === this._deviceRegistry &&
      cache.entities === this._entityRegistry &&
      cache.domains === this._entryDomainById &&
      cache.entryId === entryId
    ) {
      return cache.index;
    }
    const index = buildLinkedDeviceIndex(
      this._deviceRegistry,
      this._entityRegistry,
      this._entryDomainById,
      entryId,
      SUPPORTED_ENTRY_DOMAINS,
    );
    this._linkedDeviceCache = {
      devices: this._deviceRegistry,
      entities: this._entityRegistry,
      domains: this._entryDomainById,
      entryId,
      index,
    };
    return index;
  }

  private _integrationTitle(domain: string | undefined): string {
    if (!domain) return "";
    const title = this.hass?.localize?.(`component.${domain}.title`);
    return title && title.length > 0 ? title : domain;
  }

  private _isGlobalCommonAction(text: string) {
    return (
      text.includes("data fetching") ||
      text.includes("scanning") ||
      text.includes("wlan optimization") ||
      text.includes("rf planning") ||
      text.includes("ai optimization")
    );
  }

  private _getActionItems(entryId: string | undefined): ActionItem[] {
    if (!this.hass || !entryId || this._entityRegistry.length === 0) return [];
    const registry = this._entityRegistry.filter((entry) => entry.config_entry_id === entryId);
    const registryByEntity = new Map(registry.map((entry) => [entry.entity_id, entry] as const));
    const deviceById = new Map(this._deviceRegistry.map((device) => [device.id, device] as const));
    const entryDomain = this._resolveEntryDomain(entryId);
    const trackedDeviceIds = new Set(
      registry
        .filter((entry) => entry.entity_id.startsWith("device_tracker.") && entry.device_id)
        .map((entry) => entry.device_id as string),
    );
    const states = registry
      .map((entry) => this.hass?.states[entry.entity_id])
      .filter((state) => state !== undefined)
      .filter((state) => this._shouldIncludeActionEntity(registryByEntity.get(state.entity_id)))
      .filter((state) =>
        state.entity_id.startsWith("switch.") || state.entity_id.startsWith("button."),
      ) as HassEntity[];

    return states
      .map((state) => {
        const domain = state.entity_id.split(".")[0] as ActionItem["domain"];
        const registryEntry = registryByEntity.get(state.entity_id);
        const deviceId = registryEntry?.device_id ?? registryEntry?.entity_id;
        const device = deviceId ? deviceById.get(deviceId) : undefined;
        const friendly = collapseDoubledDeviceName(
          String((state.attributes as Record<string, unknown>).friendly_name ?? state.entity_id),
          device?.name_by_user ?? device?.name,
        );
        const text = `${state.entity_id} ${friendly}`.toLowerCase();

        const roleContext = {
          domain: domain as "switch" | "button",
          text,
          integrationDomain: entryDomain,
          deviceHasTracker: Boolean(registryEntry?.device_id) &&
            trackedDeviceIds.has(registryEntry?.device_id as string),
          entityName: friendly,
          deviceName: device?.name_by_user ?? device?.name,
        };
        const role = resolveActionRole(roleContext);
        const inverted = role === "block" && isInvertedBlockSwitch(roleContext);

        const icon = resolveActionIcon(
          (state.attributes as Record<string, unknown>).icon,
          domain as "switch" | "button",
          role,
          text,
        );
        const isOn = inverted ? state.state === "off" : state.state === "on";
        const available =
          domain === "button" ? state.state !== "unavailable" : state.state !== "unavailable";

        return {
          entity_id: state.entity_id,
          domain,
          label: friendly,
          icon,
          isOn,
          available,
          requiresHold: requiresHoldForAction(roleContext, role),
          band: parseActionBand(text),
          deviceId,
          deviceName: device?.name_by_user ?? device?.name,
          role,
          inverted,
        } as ActionItem;
      })
      .filter((item): item is ActionItem => item !== null);
  }

  private _collectInfrastructureActionDeviceIds(actionItems: ActionItem[]) {
    const byDevice = new Map<string, string[]>();
    for (const item of actionItems) {
      if (!item.deviceId) continue;
      const list = byDevice.get(item.deviceId) ?? [];
      list.push(`${item.entity_id} ${item.label}`.toLowerCase());
      byDevice.set(item.deviceId, list);
    }

    const infrastructure = new Set<string>();
    for (const [deviceId, texts] of byDevice.entries()) {
      const hasInfraAction = texts.some((text) =>
        text.includes("reboot") ||
        text.includes("restart") ||
        text.includes(" radio") ||
        text.includes("radio_") ||
        text.includes("_radio") ||
        text.includes("ssid") ||
        text.includes("_wlan") ||
        text.includes("guest wifi") ||
        text.includes("iot wifi") ||
        text.includes("wlan"),
      );
      if (hasInfraAction) infrastructure.add(deviceId);
    }
    return infrastructure;
  }

  private _getHeaderActionItems(
    actionItems: ActionItem[],
    entryDomain: string | undefined,
    infrastructureDeviceIds: Set<string>,
    allowedGroups: ReadonlySet<HeaderActionGroup>,
  ): HeaderActionItem[] {
    return actionItems
      .map((item) => {
        if (item.domain === "service") return null;
        const matched = matchAction(
          item.domain,
          item.entity_id,
          item.label,
          entryDomain,
        );
        if (!matched) return null;
        if (!allowedGroups.has(matched.group)) return null;

        const text = `${item.entity_id} ${item.label}`.toLowerCase();
        // Polling/data-fetching switches belong to the integration, not to a device.
        const isGlobalCommon = this._isGlobalCommonAction(text) || matched.group === "scanning";
        const isInfrastructureDevice = item.deviceId
          ? infrastructureDeviceIds.has(item.deviceId)
          : false;
        if (!isGlobalCommon && !isInfrastructureDevice) return null;

        return {
          ...item,
          ...matched,
          isGlobalCommon,
        } satisfies HeaderActionItem;
      })
      .filter((item): item is HeaderActionItem => item !== null);
  }

  private _getRowActionsByDevice(actionItems: ActionItem[]) {
    const rowActionsByDevice = new Map<string, ActionItem[]>();

    for (const item of actionItems) {
      if (!item.deviceId) continue;
      const text = `${item.entity_id} ${item.label}`.toLowerCase();
      if (this._isGlobalCommonAction(text)) continue;

      const list = rowActionsByDevice.get(item.deviceId) ?? [];
      list.push(item);
      rowActionsByDevice.set(item.deviceId, list);
    }

    for (const list of rowActionsByDevice.values()) {
      list.sort((a, b) => {
        const domainOrder = a.domain === b.domain ? 0 : a.domain === "button" ? -1 : 1;
        if (domainOrder !== 0) return domainOrder;
        return compareValues(a.label, b.label);
      });
    }

    return rowActionsByDevice;
  }

  private _getServiceRowActions(
    entryId: string | undefined,
    entryDomain: string | undefined,
    rows: RowData[],
  ): Map<string, ActionItem[]> {
    if (!this.hass?.callService) return new Map();
    return buildServiceRowActions(
      entryDomain,
      entryId,
      rows,
      localize(this.hass, "actions.reconnectClient"),
    );
  }

  private _buildActionDeviceOptions(actionItems: ActionItem[]): ActionDeviceOption[] {
    return buildActionDeviceOptions(actionItems, this._deviceRegistry);
  }

  private _hasVisibleFalseFlag(value: unknown, depth = 0): boolean {
    if (!value || depth > 4) return false;
    if (Array.isArray(value)) {
      return value.some((item) => this._hasVisibleFalseFlag(item, depth + 1));
    }
    if (typeof value !== "object") return false;
    const obj = value as Record<string, unknown>;
    if ("visible" in obj && obj.visible === false) return true;
    return Object.values(obj).some((child) => this._hasVisibleFalseFlag(child, depth + 1));
  }

  private _isEntityHidden(entry: EntityRegistryEntry | undefined): boolean {
    if (!entry) return false;
    if (typeof entry.hidden_by === "string" && entry.hidden_by.trim().length > 0) return true;
    return this._hasVisibleFalseFlag(entry.options);
  }

  private _shouldIncludeActionEntity(entry: EntityRegistryEntry | undefined): boolean {
    if (this._config?.show_hidden_entities) return true;
    return !this._isEntityHidden(entry);
  }

  private _actionDeviceChanged(ev: Event) {
    const target = ev.target as HTMLSelectElement;
    const value = target.value?.trim();
    this._hapticTap();
    this._selectedActionDeviceId = value ? value : null;
  }

  private _updateTableScrollState(target: HTMLElement | null) {
    if (!target) return;
    const leftActive = this._stickyStartColumnKeys.length > 0 && target.scrollLeft > 1;
    const maxScrollLeft = Math.max(target.scrollWidth - target.clientWidth, 0);
    const rightActive = this._stickyEndColumnKeys.length > 0 && target.scrollLeft < maxScrollLeft - 1;
    if (leftActive !== this._tableScrolledLeft) {
      this._tableScrolledLeft = leftActive;
    }
    if (rightActive !== this._tableScrolledRight) {
      this._tableScrolledRight = rightActive;
    }
  }

  private _handleTableScroll(ev: Event) {
    const target = ev.currentTarget as HTMLElement | null;
    this._updateTableScrollState(target);
  }

  private _getRouterEntityId(entryId: string | undefined): string | undefined {
    if (!entryId || this._entityRegistry.length === 0 || !this.hass) return undefined;
    const registry = this._entityRegistry.filter((entry) => entry.config_entry_id === entryId);
    const nonTracker = registry.filter(
      (entry) => !entry.entity_id.startsWith("device_tracker."),
    );
    const list = nonTracker.length > 0 ? nonTracker : registry;
    const candidates = list
      .map((entry) => this.hass?.states[entry.entity_id])
      .filter((state) => state !== undefined)
      .map((state) => state.entity_id);
    const pickPreferred = (ids: string[]) =>
      ids.find((id) => /(router|device|status|wan)/i.test(id)) ?? ids[0];
    return (
      pickPreferred(candidates.filter((id) => id.startsWith("sensor."))) ||
      pickPreferred(candidates.filter((id) => id.startsWith("switch."))) ||
      pickPreferred(candidates.filter((id) => id.startsWith("button."))) ||
      pickPreferred(candidates.filter((id) => id.startsWith("device_tracker."))) ||
      candidates[0]
    );
  }

  private async _handleAction(item: ActionItem): Promise<ActionOutcome> {
    if (!this.hass?.callService || !item.available) return "button_press";
    if (item.domain === "service") {
      if (item.service) {
        await this._callServiceWithRetry(
          item.service.domain,
          item.service.service,
          item.service.data,
        );
      }
      return "button_press";
    }
    if (item.domain === "button") {
      await this._callServiceWithRetry("button", "press", { entity_id: item.entity_id });
      return "button_press";
    }
    const switchIsOn = item.inverted ? !item.isOn : item.isOn;
    const service = switchIsOn ? "turn_off" : "turn_on";
    await this._callServiceWithRetry("switch", service, { entity_id: item.entity_id });
    return service === "turn_on" ? "switch_on" : "switch_off";
  }

  private async _callServiceWithRetry(
    domain: string,
    service: string,
    data: Record<string, unknown>,
  ) {
    if (!this.hass?.callService) return;
    try {
      await this.hass.callService(domain, service, data);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : typeof error === "string"
            ? error
            : typeof error === "object" &&
              error !== null &&
              "message" in (error as Record<string, unknown>)
              ? String((error as Record<string, unknown>).message ?? "")
              : "";
      if (message.toLowerCase().includes("session is closed")) {
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 300);
        });
        await this.hass.callService(domain, service, data);
        return;
      }
      throw error;
    }
  }

  private _invokeAction(item: ActionItem, options?: { fromHold?: boolean }) {
    if (!options?.fromHold) {
      this._hapticTap();
    }
    void this._handleAction(item)
      .then((outcome) => {
        this._hapticActionOutcome(outcome);
      })
      .catch((error) => {
        this._hapticError();
        // Keep the UI responsive and log action failures for diagnostics.
        console.error("[tplink-router-card] action failed", {
          entity_id: item.entity_id,
          domain: item.domain,
          kind: item.role,
          error,
        });
      });
  }

  private _getActionRenderMode(target: "header" | "row"): ActionRenderMode {
    const value =
      target === "header" ? this._config?.header_action_render : this._config?.row_action_render;
    if (value === "icon" || value === "name" || value === "icon_name") return value;
    return "icon";
  }

  private _renderMeshSignalBars(level: number, max: number | null) {
    const total = Math.max(1, Math.min(5, max ?? 5));
    const filled = Math.max(0, Math.min(total, Math.round(level)));
    const color = meshSignalLevelColor(filled, total);
    return Array.from({ length: total }, (_, index) => {
      const height = `height:${40 + (60 * (index + 1)) / total}%`;
      return index < filled
        ? html`<span class="signal-level-bar" style=${`${height};background:${color}`}></span>`
        : html`<span class="signal-level-bar unfilled" style=${height}></span>`;
    });
  }

  private _renderActionButtonContent(
    item: Pick<ActionItem, "icon" | "label" | "band">,
    mode: ActionRenderMode,
  ) {
    const bandLabel = item.band === "2g" ? "2.4" : item.band?.replace("g", "");
    const hasBand = Boolean(item.band && bandLabel);
    if (mode === "icon") {
      return html`
        <span class="action-icon-wrap">
          <ha-icon .icon=${item.icon}></ha-icon>
          ${hasBand ? html`<span class="band-badge">${bandLabel}</span>` : ""}
        </span>
      `;
    }
    if (mode === "name") {
      return html`<span class="action-name" title=${item.label}>${item.label}</span>`;
    }
    return html`
      <span class="action-icon-wrap">
        <ha-icon .icon=${item.icon}></ha-icon>
        ${hasBand ? html`<span class="band-badge">${bandLabel}</span>` : ""}
      </span>
      <span class="action-separator">|</span>
      <span class="action-name" title=${item.label}>${item.label}</span>
    `;
  }

  private _getEntryStates(entryId: string | undefined): HassEntity[] {
    if (!entryId || !this.hass) return [];
    const registry = this._entityRegistry.filter((entry) => entry.config_entry_id === entryId);
    return registry
      .map((entry) => this.hass?.states[entry.entity_id])
      .filter((state) => state !== undefined) as HassEntity[];
  }

  private _getDeviceIdForEntity(entityId: string): string | undefined {
    return this._entityRegistry.find((entry) => entry.entity_id === entityId)?.device_id;
  }

  private _findDeviceIdByIp(states: HassEntity[], ip: string): string | undefined {
    const matchIp = (value: unknown) =>
      typeof value === "string" && value.trim() !== "" && value.trim() === ip;
    for (const state of states) {
      const attrs = state.attributes as Record<string, unknown>;
      const candidates = [
        attrs.ip,
        attrs.ip_address,
        attrs.local_ip,
        attrs.router_ip,
        attrs.wan_ip,
        attrs.host,
        attrs.hostname,
        attrs.host_name,
        state.state,
      ];
      if (candidates.some(matchIp)) {
        const deviceId = this._getDeviceIdForEntity(state.entity_id);
        if (deviceId) return deviceId;
      }
    }
    return undefined;
  }

  private _getStatesForDevice(entryId: string | undefined, deviceId: string | undefined) {
    if (!entryId || !deviceId || !this.hass) return [];
    const registry = this._entityRegistry.filter(
      (entry) => entry.config_entry_id === entryId && entry.device_id === deviceId,
    );
    return registry
      .map((entry) => this.hass?.states[entry.entity_id])
      .filter((state) => state !== undefined) as HassEntity[];
  }

  private _getRouterDevice(entryId: string | undefined): DeviceRegistryEntry | undefined {
    if (!entryId || this._entityRegistry.length === 0) return undefined;
    const devices = preferredRouterDeviceIds(this._entityRegistry, entryId)
      .map((id) => this._deviceRegistry.find((device) => device.id === id))
      .filter((device) => device !== undefined) as DeviceRegistryEntry[];
    if (devices.length === 0) return undefined;

    const entryTitle = this._entries.find((entry) => entry.entry_id === entryId)?.title ?? "";
    const byConfigUrl = devices.find((device) => device.configuration_url);
    if (byConfigUrl) return byConfigUrl;
    const byManufacturer = devices.find((device) =>
      (device.manufacturer ?? "").toLowerCase().includes("tp"),
    );
    if (byManufacturer) return byManufacturer;
    const byModel = devices.find((device) =>
      (device.model ?? "").toLowerCase().includes("archer"),
    );
    if (byModel) return byModel;
    const byName = devices.find((device) => {
      const name = (device.name_by_user ?? device.name ?? "").toLowerCase();
      return entryTitle && name.includes(entryTitle.toLowerCase());
    });
    if (byName) return byName;
    return devices[0];
  }

  private _getPublicIp(states: HassEntity[]): string | undefined {
    for (const state of states) {
      const id = state.entity_id.toLowerCase();
      const attrs = state.attributes as Record<string, unknown>;
      const candidates = [
        typeof attrs.public_ip === "string" ? attrs.public_ip : null,
        typeof attrs.wan_ip === "string" ? attrs.wan_ip : null,
        typeof attrs.wan_ipaddr === "string" ? attrs.wan_ipaddr : null,
        typeof attrs.external_ip === "string" ? attrs.external_ip : null,
        typeof attrs.internet_ip === "string" ? attrs.internet_ip : null,
        typeof attrs.ip === "string" ? attrs.ip : null,
        typeof state.state === "string" ? state.state : null,
      ].filter(Boolean) as string[];
      if (id.includes("public") || id.includes("wan") || id.includes("external")) {
        const match = candidates.find((value) => looksLikeIp(value));
        if (match) return match;
      }
    }
    return undefined;
  }

  private _getRouterStats(states: HassEntity[]) {
    const parseStat = (value: unknown) => {
      const numeric = toNumber(value);
      if (numeric !== null) return numeric;
      if (typeof value === "string") {
        const match = value.match(/-?\d+(\.\d+)?/);
        if (match) {
          const parsed = Number(match[0]);
          return Number.isFinite(parsed) ? parsed : null;
        }
      }
      return null;
    };
    const findStat = (keywords: string[]) => {
      for (const state of states) {
        const id = state.entity_id.toLowerCase();
        if (!keywords.some((key) => id.includes(key))) continue;
        const attrs = state.attributes as Record<string, unknown>;
        const value =
          parseStat(state.state) ??
          parseStat(attrs.value) ??
          parseStat(attrs.native_value) ??
          parseStat(attrs.state);
        if (value !== null) return value;
      }
      return null;
    };
    const cpu = findStat(["cpu"]);
    const mem = findStat(["mem", "memory", "ram"]);
    return {
      cpu: cpu !== null ? `${cpu.toFixed(0)}%` : undefined,
      mem: mem !== null ? `${mem.toFixed(0)}%` : undefined,
    };
  }

  private _findAttr(states: HassEntity[], keys: string[]): string | undefined {
    for (const state of states) {
      const attrs = state.attributes as Record<string, unknown>;
      for (const key of keys) {
        const value = attrs[key];
        if (typeof value === "string" && value.trim().length > 0) return value.trim();
        if (typeof value === "number" && Number.isFinite(value)) return String(value);
      }
    }
    return undefined;
  }

  private _normalizeUrl(value?: string): string | undefined {
    if (!value) return undefined;
    const text = value.trim();
    if (!text) return undefined;
    if (text.startsWith("http://") || text.startsWith("https://")) return text;
    if (looksLikeIp(text)) return `http://${text}`;
    return undefined;
  }

  private _getLocalUrl(
    entryTitle: string | undefined,
    device: DeviceRegistryEntry | undefined,
    states: HassEntity[],
  ): string | undefined {
    const titleIp = extractIp(entryTitle);
    if (titleIp) return `http://${titleIp}`;
    const fromDevice = this._normalizeUrl(device?.configuration_url);
    if (fromDevice) return fromDevice;
    const fromAttrs = this._findAttr(states, [
      "configuration_url",
      "router_url",
      "url",
      "host",
      "ip",
      "ip_address",
      "router_ip",
      "local_ip",
    ]);
    const fromAttrUrl = this._normalizeUrl(fromAttrs);
    if (fromAttrUrl) return fromAttrUrl;
    return this._normalizeUrl(entryTitle);
  }

  private _getRouterDetails(states: HassEntity[], device?: DeviceRegistryEntry) {
    const model =
      device?.model ??
      this._findAttr(states, ["model", "router_model", "device_model", "product_model"]);
    const manufacturer =
      device?.manufacturer ?? this._findAttr(states, ["manufacturer", "vendor", "brand"]);
    const swVersion =
      device?.sw_version ??
      this._findAttr(states, ["sw_version", "firmware", "firmware_version", "fw_version"]);
    const hwVersion =
      device?.hw_version ??
      this._findAttr(states, ["hw_version", "hardware", "hardware_version"]);
    const mac =
      device?.connections?.find((conn) => conn[0].toLowerCase().includes("mac"))?.[1] ??
      this._findAttr(states, ["mac", "mac_address", "router_mac", "wan_mac"]);
    return { model, manufacturer, swVersion, hwVersion, mac };
  }

  private _buildDebugExportPayload() {
    const entryId = this._selectedEntryId;
    const selectedEntry = entryId
      ? this._entries.find((entry) => entry.entry_id === entryId)
      : undefined;
    const resolvedDomain = this._resolveEntryDomain(entryId);
    const entryRegistry = entryId
      ? this._entityRegistry.filter((entry) => entry.config_entry_id === entryId)
      : this._entityRegistry;
    const relatedDeviceIds = new Set(
      entryRegistry
        .map((entry) => entry.device_id)
        .filter((value): value is string => typeof value === "string" && value.length > 0),
    );
    const relatedDevices = this._deviceRegistry.filter((device) => relatedDeviceIds.has(device.id));
    const states = entryRegistry
      .map((entry) => this.hass?.states[entry.entity_id])
      .filter((state): state is HassEntity => state !== undefined);
    const rows = this._getEntityRows();

    return {
      meta: {
        card: "ha-tplink-router-card",
        version: CARD_VERSION,
        exported_at: new Date().toISOString(),
        selected_adapter: this._isOmadaDomain(resolvedDomain)
          ? "omada"
          : resolvedDomain === "tplink_deco"
            ? "tplink_deco"
            : "tplink_router",
      },
      selection: {
        entry_id: entryId ?? null,
        entry_title: selectedEntry?.title ?? null,
        entry_domain: resolvedDomain ?? null,
      },
      ui_state: {
        search: this._filter,
        filters: this._filters,
        sorts: this._sorts,
      },
      config: this._config ?? null,
      capture_summary: {
        rows: rows.length,
        entity_registry: entryRegistry.length,
        device_registry: relatedDevices.length,
        states: states.length,
      },
      rows,
      entity_registry: entryRegistry,
      device_registry: relatedDevices,
      states,
    };
  }

  private _downloadDebugExport() {
    this._hapticTap();
    const payload = buildDiagnosticPackage(this._buildDebugExportPayload(), {
      limits: {
        maxDepth: 8,
        maxNodes: 30_000,
        maxArrayLength: 4_000,
        maxObjectKeys: 300,
        maxStringLength: 2_000,
      },
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    anchor.href = href;
    anchor.download = `tplink-router-card-export-${stamp}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(href);
  }

  private _startHold(ev: PointerEvent, item: ActionItem) {
    if (!item.requiresHold) return;
    if (!item.available) return;
    ev.preventDefault();
    ev.stopPropagation();
    this._hapticHoldStart();
    const id = item.entity_id;
    if (this._holdAnimationIds[id]) {
      cancelAnimationFrame(this._holdAnimationIds[id]);
      delete this._holdAnimationIds[id];
    }
    if (this._holdTimers[id]) {
      window.clearTimeout(this._holdTimers[id]);
      delete this._holdTimers[id];
    }
    this._holdStates[id] = { progress: 0, completed: false };
    this.requestUpdate();
    const start = performance.now();
    const tick = () => {
      const elapsed = performance.now() - start;
      const progress = Math.min(elapsed / HOLD_DURATION_MS, 1);
      this._holdStates[id] = { progress, completed: progress >= 1 };
      this.requestUpdate();
      if (progress >= 1) {
        delete this._holdAnimationIds[id];
        this._hapticHoldCommit();
        this._invokeAction(item, { fromHold: true });
        this._holdTimers[id] = window.setTimeout(() => {
          this._holdStates[id] = { progress: 0, completed: false };
          this.requestUpdate();
          delete this._holdTimers[id];
        }, 820);
        return;
      }
      this._holdAnimationIds[id] = requestAnimationFrame(tick);
    };
    this._holdAnimationIds[id] = requestAnimationFrame(tick);
  }

  private _cancelHold(ev: PointerEvent, item: ActionItem) {
    if (!item.requiresHold) return;
    ev.preventDefault();
    ev.stopPropagation();
    const id = item.entity_id;
    if (this._holdStates[id]?.completed) return;
    if (this._holdAnimationIds[id]) {
      cancelAnimationFrame(this._holdAnimationIds[id]);
      delete this._holdAnimationIds[id];
    }
    if (this._holdTimers[id]) {
      window.clearTimeout(this._holdTimers[id]);
      delete this._holdTimers[id];
    }
    if (this._holdStates[id]?.progress) {
      this._holdStates[id] = { progress: 0, completed: false };
      this.requestUpdate();
    }
  }

  render() {
    if (!this._config) return html``;
    const t = (key: string, vars?: Record<string, string | number>) =>
      localize(this.hass, key, vars);

    const entryId = this._selectedEntryId;
    const selectedEntry = entryId
      ? this._entries.find((entry) => entry.entry_id === entryId)
      : undefined;
    const cachedEntryTitle = entryId ? ENTRY_TITLE_CACHE.get(entryId) : undefined;
    const entryDomain = this._resolveEntryDomain(entryId);
    const rows = this._getEntityRows();
    const actionItems = this._getActionItems(entryId);
    const infrastructureActionDeviceIds = this._collectInfrastructureActionDeviceIds(actionItems);
    const headerActionItems = this._getHeaderActionItems(
      actionItems,
      entryDomain,
      infrastructureActionDeviceIds,
      resolveHeaderActionGroups(this._config?.header_action_groups),
    );
    const rowActionsByDevice = this._getRowActionsByDevice(actionItems);
    const serviceRowActionsByEntity = this._getServiceRowActions(entryId, entryDomain, rows);
    const rowActionCount = (row: RowData) =>
      (row.deviceId ? rowActionsByDevice.get(row.deviceId)?.length ?? 0 : 0) +
      (serviceRowActionsByEntity.get(row.entity_id)?.length ?? 0);
    const entryRegistryEntries = entryId
      ? this._entityRegistry.filter((entry) => entry.config_entry_id === entryId)
      : [];
    const showNoTrackersHint =
      entryDomain === "tplink_router" &&
      !this._loading &&
      !this._registryFailed &&
      entryRegistryEntries.length > 0 &&
      !entryRegistryEntries.some((entry) => entry.entity_id.startsWith("device_tracker."));
    const disabledTrackerCount =
      this._loading || this._registryFailed
        ? 0
        : countIntegrationDisabledTrackers(entryRegistryEntries);
    const omadaClientRowCount =
      entryDomain === "omada"
        ? rows.filter(
          (row) =>
            row.entity_id.startsWith("device_tracker.") &&
            !["Access Point", "Gateway", "Switch", "Controller"].includes(row.deviceType ?? ""),
        ).length
        : 0;
    const showOmadaClientLimitNotice = omadaClientRowCount === 100;
    const availableBands = new Set(rows.map((row) => row.bandType).filter((b) => b !== "unknown"));
    const availableConnections = new Set(
      rows.map((row) => row.connectionType).filter((c) => c !== "unknown"),
    );
    const bandFilterOptions: FilterBand[] = [
      "all",
      ...(["2g", "5g", "6g"] as const).filter((value) => availableBands.has(value)),
    ];
    const connectionFilterOptions: FilterConnection[] = [
      "all",
      ...(["wifi", "wired", "iot", "guest"] as const).filter((value) =>
        availableConnections.has(value),
      ),
    ];
    const hasOnlineRows = rows.some((row) => row.isOnline);
    const hasOfflineRows = rows.some((row) => !row.isOnline);
    const statusFilterOptions: FilterStatus[] = [
      "all",
      ...(hasOnlineRows ? (["online"] as const) : []),
      ...(hasOfflineRows ? (["offline"] as const) : []),
    ];
    const activeBandFilter: FilterBand = bandFilterOptions.includes(this._filters.band)
      ? this._filters.band
      : "all";
    const activeConnectionFilter: FilterConnection = connectionFilterOptions.includes(
      this._filters.connection,
    )
      ? this._filters.connection
      : "all";
    const activeStatusFilter: FilterStatus = statusFilterOptions.includes(this._filters.status)
      ? this._filters.status
      : "all";
    const rawNeedle = this._filter.trim();
    const regexSearch = this._parseRegexSearch(rawNeedle);
    const plainNeedle = rawNeedle.toLowerCase();
    const needleMac = normalizeMac(plainNeedle);
    const isMacSearch =
      !regexSearch && plainNeedle.length > 1 && looksLikeMac(plainNeedle);

    const filtered = rows.filter((row) => {
      const searchValues = this._buildRowSearchValues(row);
      const haystack = searchValues.join(" ");
      if (rawNeedle) {
        if (regexSearch) {
          const matched = searchValues.some((value) => {
            regexSearch.lastIndex = 0;
            return regexSearch.test(value);
          });
          if (!matched) return false;
        } else if (isMacSearch) {
          if (!row.macNormalized.includes(needleMac)) return false;
        } else {
          if (!haystack.toLowerCase().includes(plainNeedle)) return false;
        }
      }

      const bandFilter = activeBandFilter;
      if (bandFilter !== "all" && row.bandType !== bandFilter) return false;

      const connFilter = activeConnectionFilter;
      const connType = row.connectionType;
      if (connFilter !== "all" && connType !== connFilter) return false;

      const statusFilter = activeStatusFilter;
      if (statusFilter !== "all") {
        if (statusFilter === "online" && !row.isOnline) return false;
        if (statusFilter === "offline" && row.isOnline) return false;
      }

      return true;
    });

    type ColumnDef = {
      key: string;
      label: string;
      sort: (row: RowData) => unknown;
    };

    const columns: ColumnDef[] = [
      { key: "name", label: t("columns.name"), sort: (row: RowData) => row.nameRaw },
      { key: "status", label: t("columns.status"), sort: (row: RowData) => row.statusValue },
      {
        key: "connection",
        label: t("columns.connection"),
        sort: (row: RowData) => row.connection,
      },
      {
        key: "band",
        label: t("columns.band"),
        sort: (row: RowData) => {
          if (!row.isOnline) return null;
          if (row.connectionType === "wired") return 0;
          if (row.bandType === "2g") return 1;
          if (row.bandType === "5g") return 2;
          if (row.bandType === "6g") return 3;
          if (row.connectionType === "wifi") return 4;
          return null;
        },
      },
      { key: "ssid", label: t("columns.ssid"), sort: (row: RowData) => row.ssid },
      {
        key: "apName",
        label: t("columns.apName"),
        sort: (row: RowData) => row.apNameValue,
      },
      {
        key: "connectedTo",
        label: t("columns.connectedTo"),
        sort: (row: RowData) => row.connectedTo,
      },
      { key: "ip", label: t("columns.ip"), sort: (row: RowData) => ipSortKey(row.ip) },
      { key: "mac", label: t("columns.mac"), sort: (row: RowData) => row.mac },
      {
        key: "hostname",
        label: t("columns.hostname"),
        sort: (row: RowData) => row.hostname,
      },
      { key: "vendor", label: t("columns.vendor"), sort: (row: RowData) => row.vendor },
      {
        key: "linkedDevice",
        label: t("columns.linkedDevice"),
        sort: (row: RowData) => row.linkedDeviceId ? row.linkedDeviceName ?? null : null,
      },
      {
        key: "packetsSent",
        label: t("columns.packetsSent"),
        sort: (row: RowData) => row.packetsSentValue,
      },
      {
        key: "packetsReceived",
        label: t("columns.packetsReceived"),
        sort: (row: RowData) => row.packetsReceivedValue,
      },
      {
        key: "down",
        label: t("columns.down"),
        sort: (row: RowData) => (row.isOnline ? row.downSpeedValue : null),
      },
      {
        key: "up",
        label: t("columns.up"),
        sort: (row: RowData) => (row.isOnline ? row.upSpeedValue : null),
      },
      {
        key: "tx",
        label: t("columns.tx"),
        sort: (row: RowData) => (row.isOnline ? row.txRateValue : null),
      },
      {
        key: "rx",
        label: t("columns.rx"),
        sort: (row: RowData) => (row.isOnline ? row.rxRateValue : null),
      },
      {
        key: "online",
        label: t("columns.online"),
        sort: (row: RowData) => row.onlineTimeValue,
      },
      {
        key: "lastSeen",
        label: t("columns.lastSeen"),
        sort: (row: RowData) => row.lastSeenValue,
      },
      {
        key: "downloaded",
        label: t("columns.downloaded"),
        sort: (row: RowData) => row.downloadedValue,
      },
      {
        key: "uploaded",
        label: t("columns.uploaded"),
        sort: (row: RowData) => row.uploadedValue,
      },
      {
        key: "traffic",
        label: t("columns.traffic"),
        sort: (row: RowData) => row.trafficUsageValue,
      },
      {
        key: "signal",
        label: t("columns.signal"),
        sort: (row: RowData) => (showsRadioMetrics(row) ? row.signalValue : null),
      },
      {
        key: "signalStrength",
        label: t("columns.signalStrength"),
        sort: (row: RowData) => (showsRadioMetrics(row) ? row.signalStrengthValue : null),
      },
      {
        key: "snr",
        label: t("columns.snr"),
        sort: (row: RowData) => (showsRadioMetrics(row) ? row.snrValue : null),
      },
      {
        key: "channel",
        label: t("columns.channel"),
        sort: (row: RowData) => row.channelValue,
      },
      {
        key: "wifiMode",
        label: t("columns.wifiMode"),
        sort: (row: RowData) => row.wifiModeValue,
      },
      {
        key: "powerSave",
        label: t("columns.powerSave"),
        sort: (row: RowData) => row.powerSaveValue,
      },
      {
        key: "deviceType",
        label: t("columns.deviceType"),
        sort: (row: RowData) => row.deviceType,
      },
      {
        key: "deviceModel",
        label: t("columns.deviceModel"),
        sort: (row: RowData) => row.deviceModel,
      },
      {
        key: "deviceFirmware",
        label: t("columns.deviceFirmware"),
        sort: (row: RowData) => row.deviceFirmware,
      },
      {
        key: "deviceStatus",
        label: t("columns.deviceStatus"),
        sort: (row: RowData) => row.deviceStatus,
      },
      {
        key: "clients",
        label: t("columns.clients"),
        sort: (row: RowData) => row.clientCountValue,
      },
      { key: "cpu", label: t("columns.cpu"), sort: (row: RowData) => row.cpuValue },
      { key: "memory", label: t("columns.memory"), sort: (row: RowData) => row.memoryValue },
      { key: "uplink", label: t("columns.uplink"), sort: (row: RowData) => row.uplink },
      {
        key: "actions",
        label: t("columns.actions"),
        sort: (row: RowData) => {
          const count = rowActionCount(row);
          return count > 0 ? count : null;
        },
      },
    ];
    const configuredColumns = Array.isArray(this._config?.columns) ? this._config.columns : [];
    const configuredLayoutKeys = Array.isArray(this._config?.column_layout)
      ? this._config.column_layout
        .map((item) => (item && typeof item === "object" ? (item as { key?: unknown }).key : undefined))
        .filter((value): value is string => typeof value === "string")
      : [];
    const allowedColumns = new Set<string>([
      "name",
      ...getAllowedColumnsForDomain(entryDomain),
      ...configuredColumns,
      ...configuredLayoutKeys,
    ]);
    const columnMap = new Map(columns.map((col) => [col.key, col]));
    const defaultColumnKeys = selectDefaultColumnKeys(
      columns.map((col) => col.key),
      allowedColumns,
      entryDomain,
    );
    const selectedColumns =
      this._config?.columns && this._config.columns.length > 0
        ? this._config.columns
        : defaultColumnKeys;
    const deduped = Array.from(new Set(selectedColumns)).filter((key) => allowedColumns.has(key));
    const legacyLayout: ColumnLayoutItem[] = deduped.map((key) => ({ key }));
    const displayLayout = this._resolveConfiguredColumnLayout(allowedColumns) ?? legacyLayout;
    type DisplayColumnLayout = {
      key: string;
      fixed?: ColumnFixed;
      name?: string;
      max_width?: string;
      col: ColumnDef;
    };
    const displayColumnsWithLayout: DisplayColumnLayout[] = displayLayout
      .map((item) => {
        const col = columnMap.get(item.key);
        if (!col) return null;
        return {
          ...item,
          col,
        };
      })
      .filter((item): item is DisplayColumnLayout => item !== null);
    const fallbackColumnsWithLayout: DisplayColumnLayout[] =
      displayColumnsWithLayout.length > 0
        ? displayColumnsWithLayout
        : defaultColumnKeys
          .map((key) => {
            const col = columnMap.get(key);
            return col
              ? ({ key, fixed: undefined, name: undefined, max_width: undefined, col } as DisplayColumnLayout)
              : null;
          })
          .filter((item): item is DisplayColumnLayout => item !== null);
    const displayColumns = fallbackColumnsWithLayout.map((item) => item.col);
    this._stickyStartColumnKeys = fallbackColumnsWithLayout
      .filter((item) => item.fixed === "start")
      .map((item) => item.key);
    this._stickyEndColumnKeys = fallbackColumnsWithLayout
      .filter((item) => item.fixed === "end")
      .map((item) => item.key);
    const lastStickyStartKey = this._stickyStartColumnKeys[this._stickyStartColumnKeys.length - 1];
    const firstStickyEndKey = this._stickyEndColumnKeys[0];

    const allowedSortKeys = new Set(displayColumns.map((col) => col.key));
    const activeSorts = this._sorts.filter((sort) => allowedSortKeys.has(sort.key));

    const sorted = [...filtered].sort((a, b) => {
      for (const sort of activeSorts) {
        const col = columnMap.get(sort.key);
        if (!col) continue;
        const aVal = col.sort(a);
        const bVal = col.sort(b);
        const aEmpty = isEmptySortValue(aVal);
        const bEmpty = isEmptySortValue(bVal);
        if (aEmpty && bEmpty) continue;
        if (aEmpty) return 1;
        if (bEmpty) return -1;
        const cmp = compareValues(aVal, bVal);
        if (cmp !== 0) return sort.direction === "asc" ? cmp : -cmp;
      }
      return 0;
    });

    const onlineCount = rows.filter((row) => row.isOnline).length;
    const colorizeRates = Boolean(this._config?.txrx_color);
    const colorizeUpDown = Boolean(this._config?.updown_color);
    const upSpeedValues = rows
      .filter((row) => row.isOnline)
      .map((row) => row.upSpeedValue)
      .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    const downSpeedValues = rows
      .filter((row) => row.isOnline)
      .map((row) => row.downSpeedValue)
      .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    const upSpeedScale = resolveSpeedScale(
      upSpeedValues,
      this._config?.upload_speed_color_max,
    );
    const downSpeedScale = resolveSpeedScale(
      downSpeedValues,
      this._config?.download_speed_color_max,
    );
    const renderSpeedCell = (
      mbps: number | null,
      displayValue: string,
      scaleMax: number,
      colorized: boolean,
    ) => {
      // Idle reads muted, so a client with traffic stands out; the lowest traffic band uses the
      // primary text color (it used the same slate gray as an idle cell).
      if (mbps === null || !Number.isFinite(mbps) || mbps <= 0) {
        return colorized ? html`<span class="muted">${displayValue}</span>` : displayValue;
      }
      const safeMax = Math.max(scaleMax, 1);
      const percent = Math.max(0, Math.min(100, (mbps / safeMax) * 100));
      const tooltipDetails = {
        percent: percent.toFixed(1),
        transfer: formatSpeed((mbps * 1_000_000) / 8, "MBps"),
        mbps: formatTooltipMetric(mbps),
        max: formatTooltipMetric(safeMax),
      };
      return html`
        <span
          class="speed-value"
          @mouseenter=${(ev: MouseEvent) => this._openSpeedTooltip(ev, tooltipDetails)}
          @mouseleave=${() => this._closeSpeedTooltip()}
        >
          ${colorized
          ? html`<span class="rate ${updownRateClass(mbps, 0, safeMax)}">${displayValue}</span>`
          : displayValue}
        </span>
      `;
    };
    const holdSeconds = Math.max(1, Math.round(HOLD_DURATION_MS / 1000));
    const headerActionRenderMode = this._getActionRenderMode("header");
    const rowActionRenderMode = this._getActionRenderMode("row");
    const routerEntityId = this._getRouterEntityId(entryId);
    const entryTitle = selectedEntry?.title ?? cachedEntryTitle;
    const entryStates = this._getEntryStates(entryId);
    const nonTrackerEntryStates = entryStates.filter(
      (state) => !state.entity_id.startsWith("device_tracker."),
    );
    const routerEntityDeviceId = routerEntityId
      ? this._getDeviceIdForEntity(routerEntityId)
      : undefined;
    const entryIp = extractIp(entryTitle);
    const preferredDeviceId = entryIp
      ? this._findDeviceIdByIp(nonTrackerEntryStates, entryIp)
      : undefined;
    const routerDevice =
      (routerEntityDeviceId
        ? this._deviceRegistry.find((device) => device.id === routerEntityDeviceId)
        : undefined) ??
      (preferredDeviceId
        ? this._deviceRegistry.find((device) => device.id === preferredDeviceId)
        : undefined) ?? this._getRouterDevice(entryId);
    const routerStatesForDevice = this._getStatesForDevice(entryId, routerDevice?.id);
    const routerStates =
      routerStatesForDevice.length > 0
        ? routerStatesForDevice.filter((state) => !state.entity_id.startsWith("device_tracker."))
        : nonTrackerEntryStates;
    const localUrl = this._getLocalUrl(entryTitle, routerDevice, routerStates);
    const publicIp = this._getPublicIp(routerStates);
    const upnpStats = this._getUpnpStats(entryDomain, routerDevice, entryId);
    const routerStats = this._getRouterStats(routerStates);
    const routerDetails = this._getRouterDetails(routerStates, routerDevice);
    const routerInfoLines = [
      routerDetails.model ?? null,
      routerDetails.manufacturer ? `by ${routerDetails.manufacturer}` : null,
      routerDetails.swVersion ? `Firmware: ${routerDetails.swVersion}` : null,
      routerDetails.hwVersion ? `Hardware: ${routerDetails.hwVersion}` : null,
      routerDetails.mac ? `MAC: ${routerDetails.mac}` : null,
    ].filter(Boolean) as string[];
    const routerInfoText = routerInfoLines.join("\n");
    const isOmadaEntry = this._isOmadaDomain(entryDomain);
    const endpointLabel = isOmadaEntry ? t("card.controllerLabel") : t("card.routerLabel");
    const endpointFallback = isOmadaEntry
      ? entryTitle ?? entryId
      : localUrl ?? entryTitle ?? entryId;
    const routerLabel = entryId
      ? `${endpointLabel}: ${endpointFallback}`
      : isOmadaEntry
        ? t("card.controllerNotSelected")
        : t("card.routerNotSelected");
    const hideHeader = Boolean(this._config?.hide_header);
    const hideFilterSection = Boolean(this._config?.hide_filter_section);
    const showBandFilterGroup = bandFilterOptions.length > 1;
    const showConnectionFilterGroup = connectionFilterOptions.length > 1;
    const showStatusFilterGroup = statusFilterOptions.length > 1;
    const showAnyFilterGroup =
      showBandFilterGroup || showConnectionFilterGroup || showStatusFilterGroup;

    const actionDeviceOptions = this._buildActionDeviceOptions(headerActionItems);
    const selectedActionDeviceId =
      actionDeviceOptions.find((option) => option.deviceId === this._selectedActionDeviceId)
        ?.deviceId ??
      actionDeviceOptions[0]?.deviceId;
    const selectedActionDeviceName =
      actionDeviceOptions.find((option) => option.deviceId === selectedActionDeviceId)
        ?.deviceName ??
      routerDevice?.name_by_user ??
      routerDevice?.name;
    const selectedRouterDeviceId = selectedActionDeviceId ?? routerDevice?.id;
    const routerActionTooltip = selectedActionDeviceName
      ? t("actions.goToDevice", { name: selectedActionDeviceName })
      : t("actions.router");
    const selectedActionStates = selectedActionDeviceId
      ? this._getStatesForDevice(entryId, selectedActionDeviceId)
      : [];
    const stats =
      selectedActionStates.length > 0
        ? this._getRouterStats(selectedActionStates)
        : routerStats;
    const visibleActionItems = headerActionItems.filter((item) => {
      if (item.isGlobalCommon) return true;
      if (!selectedActionDeviceId) return true;
      return item.deviceId === selectedActionDeviceId;
    });

    const headerActionGroups = HEADER_ACTION_GROUPS.map((group) => ({
      group,
      items: visibleActionItems
        .filter((item) => item.group === group)
        .sort((a, b) => {
          if (a.band || b.band) {
            return compareValues(BAND_ORDER[a.band ?? "2g"], BAND_ORDER[b.band ?? "2g"]);
          }
          const priorityDiff = ROUTER_ACTION_PRIORITY(a) - ROUTER_ACTION_PRIORITY(b);
          if (priorityDiff !== 0) return priorityDiff;
          return compareValues(a.label, b.label);
        }),
    })).filter((entry) => entry.items.length > 0);

    const underlineOnShift = this._config?.shift_click_underline !== false;
    const actionGroupClass =
      headerActionRenderMode === "icon" ? "action-group" : "action-group action-group--wide";
    const renderHeaderAction = (item: HeaderActionItem) => {
      const hold = this._holdStates[item.entity_id] ?? { progress: 0, completed: false };
      return html`
        <button
          class="icon-toggle ${headerActionRenderMode === "icon_name"
            ? "with-label"
            : headerActionRenderMode === "name"
              ? "name-only"
              : ""} ${hold.progress > 0 ? "holding" : ""} ${hold.completed ? "completed" : ""}"
          data-kind=${item.kind}
          data-group=${item.group}
          data-role=${item.role ?? "toggle"}
          data-state=${item.isOn ? "on" : "off"}
          title=${item.requiresHold
            ? t("actions.holdWithLabel", { seconds: holdSeconds, label: item.label })
            : item.label}
          style=${`--hold-progress:${hold.progress}`}
          ?disabled=${!item.available}
          @pointerdown=${(ev: PointerEvent) => this._startHold(ev, item)}
          @pointerup=${(ev: PointerEvent) => this._cancelHold(ev, item)}
          @pointerleave=${(ev: PointerEvent) => this._cancelHold(ev, item)}
          @pointercancel=${(ev: PointerEvent) => this._cancelHold(ev, item)}
          @click=${(ev: MouseEvent) => {
            if (ev.shiftKey) {
              this._showMoreInfo(item.entity_id);
              return;
            }
            if (item.requiresHold) {
              ev.preventDefault();
              return;
            }
            this._invokeAction(item);
          }}
        >
          ${this._renderActionButtonContent(item, headerActionRenderMode)}
        </button>
      `;
    };
    const cardClasses = [
      this._isShiftPressed ? "shift-mode" : "",
      underlineOnShift ? "shift-underline-enabled" : "shift-underline-disabled",
    ]
      .filter((value) => value.length > 0)
      .join(" ");

    return html`
      <ha-card class=${cardClasses}>
        <div class="header ${hideHeader ? "hidden" : ""}">
          <div class="title">
            <div
              class="title-main"
              @dblclick=${this._toggleExportButton}
            >
              <h2>${this._config.title ?? t("card.title")}</h2>
              ${this._showExportButton
        ? html`
                    <button
                      class="title-export-button"
                      title=${t("card.debugExport")}
                      @click=${(ev: MouseEvent) => {
            ev.preventDefault();
            ev.stopPropagation();
            this._downloadDebugExport();
          }}
                    >
                      <ha-icon icon="mdi:download"></ha-icon>
                    </button>
                  `
        : ""}
            </div>
            <div class="actions">
              ${actionDeviceOptions.length > 1
        ? html`
                    <select
                      class="action-device-select"
                      .value=${selectedActionDeviceId ?? ""}
                      @change=${this._actionDeviceChanged}
                      title=${t("actions.targetDevice")}
                    >
                      ${actionDeviceOptions.map(
          (option) => html`
                          <option value=${option.deviceId}>${option.deviceName}</option>
                        `,
        )}
                    </select>
                  `
        : nothing}
              ${headerActionGroups.map(
        ({ group, items }) => html`
                    <div
                      class=${actionGroupClass}
                      data-group=${group}
                      title=${t(`actions.groups.${group}`)}
                    >
                      ${items.map((item) => renderHeaderAction(item))}
                    </div>
                  `,
      )}
            </div>
          </div>

          <div class="router-row">
            <div class="router-left">
              <span class="router-label">
                ${entryId && localUrl
        ? html`
                      ${endpointLabel}:
                      <a
                        class="router-link"
                        href=${localUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title=${routerInfoText || localUrl}
                        @click=${() => this._hapticTap()}
                      >
                        ${localUrl}
                      </a>
                    `
        : routerLabel}
              </span>
            </div>
            <div class="router-right">
              ${publicIp ? html`<span class="router-public">${publicIp}</span>` : ""}
            </div>
          </div>

          <div class="controls">
            <div class="search">
              <input
                type="search"
                placeholder=${t("card.searchPlaceholder")}
                .value=${this._filter}
                @input=${this._filterChanged}
              />
            </div>
            <div class="control-actions">
              <span class="chip">${t("card.devicesCount", { count: filtered.length })}</span>
              ${stats.cpu
        ? html`
                    <span
                      class="chip stat"
                      title=${t("card.cpuUsage", { value: stats.cpu })}
                    >
                      <ha-icon icon="mdi:cpu-64-bit"></ha-icon>${stats.cpu}
                    </span>
                  `
        : ""}
              ${stats.mem
        ? html`
                    <span
                      class="chip stat"
                      title=${t("card.memUsage", { value: stats.mem })}
                    >
                      <ha-icon icon="mdi:memory"></ha-icon>${stats.mem}
                    </span>
                  `
        : ""}
              ${this._renderUpnpChips(upnpStats)}
              ${selectedRouterDeviceId || routerEntityId
        ? html`
                    <button
                      class="icon-button"
                      title=${routerActionTooltip}
                      @click=${() => {
            if (selectedRouterDeviceId) {
              this._openDevicePage(selectedRouterDeviceId);
            } else if (routerEntityId) {
              this._showMoreInfo(routerEntityId);
            }
          }}
                    >
                      <ha-icon icon="mdi:router-wireless"></ha-icon>
                    </button>
                  `
        : ""}
            </div>
          </div>
        </div>

        <div class="filter-row ${hideFilterSection || !showAnyFilterGroup ? "hidden" : ""}">
          ${showBandFilterGroup
        ? html`
                <div class="filter-group">
                  <button
                    class="filter-button ${activeBandFilter === "all" ? "active" : ""}"
                    data-group="band"
                    data-value="all"
                    @click=${this._filterButtonClick}
                  >
                    ${t("filters.all")}
                  </button>
                  ${bandFilterOptions.includes("2g")
            ? html`
                        <button
                          class="filter-button ${activeBandFilter === "2g" ? "active" : ""}"
                          data-group="band"
                          data-value="2g"
                          @click=${this._filterButtonClick}
                        >
                          ${t("filters.band2")}
                        </button>
                      `
            : ""}
                  ${bandFilterOptions.includes("5g")
            ? html`
                        <button
                          class="filter-button ${activeBandFilter === "5g" ? "active" : ""}"
                          data-group="band"
                          data-value="5g"
                          @click=${this._filterButtonClick}
                        >
                          ${t("filters.band5")}
                        </button>
                      `
            : ""}
                  ${bandFilterOptions.includes("6g")
            ? html`
                        <button
                          class="filter-button ${activeBandFilter === "6g" ? "active" : ""}"
                          data-group="band"
                          data-value="6g"
                          @click=${this._filterButtonClick}
                        >
                          ${t("filters.band6")}
                        </button>
                      `
            : ""}
                </div>
              `
        : ""}

          ${showConnectionFilterGroup
        ? html`
                <div class="filter-group">
                  <button
                    class="filter-button ${activeConnectionFilter === "all" ? "active" : ""}"
                    data-group="connection"
                    data-value="all"
                    @click=${this._filterButtonClick}
                  >
                    ${t("filters.all")}
                  </button>
                  ${connectionFilterOptions.includes("wifi")
            ? html`
                        <button
                          class="filter-button icon ${activeConnectionFilter === "wifi" ? "active" : ""}"
                          data-group="connection"
                          data-value="wifi"
                          title=${t("filters.wifi")}
                          @click=${this._filterButtonClick}
                        >
                          <ha-icon icon="mdi:wifi"></ha-icon>
                        </button>
                      `
            : ""}
                  ${connectionFilterOptions.includes("wired")
            ? html`
                        <button
                          class="filter-button icon ${activeConnectionFilter === "wired" ? "active" : ""}"
                          data-group="connection"
                          data-value="wired"
                          title=${t("filters.wired")}
                          @click=${this._filterButtonClick}
                        >
                          <ha-icon icon="mdi:lan"></ha-icon>
                        </button>
                      `
            : ""}
                  ${connectionFilterOptions.includes("iot")
            ? html`
                        <button
                          class="filter-button icon ${activeConnectionFilter === "iot" ? "active" : ""}"
                          data-group="connection"
                          data-value="iot"
                          title=${t("filters.iot")}
                          @click=${this._filterButtonClick}
                        >
                          <ha-icon icon="mdi:chip"></ha-icon>
                        </button>
                      `
            : ""}
                  ${connectionFilterOptions.includes("guest")
            ? html`
                        <button
                          class="filter-button icon ${activeConnectionFilter === "guest" ? "active" : ""}"
                          data-group="connection"
                          data-value="guest"
                          title=${t("filters.guest")}
                          @click=${this._filterButtonClick}
                        >
                          <ha-icon icon="mdi:account-key"></ha-icon>
                        </button>
                      `
            : ""}
                </div>
              `
        : ""}

          ${showStatusFilterGroup
        ? html`
                <div class="filter-group">
                  <button
                    class="filter-button ${activeStatusFilter === "all" ? "active" : ""}"
                    data-group="status"
                    data-value="all"
                    @click=${this._filterButtonClick}
                  >
                    ${t("filters.all")}
                  </button>
                  ${statusFilterOptions.includes("online")
            ? html`
                        <button
                          class="filter-button ${activeStatusFilter === "online" ? "active" : ""}"
                          data-group="status"
                          data-value="online"
                          @click=${this._filterButtonClick}
                        >
                          ${t("filters.online")}
                        </button>
                      `
            : ""}
                  ${statusFilterOptions.includes("offline")
            ? html`
                        <button
                          class="filter-button ${activeStatusFilter === "offline" ? "active" : ""}"
                          data-group="status"
                          data-value="offline"
                          @click=${this._filterButtonClick}
                        >
                          ${t("filters.offline")}
                        </button>
                      `
            : ""}
                </div>
              `
        : ""}
          <span class="chip compact">${t("card.onlineCount", { online: onlineCount, total: rows.length })}</span>
        </div>

        ${showOmadaClientLimitNotice
        ? html`<div class="notice">${t("card.omadaClientLimitNotice")}</div>`
        : nothing}
        ${disabledTrackerCount > 0
        ? html`<div class="notice">
            ${t("card.disabledTrackersNotice", { count: disabledTrackerCount })}
          </div>`
        : nothing}
        ${this._error
        ? html`<div class="empty">${this._error}</div>`
        : !entryId
          ? html`<div class="empty">${t("card.selectRouter")}</div>`
          : sorted.length === 0
            ? html`
                <div class="empty">
                  ${t("card.noDevices")}
                  ${showNoTrackersHint
                ? html`<div class="empty-hint">${t("card.noTrackersHint")}</div>`
                : nothing}
                </div>
              `
            : html`
                  <div
                    class="table-wrapper ${this._tableScrolledLeft
                ? "table-wrapper--scrolled-left"
                : ""} ${this._tableScrolledRight ? "table-wrapper--scrolled-right" : ""}"
                    @scroll=${this._handleTableScroll}
                  >
                    <table>
                      <thead>
                        <tr>
                          ${fallbackColumnsWithLayout.map(({ col, fixed, name, max_width: maxWidth }) => {
              const index = activeSorts.findIndex((sort) => sort.key === col.key);
              const direction = index >= 0 ? activeSorts[index].direction : null;
              const displayColumnLabel = name?.trim().length ? name.trim() : col.label;
              const columnStyle = buildColumnMaxWidthStyle(maxWidth, fixed);
              const applyEllipsis = Boolean(fixed || (maxWidth && col.key === "name"));
              const thClasses = [
                col.key === "actions" ? "actions-cell" : "",
                fixed === "start" ? "sticky-start" : "",
                fixed === "end" ? "sticky-end" : "",
                fixed === "start" && col.key === lastStickyStartKey ? "sticky-start-edge" : "",
                fixed === "end" && col.key === firstStickyEndKey ? "sticky-end-edge" : "",
                applyEllipsis ? "column-ellipsis" : "",
              ]
                .filter((value) => value.length > 0)
                .join(" ");
              return html`
                              <th class=${thClasses} data-col-key=${col.key} style=${columnStyle}>
                                <button
                                  class="sort-button"
                                  aria-sort=${direction ? (direction === "asc" ? "ascending" : "descending") : "none"}
                                  @click=${(ev: MouseEvent) => this._toggleSort(ev, col.key)}
                                >
                                  <span>${displayColumnLabel}</span>
                                  ${direction
                  ? html`
                                        <span class="sort-indicator ${direction}">
                                          ${direction === "asc" ? "▲" : "▼"}
                                        </span>
                                        ${activeSorts.length > 1
                      ? html`<span class="sort-order">${index + 1}</span>`
                      : ""}
                                      `
                  : ""}
                                </button>
                              </th>
                            `;
            })}
                        </tr>
                      </thead>
                      <tbody>
                        ${sorted.map(
              (row) => {
                const isOffline = !row.isOnline;
                const nameClickable = this._isNameClickable(row, entryDomain);
                // A client tracker has no device of its own on Home Assistant 2026.11 (unless
                // tracker_as_device is on): the icon opens the device of the integration that
                // declares the same MAC. Mesh nodes keep the router's own device.
                const linkedIntegration = this._integrationTitle(row.linkedIntegration);
                const linkedDeviceLabel = row.linkedDeviceId || row.linkedIconDeviceId
                  ? linkedIntegration
                    ? `${row.linkedDeviceName} (${linkedIntegration})`
                    : `${row.linkedDeviceName}`
                  : "";
                const nameDeviceId = this._nameDeviceIconId(row, entryDomain);
                const deviceTooltipLabel = t("actions.goToDevice", {
                  name: row.linkedIconDeviceId ? linkedDeviceLabel : row.name,
                });
                const cells: Record<string, unknown> = {
                  name: nameClickable
                    ? html`
                        <span class="name-cell">
                          <button
                            class="link"
                            @click=${(ev: MouseEvent) => this._handleNameClick(ev, row, entryDomain)}
                          >
                            ${row.name}
                          </button>
                          ${nameDeviceId
                        ? html`
                                <button
                                  class="name-device-link"
                                  title=${deviceTooltipLabel}
                                  @click=${(ev: MouseEvent) => {
                            ev.preventDefault();
                            ev.stopPropagation();
                            this._openDevicePage(nameDeviceId as string);
                          }}
                                >
                                  <ha-icon icon="mdi:router-wireless"></ha-icon>
                                </button>
                              `
                        : nothing}
                        </span>
                      `
                    : html`<span class="name-text">${row.name}</span>`,
                  status: html`
                                <span class="status">
                                  <span class="status-dot" style=${`background:${row.statusColor}`}></span>
                                  ${row.isOnline ? t("status.online") : t("status.offline")}
                                </span>
                              `,
                  connection: localizeLabel(this.hass, row.connection),
                  band: isOffline
                    ? "—"
                    : row.connectionType === "wired"
                      ? html`
                                      <span class="band-pill band-wired">
                                        <ha-icon class="band-icon" icon="mdi:lan"></ha-icon>
                                        <span class="band-label">LAN</span>
                                      </span>
                                    `
                      : row.band === "—"
                        ? row.connectionType === "wifi"
                          ? html`
                                      <span class="band-pill band-wifi">
                                        <ha-icon class="band-icon" icon="mdi:wifi"></ha-icon>
                                      </span>
                                    `
                          : "—"
                        : html`
                                      <span class="band-pill band-${row.bandType}">
                                        <ha-icon class="band-icon" icon="mdi:wifi"></ha-icon>
                                        <span class="band-label">
                                          ${row.bandType === "2g"
                            ? "2.4G"
                            : row.bandType === "5g"
                              ? "5G"
                              : row.bandType === "6g"
                                ? "6G"
                                : row.band}
                                        </span>
                                      </span>
                                    `,
                  apName: row.apIsMainNode
                    ? html`
                        <span class="ap-cell">
                          <ha-icon
                            class="ap-main-badge"
                            icon="mdi:router-wireless"
                            title=${t("card.mainRouterBadge")}
                          ></ha-icon>
                          ${row.apName === "—" ? t("card.mainRouterBadge") : row.apName}
                        </span>
                      `
                    : row.apName,
                  ip: row.ip,
                  mac: row.mac,
                  hostname: row.hostname,
                  packetsSent: row.packetsSent,
                  packetsReceived: row.packetsReceived,
                  up: isOffline
                    ? "—"
                    : renderSpeedCell(
                      row.upSpeedValue,
                      row.upSpeed,
                      upSpeedScale.max,
                      colorizeUpDown,
                    ),
                  down: isOffline
                    ? "—"
                    : renderSpeedCell(
                      row.downSpeedValue,
                      row.downSpeed,
                      downSpeedScale.max,
                      colorizeUpDown,
                    ),
                  tx: isOffline
                    ? "—"
                    : colorizeRates
                      ? html`
                                      <span class="rate ${txrxRateClass(row.txRateValue)}">
                                        ${row.txRate}
                                      </span>
                                    `
                      : row.txRate,
                  rx: isOffline
                    ? "—"
                    : colorizeRates
                      ? html`
                                      <span class="rate ${txrxRateClass(row.rxRateValue)}">
                                        ${row.rxRate}
                                      </span>
                                    `
                      : row.rxRate,
                  online: row.onlineTime,
                  lastSeen: row.lastSeen,
                  downloaded: row.downloaded,
                  uploaded: row.uploaded,
                  traffic: row.trafficUsage,
                  channel: isOffline ? "—" : row.channel,
                  wifiMode: isOffline ? "—" : row.wifiMode,
                  deviceType: localizeLabel(this.hass, row.deviceType),
                  deviceModel: row.deviceModel ?? "—",
                  deviceFirmware: row.firmwareLatest
                    ? html`
                        <span class="firmware-cell">
                          ${row.deviceFirmware ?? "—"}
                          <ha-icon
                            class="firmware-update-badge"
                            icon="mdi:update"
                            title=${t("card.firmwareUpdateAvailable", { version: row.firmwareLatest })}
                          ></ha-icon>
                        </span>
                      `
                    : row.deviceFirmware ?? "—",
                  deviceStatus: localizeLabel(this.hass, row.deviceStatus),
                  ssid: row.ssid,
                  connectedTo: row.connectedTo,
                  vendor: row.vendor,
                  linkedDevice: row.linkedDeviceId
                    ? html`
                        <span class="linked-device-cell">
                          <button
                            class="link"
                            title=${t("actions.goToDevice", { name: linkedDeviceLabel })}
                            @click=${(ev: MouseEvent) => {
                              ev.preventDefault();
                              ev.stopPropagation();
                              this._openDevicePage(row.linkedDeviceId as string);
                            }}
                          >
                            ${row.linkedDeviceName}
                          </button>
                          ${linkedIntegration
                            ? html`<span class="linked-device-integration"
                                >${linkedIntegration}</span
                              >`
                            : nothing}
                        </span>
                      `
                    : "—",
                  clients: row.clientCount,
                  cpu: row.cpu,
                  memory: row.memory,
                  uplink: row.uplink,
                  signalStrength:
                    isOffline || row.signalStrengthValue === null
                      ? "—"
                      : html`
                          <span class="signal signal-strength">
                            <span class="signal-strength-bar">
                              <span
                                class="signal-strength-fill"
                                style=${`width:${Math.max(0, Math.min(100, row.signalStrengthValue))}%;background:${row.signalStrengthColor}`}
                              ></span>
                            </span>
                            ${row.signalStrength}
                          </span>
                        `,
                  actions: (() => {
                    const actions: ActionItem[] = [
                      ...(row.deviceId ? rowActionsByDevice.get(row.deviceId) ?? [] : []),
                      ...(serviceRowActionsByEntity.get(row.entity_id) ?? []),
                    ];
                    if (actions.length === 0) return "—";
                    return html`
                      <span class="row-actions">
                        ${actions.map((action) => {
                          const hold = this._holdStates[action.entity_id] ?? {
                            progress: 0,
                            completed: false,
                          };
                          return html`
                            <button
                              class="icon-toggle row-action ${rowActionRenderMode === "icon_name"
                                ? "with-label"
                                : rowActionRenderMode === "name"
                                  ? "name-only"
                                  : ""} ${hold.progress > 0
                                ? "holding"
                                : ""} ${hold.completed ? "completed" : ""}"
                              data-role=${action.role ?? "toggle"}
                              data-state=${action.isOn ? "on" : "off"}
                              title=${action.requiresHold
                                ? t("actions.holdWithLabel", {
                                  seconds: holdSeconds,
                                  label: action.label,
                                })
                                : action.label}
                              style=${`--hold-progress:${hold.progress}`}
                              ?disabled=${!action.available}
                              @pointerdown=${(ev: PointerEvent) => this._startHold(ev, action)}
                              @pointerup=${(ev: PointerEvent) => this._cancelHold(ev, action)}
                              @pointerleave=${(ev: PointerEvent) => this._cancelHold(ev, action)}
                              @pointercancel=${(ev: PointerEvent) => this._cancelHold(ev, action)}
                              @click=${(ev: MouseEvent) => {
                                if (ev.shiftKey) {
                                  this._showMoreInfo(action.entity_id);
                                  return;
                                }
                                if (action.requiresHold) {
                                  ev.preventDefault();
                                  return;
                                }
                                this._invokeAction(action);
                              }}
                            >
                              ${this._renderActionButtonContent(action, rowActionRenderMode)}
                            </button>
                          `;
                        })}
                      </span>
                    `;
                  })(),
                  signal: isOffline || row.connectionType === "wired"
                    ? "—"
                    : row.signalValue === null && row.meshSignalLevel !== null
                      ? html`
                          <span
                            class="signal-level"
                            title=${t("card.meshSignalLevel", { level: row.meshSignalLevel })}
                          >
                            ${this._renderMeshSignalBars(row.meshSignalLevel, row.meshSignalMax)}
                          </span>
                        `
                      : html`
                                    <span class="signal">
                                      <span class="signal-dot" style=${`background:${row.signalColor}`}></span>
                                      ${row.signal}
                                    </span>
                                  `,
                  snr: isOffline || row.connectionType === "wired" ? "—" : row.snr,
                  powerSave: localizeLabel(this.hass, row.powerSave),
                };
                return html`
                              <tr>
                                ${fallbackColumnsWithLayout.map(
                  ({ col, fixed, max_width: maxWidth }) => {
                    const shiftEntityClickable = this._isShiftEntityCellClickable(
                      entryDomain,
                      col.key,
                      row,
                      entryId,
                    );
                    const columnStyle = buildColumnMaxWidthStyle(maxWidth, fixed);
                    const applyEllipsis = Boolean(fixed || maxWidth);
                    const applyEllipsisContainer = Boolean(fixed || maxWidth);
                    const tdClasses = [
                      col.key === "actions" ? "actions-cell" : "",
                      fixed === "start" ? "sticky-start" : "",
                      fixed === "end" ? "sticky-end" : "",
                      fixed === "start" && col.key === lastStickyStartKey
                        ? "sticky-start-edge"
                        : "",
                      fixed === "end" && col.key === firstStickyEndKey ? "sticky-end-edge" : "",
                      applyEllipsisContainer ? "cell-ellipsis" : "",
                      shiftEntityClickable ? "shift-entity-clickable" : "",
                    ]
                      .filter((item) => item.length > 0)
                      .join(" ");
                    const cellContentClass = applyEllipsis
                      ? "cell-content cell-content-ellipsis"
                      : "cell-content";
                    return html`
                      <td
                        class=${tdClasses}
                        data-col-key=${col.key}
                        style=${columnStyle}
                        @click=${(ev: MouseEvent) =>
                          shiftEntityClickable
                            ? this._handleShiftEntityCellClick(ev, row, col.key, entryId)
                            : undefined}
                      >
                        <span class=${cellContentClass}>${cells[col.key]}</span>
                      </td>
                    `;
                  },
                )}
                              </tr>
                            `;
              },
            )}
                      </tbody>
                    </table>
                  </div>
                `}
        ${this._speedTooltip
        ? html`
              <span
                class="speed-tooltip speed-tooltip--portal ${this._speedTooltip.visible
            ? "speed-tooltip--visible"
            : ""}"
                role="tooltip"
                style=${`left:${this._speedTooltip.x}px; top:${this._speedTooltip.y}px;`}
              >
                <span class="speed-tooltip-bar-track">
                  <span
                    class="speed-tooltip-bar-fill"
                    style=${`--fill:${this._speedTooltip.percent}%`}
                  ></span>
                </span>
                <span class="speed-tooltip-line">
                  ${t("card.speedTooltipUsage", { value: this._speedTooltip.percent })}
                </span>
                <span class="speed-tooltip-line">
                  ${t("card.speedTooltipTransfer", { value: this._speedTooltip.transfer })}
                </span>
                <span class="speed-tooltip-line">
                  ${t("card.speedTooltipMbps", {
              value: this._speedTooltip.mbps,
              max: this._speedTooltip.max,
            })}
                </span>
              </span>
            `
        : nothing}
      </ha-card>
    `;
  }

  static getStubConfig() {
    return {
      type: "custom:tplink-router-card",
      header_action_groups: [...DEFAULT_HEADER_ACTION_GROUPS],
    };
  }

  getGridOptions() {
    return {
      columns: "full",
    } as const;
  }

  static getConfigForm() {
    const getHass = () =>
      (document.querySelector("home-assistant") as { hass?: HomeAssistant } | null)?.hass;
    const t = (key: string) => localize(getHass(), key);
    const columnOptions = ["name", ...ALL_COLUMN_KEYS].map((value) => ({
      value,
      label: t(`columns.${value}`),
    }));
    const defaultBandOptions = [
      { value: DEFAULT_FILTER_UNSET, label: t("editor.defaultFilterUnset") },
      { value: "all", label: t("filters.all") },
      { value: "2g", label: t("filters.band2") },
      { value: "5g", label: t("filters.band5") },
      { value: "6g", label: t("filters.band6") },
    ];
    const defaultConnectionOptions = [
      { value: DEFAULT_FILTER_UNSET, label: t("editor.defaultFilterUnset") },
      { value: "all", label: t("filters.all") },
      { value: "wifi", label: t("filters.wifi") },
      { value: "wired", label: t("filters.wired") },
      { value: "iot", label: t("filters.iot") },
      { value: "guest", label: t("filters.guest") },
    ];
    const defaultStatusOptions = [
      { value: DEFAULT_FILTER_UNSET, label: t("editor.defaultFilterUnset") },
      { value: "all", label: t("filters.all") },
      { value: "online", label: t("filters.online") },
      { value: "offline", label: t("filters.offline") },
    ];
    const actionRenderOptions = [
      { value: "icon", label: t("editor.actionRenderIcon") },
      { value: "name", label: t("editor.actionRenderName") },
      { value: "icon_name", label: t("editor.actionRenderIconAndName") },
    ];
    const headerActionGroupOptions = [
      ...HEADER_ACTION_GROUPS.map((group) => ({
        value: group,
        label: t(`actions.groups.${group}`),
      })),
      { value: "none", label: t("actions.groups.none") },
    ];
    const fixedColumnOptions = [
      { value: COLUMN_FIXED_NONE, label: t("editor.columnFixedNone") },
      { value: "start", label: t("editor.columnFixedStart") },
      { value: "end", label: t("editor.columnFixedEnd") },
    ];
    return {
      schema: [
        { name: "title", selector: { text: {} } },
        {
          name: "entry_id",
          selector: { config_entry: {} },
        },
        {
          name: "speed_unit",
          selector: {
            select: {
              mode: "dropdown",
              options: [
                { value: "MBps", label: t("editor.speedMBps") },
                { value: "Mbps", label: t("editor.speedMbps") },
              ],
            },
          },
        },
        { name: "txrx_color", selector: { boolean: {} } },
        { name: "updown_color", selector: { boolean: {} } },
        { name: "show_hidden_entities", selector: { boolean: {} } },
        { name: "linked_client_icons_only", selector: { boolean: {} } },
        { name: "resolve_access_point_clients", selector: { boolean: {} } },
        { name: "show_upnp_stats", selector: { boolean: {} } },
        {
          name: "header_action_render",
          selector: {
            select: {
              mode: "dropdown",
              options: actionRenderOptions,
            },
          },
        },
        {
          name: "row_action_render",
          selector: {
            select: {
              mode: "dropdown",
              options: actionRenderOptions,
            },
          },
        },
        {
          name: "header_action_groups",
          selector: {
            select: {
              mode: "list",
              multiple: true,
              options: headerActionGroupOptions,
            },
          },
        },
        { name: "shift_click_underline", selector: { boolean: {} } },
        { name: "hide_header", selector: { boolean: {} } },
        { name: "hide_filter_section", selector: { boolean: {} } },
        {
          name: "default_filter_band",
          selector: {
            select: {
              mode: "dropdown",
              options: defaultBandOptions,
            },
          },
        },
        {
          name: "default_filter_connection",
          selector: {
            select: {
              mode: "dropdown",
              options: defaultConnectionOptions,
            },
          },
        },
        {
          name: "default_filter_status",
          selector: {
            select: {
              mode: "dropdown",
              options: defaultStatusOptions,
            },
          },
        },
        {
          name: "upload_speed_color_max",
          selector: {
            number: {
              mode: "box",
              min: 0,
              max: 10000,
              step: 10,
            },
          },
        },
        {
          name: "download_speed_color_max",
          selector: {
            number: {
              mode: "box",
              min: 0,
              max: 10000,
              step: 10,
            },
          },
        },
        {
          name: "default_sort",
          type: "expandable",
          schema: [
            {
              name: "key",
              selector: {
                select: {
                  mode: "dropdown",
                  options: [
                    { value: "none", label: t("editor.defaultSortNone") },
                    ...columnOptions,
                  ],
                },
              },
            },
            {
              name: "direction",
              selector: {
                select: {
                  mode: "dropdown",
                  options: [
                    { value: "asc", label: t("editor.defaultSortAscending") },
                    { value: "desc", label: t("editor.defaultSortDescending") },
                  ],
                },
              },
            },
          ],
        },
        {
          name: "column_layout",
          selector: {
            object: {
              multiple: true,
              label_field: "key",
              fields: {
                key: {
                  required: true,
                  label: t("editor.columnLayoutKey"),
                  selector: {
                    select: {
                      mode: "dropdown",
                      sort: false,
                      options: columnOptions,
                    },
                  },
                },
                fixed: {
                  required: false,
                  default: COLUMN_FIXED_NONE,
                  label: t("editor.columnLayoutFixedOptional"),
                  selector: {
                    select: {
                      mode: "dropdown",
                      options: fixedColumnOptions,
                    },
                  },
                },
                name: {
                  required: false,
                  label: t("editor.columnLayoutNameOptional"),
                  selector: { text: {} },
                },
                max_width: {
                  required: false,
                  label: t("editor.columnLayoutMaxWidthOptional"),
                  description: t("editor.columnLayoutMaxWidthHelp"),
                  selector: { text: {} },
                },
              },
            },
          },
        },
      ],
      computeLabel: (schema: { name?: string }) => {
        switch (schema.name) {
          case "title":
            return t("editor.title");
          case "entry_id":
            return t("editor.router");
          case "speed_unit":
            return t("editor.speedUnit");
          case "txrx_color":
            return t("editor.txrxColor");
          case "updown_color":
            return t("editor.updownColor");
          case "show_hidden_entities":
            return t("editor.showHiddenEntities");
          case "linked_client_icons_only":
            return t("editor.linkedClientIconsOnly");
          case "resolve_access_point_clients":
            return t("editor.resolveAccessPointClients");
          case "show_upnp_stats":
            return t("editor.showUpnpStats");
          case "header_action_render":
            return t("editor.headerActionRender");
          case "row_action_render":
            return t("editor.rowActionRender");
          case "header_action_groups":
            return t("editor.headerActionGroups");
          case "shift_click_underline":
            return t("editor.shiftClickUnderline");
          case "hide_header":
            return t("editor.hideHeader");
          case "hide_filter_section":
            return t("editor.hideFilterSection");
          case "default_filter_band":
            return t("editor.defaultFilterBand");
          case "default_filter_connection":
            return t("editor.defaultFilterConnection");
          case "default_filter_status":
            return t("editor.defaultFilterStatus");
          case "upload_speed_color_max":
            return t("editor.uploadSpeedColorMax");
          case "download_speed_color_max":
            return t("editor.downloadSpeedColorMax");
          case "default_sort":
            return t("editor.defaultSort");
          case "key":
            return t("editor.defaultSortColumn");
          case "direction":
            return t("editor.defaultSortDirection");
          case "column_layout":
            return t("editor.columnLayout");
          default:
            return schema.name ?? "";
        }
      },
      computeHelper: (schema: { name?: string }) => {
        if (schema.name === "default_sort") {
          return t("editor.defaultSortHelp");
        }
        if (schema.name === "column_layout") {
          return t("editor.columnLayoutHelp");
        }
        if (schema.name === "txrx_color") {
          return t("editor.txrxColorHelp");
        }
        if (schema.name === "updown_color") {
          return t("editor.updownColorHelp");
        }
        if (schema.name === "linked_client_icons_only") {
          return t("editor.linkedClientIconsOnlyHelp");
        }
        if (schema.name === "resolve_access_point_clients") {
          return t("editor.resolveAccessPointClientsHelp");
        }
        if (schema.name === "show_upnp_stats") {
          return t("editor.showUpnpStatsHelp");
        }
        if (schema.name === "show_hidden_entities") {
          return t("editor.showHiddenEntitiesHelp");
        }
        if (schema.name === "header_action_render" || schema.name === "row_action_render") {
          return t("editor.actionRenderHelp");
        }
        if (schema.name === "header_action_groups") {
          return t("editor.headerActionGroupsHelp");
        }
        if (schema.name === "shift_click_underline") {
          return t("editor.shiftClickUnderlineHelp");
        }
        if (schema.name === "hide_header") {
          return t("editor.hideHeaderHelp");
        }
        if (schema.name === "hide_filter_section") {
          return t("editor.hideFilterSectionHelp");
        }
        if (
          schema.name === "default_filter_band" ||
          schema.name === "default_filter_connection" ||
          schema.name === "default_filter_status"
        ) {
          return t("editor.defaultFilterHelp");
        }
        if (
          schema.name === "upload_speed_color_max" ||
          schema.name === "download_speed_color_max"
        ) {
          return t("editor.speedColorHelp");
        }
        if (schema.name === "entry_id") {
          return t("editor.routerHelp");
        }
        return "";
      },
    };
  }
}

if (!customElements.get("tplink-router-card")) {
  customElements.define("tplink-router-card", TplinkRouterCard);
}
