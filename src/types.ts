export interface ProcessBrief {
  pid: number;
  name: string;
  cpu_usage: number;
  memory_bytes: number;
}

export interface ProcessItem {
  pid: number;
  parent_pid: number | null;
  name: string;
  exe_path: string;
  cmd: string;
  status: string;
  cpu_usage: number;
  memory_bytes: number;
  disk_read_bps: number;
  disk_write_bps: number;
  total_disk_read_bytes: number;
  total_disk_write_bytes: number;
  net_rx_bps: number;
  net_tx_bps: number;
  total_net_rx_bytes: number;
  total_net_tx_bytes: number;
  run_time_secs: number;
  is_system: boolean;
  is_protected: boolean;
}

export interface ProcessesSnapshot {
  timestamp_ms: number;
  total_count: number;
  user_count: number;
  system_count: number;
  total_memory_bytes: number;
  cpu_core_count: number;
  processes: ProcessItem[];
}

export interface TerminateGroupResult {
  terminated: number;
  already_exited: number;
  skipped_protected: number;
  failed_count: number;
  first_error: string | null;
}

export interface CpuMetrics {
  brand: string;
  total_usage: number;
  p_cores: number;
  e_cores: number;
  p_core_avg: number;
  e_core_avg: number;
  per_core_usage: number[];
  load_avg: [number, number, number];
  uptime_secs: number;
  top_processes: ProcessBrief[];
}

export interface MemoryMetrics {
  total_bytes: number;
  used_bytes: number;
  available_bytes: number;
  app_bytes: number;
  wired_bytes: number;
  compressed_bytes: number;
  cached_bytes: number;
  swap_total_bytes: number;
  swap_used_bytes: number;
  usage_percent: number;
  pressure_level: "normal" | "warn" | "critical" | string;
}

export interface GpuMetrics {
  model: string;
  device_utilization: number;
  renderer_utilization: number;
  tiler_utilization: number;
  in_use_memory_bytes: number;
  alloc_memory_bytes: number;
}

export interface DiskVolume {
  name: string;
  mount_point: string;
  total_bytes: number;
  used_bytes: number;
  available_bytes: number;
  usage_percent: number;
  is_internal: boolean;
}

export interface DiskMetrics {
  volumes: DiskVolume[];
  read_bytes_per_sec: number;
  write_bytes_per_sec: number;
  total_read_bytes: number;
  total_write_bytes: number;
}

export interface NetworkMetrics {
  interface_name: string;
  local_ipv4: string;
  rx_bytes_per_sec: number;
  tx_bytes_per_sec: number;
  total_rx_bytes: number;
  total_tx_bytes: number;
}

export interface FanInfo {
  id: number;
  rpm: number;
  min_rpm: number;
  max_rpm: number;
}

export interface ThermalPowerMetrics {
  soc_temp_avg_c: number;
  soc_temp_max_c: number;
  battery_temp_c: number | null;
  fans: FanInfo[];
  system_power_watts: number;
  adapter_input_watts: number;
  has_battery: boolean;
  charge_percent: number;
  is_charging: boolean;
  external_connected: boolean;
  cycle_count: number;
  health_percent: number | null;
  battery_condition: string;
  adapter_watts: number | null;
  adapter_name: string | null;
}

export interface SystemSnapshot {
  timestamp_ms: number;
  cpu: CpuMetrics;
  memory: MemoryMetrics;
  gpu: GpuMetrics;
  disk: DiskMetrics;
  network: NetworkMetrics;
  thermal_power: ThermalPowerMetrics;
}

export type Locale = "zh-CN" | "en";

export interface TrayDisplayConfig {
  language: "system" | Locale;
  mode: "icon_only" | "net" | "cpu" | "mem" | "gpu" | "temp" | string;
  close_to_tray: boolean;
}

export interface UpdateInfo {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  tag_name: string;
  release_name: string;
  release_notes: string;
  release_url: string;
  published_at: string | null;
  asset_name: string | null;
  asset_url: string | null;
  asset_size: number | null;
  sha256: string | null;
  sha256sums_url: string | null;
  can_install_in_place: boolean;
  install_target_path: string | null;
  fallback_reason: string | null;
}

export type UpdateProgress =
  | { phase: "downloading"; downloaded_bytes: number; total_bytes: number | null }
  | { phase: "verifying" }
  | { phase: "mounting" }
  | { phase: "installing" }
  | { phase: "restarting" }
  | { phase: "opened_dmg"; dmg_path: string; message: string }
  | { phase: "cancelled" }
  | { phase: "error"; error: string };

export type SpeedTestProgress =
  | { phase: "running"; download_mbps: number | null; upload_mbps: number | null }
  | { phase: "done"; result: SpeedTestResult }
  | { phase: "cancelled" }
  | { phase: "error"; error: string };

export interface SpeedTestResult {
  id: number;
  timestamp_ms: number;
  ping_ms: number | null;
  download_mbps: number;
  upload_mbps: number;
  responsiveness_rpm: number | null;
  interface_name: string | null;
}

export interface BrewFormula {
  name: string;
  full_name: string;
  desc: string;
  homepage: string;
  installed_version: string;
  latest_version: string;
  outdated: boolean;
  pinned: boolean;
  installed_on_request: boolean;
  installed_as_dependency: boolean;
  dependencies_count: number;
}

export interface BrewCask {
  token: string;
  name: string;
  desc: string;
  homepage: string;
  installed_version: string;
  latest_version: string;
  outdated: boolean;
}

export interface BrewService {
  name: string;
  status: string;
  user: string | null;
  file: string | null;
  exit_code: number | null;
}

export interface BrewOverview {
  installed: boolean;
  brew_path: string | null;
  formulae: BrewFormula[];
  casks: BrewCask[];
  services: BrewService[];
  cache_size_bytes: number;
  error: string | null;
}

export interface BrewSearchResult {
  formulae: string[];
  casks: string[];
}

export interface BrewLogEvent {
  action: string;
  line: string;
  stream: string;
  done: boolean;
  exit_code: number | null;
}

export interface DockerContainer {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: string;
  created: string;
  compose_project: string | null;
}

export interface DockerStats {
  id: string;
  name: string;
  cpu_perc: string | null;
  mem_usage: string | null;
  mem_perc: string | null;
  net_io: string | null;
  block_io: string | null;
}

export interface DockerComposeProject {
  name: string;
  status: string;
  config_files: string;
}

export interface DockerImage {
  id: string;
  repository: string;
  tag: string;
  size: string;
  created_since: string;
}

export interface DockerVolume {
  name: string;
  driver: string;
  mountpoint: string;
}

export interface DockerDiskUsage {
  kind: string;
  total_count: string;
  active: string;
  size: string;
  reclaimable: string;
}

export interface DockerEngineStatus {
  has_docker: boolean;
  has_orbstack: boolean;
  has_docker_desktop: boolean;
  running: boolean;
  engine_name: string;
  server_version: string;
  running_count: number;
  total: number;
  error: string | null;
}

export interface TrayDevStatus {
  services: BrewService[] | null;
  docker: DockerEngineStatus | null;
  quotas: AiQuotasResponse | null;
}

export interface DockerOverview {
  has_docker: boolean;
  has_orbstack: boolean;
  has_docker_desktop: boolean;
  running: boolean;
  engine_name: string;
  server_version: string;
  running_count: number;
  total: number;
  containers: DockerContainer[];
  compose_projects: DockerComposeProject[];
  images: DockerImage[];
  volumes: DockerVolume[];
  error: string | null;
}

export interface DockerLogEvent {
  container: string;
  line: string;
  done: boolean;
}

export interface AgyQuotaBucket {
  id: string;
  name: string;
  description: string;
  window: string;
  remaining_percent: number;
  reset_time: string | null;
}

export interface AgyQuotaGroup {
  name: string;
  description: string;
  buckets: AgyQuotaBucket[];
}

export interface AgyQuotaSnapshot {
  source: "live_cli" | "cache" | "unavailable";
  available: boolean;
  groups: AgyQuotaGroup[];
  fetched_at_ms: number;
  error: string | null;
}

export interface GptQuotaWindow {
  window_minutes: number;
  used_percent: number;
  remaining_percent: number;
  resets_at_epoch: number | null;
}

export interface GptQuotaSnapshot {
  available: boolean;
  source: "live_rpc" | "cache" | "unavailable";
  plan_type: string | null;
  ordinary_usage_allowed: boolean | null;
  primary: GptQuotaWindow | null;
  secondary: GptQuotaWindow | null;
  credits_balance: string | null;
  codex_in_path: boolean;
  codex_binary_path: string | null;
  fetched_at_ms: number;
  error: string | null;
}

export interface AiQuotasResponse {
  agy: AgyQuotaSnapshot | null;
  gpt: GptQuotaSnapshot | null;
}

export interface TokenWindowTotals {
  total_tokens: number;
  input_tokens: number;
  cache_read_tokens: number;
  output_tokens: number;
  session_count: number;
}

export interface ModelUsageItem {
  provider: string;
  model: string;
  total_tokens: number;
  input_tokens: number;
  cache_read_tokens: number;
  output_tokens: number;
}

export interface ProjectUsageItem {
  project: string;
  full_path: string;
  total_tokens: number;
  session_count: number;
}

export interface SessionUsageItem {
  provider: string;
  id: string;
  title: string;
  model: string;
  total_tokens: number;
  updated_at_ms: number;
}

export interface AiTokenAnalytics {
  agy_today: TokenWindowTotals;
  agy_7d: TokenWindowTotals;
  agy_30d: TokenWindowTotals;
  agy_all: TokenWindowTotals;
  agy_cache_hit_rate: number;
  gpt_today: TokenWindowTotals;
  gpt_7d: TokenWindowTotals;
  gpt_30d: TokenWindowTotals;
  gpt_all: TokenWindowTotals;
  model_breakdown: ModelUsageItem[];
  project_leaderboard: ProjectUsageItem[];
  recent_sessions: SessionUsageItem[];
}

export interface DiskPreset {
  id: string;
  path: string;
  label_zh: string;
  label_en: string;
}

export interface DiskEntry {
  name: string;
  path: string;
  size_bytes: number;
  is_dir: boolean;
  file_count: number;
  dir_count: number;
  modified_ms: number;
  dev_tag: string | null;
  is_protected: boolean;
}

export interface DiskScanSummary {
  scan_id: number;
  root_path: string;
  total_bytes: number;
  file_count: number;
  dir_count: number;
  skipped_count: number;
  duration_ms: number;
  volume_total_bytes: number;
  volume_available_bytes: number;
  cancelled: boolean;
}

export interface DiskChildrenResponse {
  summary: DiskScanSummary;
  current_path: string;
  current_size_bytes: number;
  current_file_count: number;
  current_dir_count: number;
  parent_path: string | null;
  entries: DiskEntry[];
}

export interface DiskScanProgress {
  scan_id: number;
  phase: "scanning" | "done" | "cancelled" | "error" | string;
  root_path: string;
  scanned_files: number;
  scanned_dirs: number;
  scanned_bytes: number;
  skipped_count: number;
  current_path: string;
  duration_ms: number;
  error: string | null;
}

export interface TrashFailure {
  path: string;
  error: string;
}

export interface TrashResult {
  moved_paths: string[];
  freed_bytes: number;
  failed: TrashFailure[];
}

export interface DiskAnalyzerSnapshot {
  scanning: boolean;
  active_root: string | null;
  cached: DiskChildrenResponse | null;
}

export interface IphoneDevice {
  udid: string;
  name: string;
  device_name: string | null;
  model_hint: string | null;
  product_type: string | null;
  product_name: string | null;
  ios_version: string | null;
  build_version: string | null;
  hardware_model: string | null;
  model_number: string | null;
  region_info: string | null;
  serial_number: string | null;
  activation_state: string | null;
  connection_type: string;
  manufacturer: string | null;
  usb_speed: string | null;
  usb_power_ma: number | null;
  trusted: boolean;
  trust_error: string | null;
  battery_percent: number | null;
  is_charging: boolean | null;
  external_connected: boolean | null;
  cycle_count: number | null;
  design_capacity_mah: number | null;
  nominal_capacity_mah: number | null;
  raw_max_capacity_mah: number | null;
  full_charge_capacity_mah: number | null;
  health_percent: number | null;
  battery_temp_c: number | null;
  battery_voltage_mv: number | null;
  instant_amperage_ma: number | null;
  avg_time_to_empty_min: number | null;
  adapter_watts: number | null;
  adapter_description: string | null;
  adapter_voltage_mv: number | null;
  adapter_current_ma: number | null;
  adapter_is_wireless: boolean | null;
  system_power_in_mw: number | null;
  battery_power_mw: number | null;
  system_load_mw: number | null;
  system_voltage_in_mv: number | null;
  system_current_in_ma: number | null;
  storage_total_bytes: number | null;
  storage_available_bytes: number | null;
  storage_immediate_available_bytes: number | null;
  storage_reserved_bytes: number | null;
  storage_data_capacity_bytes: number | null;
  storage_system_bytes: number | null;
  cpu_architecture: string | null;
  hardware_platform: string | null;
  baseband_version: string | null;
  sim_status: string | null;
  carrier_name: string | null;
  password_protected: boolean | null;
  wifi_mac: string | null;
  bluetooth_mac: string | null;
  timezone: string | null;
  phone_number: string | null;
}

export interface IphoneSnapshot {
  connected: boolean;
  devices: IphoneDevice[];
  libimobiledevice_installed: boolean;
  brew_available: boolean;
  updated_at_ms: number;
}

export interface IphoneInstallLogEvent {
  line: string;
  stream: "stdout" | "stderr" | string;
  done: boolean;
  success: boolean;
}

export interface IphoneApp {
  bundle_id: string;
  name: string;
  version: string;
}

export interface IphoneAppsResponse {
  ideviceinstaller_installed: boolean;
  brew_available: boolean;
  apps: IphoneApp[];
}

export interface AirPodsDevice {
  address: string;
  name: string;
  model_name: string | null;
  product_id: string | null;
  vendor_id: string | null;
  connected: boolean;
  minor_type: string | null;
  battery_left: number | null;
  battery_right: number | null;
  battery_case: number | null;
  battery_main: number | null;
  rssi: number | null;
  firmware_version: string | null;
  case_version: string | null;
  serial_number: string | null;
  serial_number_left: string | null;
  serial_number_right: string | null;
}

export interface AirPodsSnapshot {
  connected: boolean;
  devices: AirPodsDevice[];
  updated_at_ms: number;
}

export interface DisplayColorProfile {
  id: string;
  name: string;
  path: string | null;
}

export interface DisplayGammaAdjust {
  warmth: number;
  gamma: number;
  software_brightness: number;
}

export interface BuiltinDisplayInfo {
  display_id: number;
  name: string;
  width: number;
  height: number;
  pixel_width: number;
  pixel_height: number;
  refresh_rate: number | null;
  brightness_percent: number | null;
}

export interface ExternalDisplay {
  display_id: number;
  uuid: string;
  name: string;
  vendor_id: string | null;
  product_id: string | null;
  year: number | null;
  week: number | null;
  width: number;
  height: number;
  pixel_width: number;
  pixel_height: number;
  refresh_rate: number | null;
  is_hidpi: boolean;
  is_main: boolean;
  ddc_supported: boolean;
  brightness: number | null;
  brightness_max: number;
  contrast: number | null;
  contrast_max: number;
  volume: number | null;
  volume_max: number;
  red_gain: number | null;
  green_gain: number | null;
  blue_gain: number | null;
  gain_max: number;
  color_preset: number | null;
  active_profile_id: string;
  active_profile_name: string;
  available_profiles: DisplayColorProfile[];
  gamma_adjust: DisplayGammaAdjust;
  active_preset: string;
  sync_with_builtin: boolean;
  sync_offset: number;
}

export interface DisplaySnapshot {
  connected: boolean;
  builtin: BuiltinDisplayInfo | null;
  externals: ExternalDisplay[];
  updated_at_ms: number;
}

export interface GoInstalledVersion {
  version: string;
  active: boolean;
  binary_path: string;
  size_bytes: number;
}

export interface GoTipInfo {
  installed: boolean;
  binary_path: string | null;
  cli_version: string | null;
  sdk_dir: string;
  sdk_downloaded: boolean;
  version_output: string | null;
  size_bytes: number;
}

export interface GoOverview {
  installed: boolean;
  g_path: string | null;
  g_version: string | null;
  go_root: string;
  go_path: string;
  active_version: string | null;
  go_version_output: string | null;
  versions: GoInstalledVersion[];
  total_size_bytes: number;
  gotip: GoTipInfo;
  error: string | null;
}

export interface GoRemoteVersions {
  versions: string[];
  latest: string | null;
  include_unstable: boolean;
}

export interface GoLogEvent {
  action: string;
  line: string;
  stream: string;
  done: boolean;
  exit_code: number | null;
}

export interface GoToolsUpdateInfo {
  g_latest_version: string | null;
  g_update_available: boolean;
  gotip_latest_cli_version: string | null;
  gotip_cli_update_available: boolean;
}

export interface LocalAiModel {
  id: string;
  size_bytes: number;
  local_path: string;
  last_modified_ms: number;
  is_active: boolean;
}

export interface MlxServerStatus {
  running: boolean;
  pid: number | null;
  model: string | null;
  port: number;
  endpoint: string;
  memory_bytes: number;
  managed_by_app: boolean;
}

export interface LocalAiOverview {
  installed: boolean;
  mlx_server_path: string | null;
  mlx_generate_path: string | null;
  uv_path: string | null;
  cache_dir: string;
  system_memory_bytes: number;
  total_size_bytes: number;
  models: LocalAiModel[];
  server: MlxServerStatus;
}

export interface LocalAiLogEvent {
  action: string;
  line: string;
  stream: string;
  done: boolean;
  exit_code: number | null;
}

export interface LocalAiChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LocalAiChatDeltaEvent {
  request_id: string;
  delta: string;
  done: boolean;
  error: string | null;
  ttft_ms: number | null;
  tokens_per_sec: number | null;
  total_tokens: number | null;
}

export interface RemoteMlxModel {
  id: string;
  downloads: number;
  likes: number;
  estimated_size_gb: number | null;
  estimated_ram_gb: number | null;
  params_label: string | null;
}
