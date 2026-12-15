export interface HassEntity {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown> & {
    friendly_name?: string;
  };
}

export interface HomeAssistant {
  states: Record<string, HassEntity>;
  callWS: <T>(msg: Record<string, unknown>) => Promise<T>;
  callApi?: <T>(method: string, path: string, parameters?: Record<string, unknown>) => Promise<T>;
  callService?: (domain: string, service: string, data: Record<string, unknown>) => Promise<void>;
  language?: string;
  locale?: { language: string };
  localize?: (key: string, ...args: unknown[]) => string;
}

export interface TplinkRouterCardConfig {
  type: string;
  entity_id?: string;
  entry_id?: string;
  title?: string;
  speed_unit?: "MBps" | "Mbps";
  txrx_color?: boolean;
  updown_color?: boolean;
  hide_header?: boolean;
  hide_filter_section?: boolean;
  shift_click_underline?: boolean;
  show_hidden_entities?: boolean;
  linked_client_icons_only?: boolean;
  // Show a router client that an access point reports as wireless with that access point's network and band. Opt-in (default off).
  resolve_access_point_clients?: boolean;
  // Show the router's WAN status, speeds and uptime from the UPnP/IGD integration of the same router (matched by MAC). Opt-in (default off).
  show_upnp_stats?: boolean;
  header_action_render?: "icon" | "name" | "icon_name";
  row_action_render?: "icon" | "name" | "icon_name";
  header_action_groups?: string[];
  default_filters?: {
    band?: "all" | "2g" | "5g" | "6g";
    connection?: "all" | "wifi" | "wired" | "iot" | "guest";
    status?: "all" | "online" | "offline";
  };
  default_filter_band?: "all" | "2g" | "5g" | "6g" | "" | "__saved__";
  default_filter_connection?: "all" | "wifi" | "wired" | "iot" | "guest" | "" | "__saved__";
  default_filter_status?: "all" | "online" | "offline" | "" | "__saved__";
  upload_speed_color_max?: number;
  download_speed_color_max?: number;
  default_sort?: { key: string; direction?: "asc" | "desc" };
  columns?: string[];
  column_layout?: Array<{
    key: string;
    fixed?: "start" | "end";
    name?: string;
    max_width?: string | number;
    maxWidth?: string | number;
  }>;
}

export interface ConfigEntry {
  entry_id: string;
  domain: string;
  title: string;
}

export interface EntityRegistryEntry {
  entity_id: string;
  platform: string;
  config_entry_id?: string;
  device_id?: string;
  hidden_by?: string | null;
  disabled_by?: string | null;
  options?: Record<string, unknown>;
  translation_key?: string | null;
}

export interface DeviceRegistryEntry {
  id: string;
  name?: string;
  name_by_user?: string;
  configuration_url?: string;
  identifiers?: Array<[string, string]>;
  manufacturer?: string;
  model?: string;
  sw_version?: string;
  hw_version?: string;
  connections?: Array<[string, string]>;
  via_device_id?: string | null;
  // Home Assistant 2026.10+ publishes a single `config_entry_id`; `config_entries` is kept.
  config_entries?: string[];
  config_entry_id?: string | null;
  primary_config_entry?: string | null;
  disabled_by?: string | null;
}
