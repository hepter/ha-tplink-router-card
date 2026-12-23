# Changelog

## Unreleased

### Added

- `tplink_router` / `tplink_deco` (#25): set `show_upnp_stats: true` to show the router's internet status, download and upload speed and WAN uptime from the UPnP/IGD integration of the same router (matched by MAC only, a Deco's MAC also from its `tplink_deco` identifier, and the main Deco when the selected device is a satellite; with no single match nothing is shown). Uptime is shown as a duration. Off by default; it can be switched on in the visual editor.
- `tplink_router` / `tplink_deco` (#29): `resolve_access_point_clients` also takes the network, band and access point from a Wi-Fi client of a `tplink_deco` entry or of a second `tplink_router` entry. Omada stays first, and a MAC is ambiguous only among trackers of the same group.

### Fixed

- `resolve_access_point_clients`: an access point tracker whose `ssid` is `unknown` (or empty) no longer counts as a Wi-Fi network; the connection then shows `Wi-Fi`.

## 0.7.1

### Added

- `tplink_router` (integration v2.53.0+, #30): the optional `channel` column shows the router radio channel of Wi-Fi clients.
- `tplink_router` / `tplink_deco` (#22): with `resolve_access_point_clients: true`, access point clients also show their RSSI (`signal`), `snr` and signal quality (`signalStrength`), read from the access point tracker or the client's sensors. `snr` and `signalStrength` are optional columns.

### Fixed

- #28: `tplink_router` 2.51.0 to 2.52.1 registered Wi-Fi clients with a `tplink_router` device identifier, which can remain after an update, and the card treated those clients as router hardware: the name icon opened the router-side device, `linkedDevice` stayed empty and `resolve_access_point_clients` left access point clients as `Wired`.
- Omada: a client with `snr` in its name showed its RSSI in the `snr` column.

## 0.7.0

### Added

- `tplink_router` EasyMesh node trackers (integration v2.41.0+, #16): node rows show the node they uplink through in `apName` (main router badge when the parent is the main router), the backhaul signal level as bars in `signal` (out of 3 behind a BE main router, out of 5 otherwise, coloured from bad to excellent across the scale, unfilled bars faded), `Wired` for a cabled backhaul, and opt-in `deviceType` (`Main Router` / `Satellite`), `deviceModel` and `clients` columns.
- `mlo` header action group (hidden by default) for the `tplink_router` WIFI MLO switches; the `tplink_router` E-WAN connect switch joins the hidden `wan` group.
- `tplink_deco`: the `Refresh Deco status` button (integration v3.12.0+) is offered in the `scanning` group.
- Notice with the number of `device_tracker` entities the integration disabled in the selected entry (Home Assistant 2026.11+ creates new trackers disabled for several integrations).
- `tplink_omada`: the controller device (Home Assistant 2026.10+) is shown as a `Controller` row.
- `omada_open_api` 1.12 auto-discovered trackers: RSSI, SNR and signal quality attributes are read, and `connectedTo` falls back to the client's parent device.
- Action icons fall back to role and name based icons when an integration publishes no `icon` attribute.
- `tplink_router` / `tplink_deco` (#18): the optional `linkedDevice` column opens the Home Assistant device that another integration registers for a client's MAC. The column stays empty on router and mesh node rows.
- `tplink_router` / `tplink_deco` (#20): set `resolve_access_point_clients: true` to show the wireless network, band and access point for a wired client with a unique MAC match in Omada. Off by default; an unreported AP name stays blank (`—`).
- Card editor: `resolve_access_point_clients` can be switched on in the visual editor.
- `tplink_router`: set `linked_client_icons_only: true` to hide the name-column icon on clients without a matching device from another integration. Router and mesh node icons are unaffected. The option is off by default.
- `default_sort` (#24): choose the initial sort column and direction per card in the visual editor or YAML.
- Virtual lab: the BE230 mock serves the EasyMesh node list in the `tplinkrouterc6u` 5.37 shape (main router, wireless satellite, cabled two-hop satellite, disconnected satellite) and can run next to the `lab` profile on another port; the Omada mock serves the controller status and update info required by core `tplink_omada` on Home Assistant 2026.10+ and accepts form-encoded Open API token refreshes.

### Fixed

- `updown_color`: idle upload / download cells (`0`) are muted and the lowest traffic band uses the primary text color; an idle cell used to stand out more than a client with low traffic, which was colored slate gray.
- `tplink_router`: on Home Assistant 2026.11 client rows lost the device icon next to their name. Home Assistant no longer attaches a router tracker to the device of another integration that declares the same MAC, and a `tplink_router` client tracker has no device of its own unless `tracker_as_device` is on. tplink_router 2.47 then gave every client a device of its own, described by the MAC alone, so the icon came back but opened that router-side device. The icon now opens the device of the integration that declares the client's MAC, found in the device registry, and its tooltip names the device and the integration; the router and mesh nodes, whose device carries a tplink_router identifier, keep their own device.
- `tplink_router` mesh nodes with a cabled backhaul (`connection_type: wire`) were counted as WiFi.
- `tplink_router` WIFI MLO switches showed up in the WiFi group with the same icon and band badge as the regular WiFi switches.
- Omada client groups whose tracker is disabled produced a row with a state guessed from the block switch. Access points, switches, gateways and controllers keep their sensor-based row.
- The card reloads the device registry when entities of the selected entry point to a device it has not loaded yet.
- `omada`: the controller device (WLAN optimization and Reconnect All Clients buttons) was listed as a WiFi client; it is now a `Controller` row.

## 0.6.0

### Added

- `omada_open_api` (HACS `ha-omada-open-api` 1.10.x) support (#15).
  - Client rows from the integration's trackers (`connection_type`, `connected_ap`, `connected_switch`, `ssid`) joined with the per-client sensors (RSSI, SNR, downloaded/uploaded, RX/TX activity, uptime) and the `Power save` binary sensor.
  - Access point, switch and gateway rows from the device trackers (`device_type`, `model`, `firmware_version`, `detail_status`).
  - `actions` column: the client `Network access` switch as the block action (hold to confirm, shown as blocked/allowed like the other Omada integrations) and the `Reconnect` button.
  - Header actions: AP radio switches, per-AP SSID switches (by SSID name), device reboot buttons and the site `WLAN optimization` button.
  - Own column profile: `apName`, `snr`, `powerSave`, `downloaded`, `uploaded`, `actions` and the device metadata columns; packet counters and link rates are left out because the integration never publishes them.
  - `signalStrength` column (default for this integration): the controller's signal quality percentage as a coloured bar, next to the RSSI `signal` column.
  - Opt-in detail columns `vendor`, `clients`, `uplink` (omada_open_api) and `ssid`, `connectedTo`, `cpu`, `memory` (omada and omada_open_api); a pending firmware update (`update` entity) shows a badge in `deviceFirmware` for every Omada domain; Shift+click on the new columns opens the sensor behind them.
- Virtual lab: the Omada controller mock also serves the Omada Open API (OAuth2 client credentials, sites, devices, clients, block/unblock/reconnect, reboot, LED, radio, SSID, PoE endpoints) on the same port and seed, so `omada_open_api` can be added to Home Assistant as a self-hosted controller. Six seed clients start blocked, and cumulative client counters (traffic, packets, uptime) now grow with wall-clock time instead of jumping around between polls.

### Fixed

- Omada rows: percentage sensors are no longer read as RSSI, and text sensors that share the `connected` keyword no longer erase a client's uptime.
- Omada rows: unavailable RSSI / SNR / SSID sensors no longer turn a wired client into a WiFi client, and switches or buttons without a device (site LED, WLAN optimization) no longer produce rows.
- Action labels and tooltips drop a device name that Home Assistant repeats for `has_entity_name` entities (`omada_open_api`).
- `header_action_groups: []` (what the card editor stores when nothing is selected) keeps the default groups instead of hiding every header action; `none` hides them explicitly and is offered in the editor.
- The `ip` column sorts IPv4 addresses by octet value (`192.168.1.9` before `192.168.1.100`), IPv6 addresses after IPv4 by their expanded groups, and empty cells or `0.0.0.0` last, for every integration.
- Sorting by `band`, `down`, `up`, `tx`, `rx`, `signal`, `signalStrength` or `snr` no longer ranks offline (or wired, for the radio columns) rows by the stale value hidden behind their `—` cell; those rows sort as empty and stay at the end.
- Header action band parsing accepts `2.4 GHz` / `5 GHz` / `6 GHz` with a space or underscore.
- The entry domain fallback (used when the config entry list is unavailable) keeps `tplink_omada` instead of downgrading it to `omada`.

## 0.5.0

### Added

- `apName` column: shows the access point / mesh node each client is attached to (#14).
  - `tplink_router`: EasyMesh `ap_name` (integration v2.33.0+); clients on the main router get a badge instead of the raw `*` marker.
  - `tplink_deco`: parent Deco of each client and of satellite nodes.
  - `omada`: `ap_name` of wireless clients.
  - Opt-in: never part of the default layout, add it to `column_layout` when needed.
- `omada` opt-in columns `channel`, `wifiMode` (WiFi 4/5/6/7 from `wifi_mode`) and `lastSeen` (for disconnected clients, formatted with the Home Assistant language).
- `header_action_groups` option: header actions are grouped (`wifi`, `guest`, `iot`, `reboot`, `scanning`, `controller`, `vpn`, `dhcp`, `wan`) and only the configured groups are rendered; the default hides `iot`, `vpn`, `dhcp` and `wan` because they can cut your own access. Each group is its own cluster in the header, also selectable in the card editor.
- `tplink_deco`: the integration's `Polling` switch is offered in the `scanning` group.
- `tplink_omada`: gateway `WAN connect` switches are offered in the hidden `wan` group.
- `omada` access point rows show their supported radios (`2.4G/5G/6G`) in the `band` column.
- `omada`: a notice when exactly 100 clients are received, because Omada Controller 6.x integrations return at most 100 clients per poll.
- `tplink_omada`: "Reconnect client" row action backed by the `tplink_omada.reconnect_client` service (hold to confirm).
- `tplink_router`: VPN server/client and LAN DHCP server switches are matched as header actions in the `vpn` and `dhcp` groups (hidden by default, hold to confirm).
- Port PoE and WAN connect switches require a hold wherever they appear.
- `tplink_router`: an empty-table hint when the entry exposes no `device_tracker` entities (integration option `support_tracker` disabled).
- `tplink_deco`: node rows expose the mesh role in `deviceType` (`Deco (Master)` / `Deco (Satellite)`).
- Connection, device type, device status and power-save labels are translated (English, Turkish).
- Release workflow verifies that the tag matches `package.json` and that `CHANGELOG.md` has a section for it.
- Virtual lab: `lab` profile serves the Omada controller and Deco X50 mocks on one port, all virtual devices carry the `02:56:4D` MAC prefix and `Virtual` / `vm-` names, `virtual_modems/tools/ha_virtual_cleanup.py` lists, enables, disables or deletes the matching Home Assistant config entries, and `start_lab.ps1` / `stop_lab.ps1` run the lab in the background on Windows. The mocks were realigned with `tplinkrouterc6u` 5.32.x (EasyMesh), `ha-tplink-deco` 3.10.x and `ha-omada` 0.10.x / `tplink-omada-api` 1.5.x.

### Fixed

- Mobile: a sticky (`fixed: start|end`) column could take about 70% of the screen. Sticky columns are now capped at 50% of the table width (container units with a viewport fallback), configured `max_width` values are clamped to the same limit, and overflowing content is ellipsized instead of scrolling inside the cell.
- Sorting by the `actions` column crashed the card (the action map was read before it was initialised); the sort now also counts service-backed actions.
- Clients whose tracker is associated with a custom Home Assistant zone (core 2026.6+) were shown as offline; any state other than `not_home` / `unavailable` / `unknown` now counts as online.
- `omada`: the client block switch (published without a name by `ha-omada`) was rendered as a plain toggle without hold-to-confirm; it is now detected as a block action when it sits on a tracked client device and carries the client name.
- `tplink_omada`: all clients were labelled `Wired`; core only tracks wireless clients, so they are now `WiFi`.
- `tplink_deco`: clients without a hostname showed the parent Deco name in the `hostname` column; the raw client name (`ui_device_name`) is used instead.
- `tplink_deco`: `internet_online: null` is shown as `Unknown` instead of an empty status.
- `omada`: numeric device `status` / `status_category` codes are mapped to labels (`Connected`, `Heartbeat Missed`, `Configuring`, ...).
- `ap_name` is no longer used as an Omada tracker heuristic, so EasyMesh clients cannot leak into an Omada table when the entity registry is unavailable.

### Changed

- `tplink_omada` (core) now has its own column profile: `apName`, `channel`, `wifiMode`, `lastSeen`, `snr`, `powerSave`, `downloaded`, `uploaded` are hidden by default because core never publishes them. Explicit `column_layout` keys are still honoured.
- The `*` main-node marker is only interpreted for `tplink_router`; Deco and Omada names are used verbatim.
- Contract fixtures were realigned with the attributes the integrations really publish (`tplink_deco`, `tplink_omada`).

### Known limitations

- `tplink_router` trackers restored after a Home Assistant restart may show stale attributes until the first poll; the card cannot detect this.
- Grouping rows by access point is not implemented yet; sort by the `apName` column instead.
