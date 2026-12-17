export type Level = 'debug' | 'info' | 'warn' | 'error';
export type RuleKind = 'process_exit' | 'window_hung' | 'window_blur' |
  'cpu_high' | 'memory_high' | 'gpu_high' | 'controller_disconnect';

export interface FortniteStatus {
  running: boolean;
  startedAt: string | null;
}
export interface Rect { x: number; y: number; width: number; height: number }
export interface GameWindow {
  displayId: string;
  rect: Rect;
  minimized: boolean;
  focused: boolean;
  responsive: boolean | null;
  topmost: boolean;
}
export interface Foreground { title: string; isFortnite: boolean }
export interface Display {
  id: string;
  name: string;
  primary: boolean;
  workArea: Rect;
}
export interface Resources {
  cpuPercent: number | null;
  memoryMiB: number | null;
  gpuPercent: number | null;
}
export interface InputDevice {
  id: string;
  kind: 'keyboard' | 'mouse' | 'controller';
  name: string;
  connected: boolean;
  batteryPercent: number | null;
}
export interface InputForeground {
  possibleConflict: boolean | null;
  message: string | null;
}
export interface Rule {
  id: string;
  kind: RuleKind;
  enabled: boolean;
  threshold: number | null;
  intervalMs: number;
}
export interface Notice {
  id: string;
  at: string;
  kind: RuleKind;
  severity: 'warn' | 'error';
  message: string;
}
export interface Log {
  id: string;
  at: string;
  level: Level;
  message: string;
}
export interface Layout {
  displayId: string;
  rect: Rect;
  activate: boolean;
}
export interface Preset extends Layout { id: string; name: string }
export interface DesktopSettings {
  autoStart: boolean;
  trayEnabled: boolean;
  minimizeToTray: boolean;
}
export interface Config {
  version: 1;
  refreshMs: number;
  sound: boolean;
  windowsNotifications: boolean;
  logLevel: Level;
  presets: Preset[];
}
export interface Snapshot {
  status: FortniteStatus;
  window: GameWindow | null;
  foreground: Foreground | null;
  system: Resources;
  game: Resources | null;
  displays: Display[];
  devices: InputDevice[];
  input: InputForeground;
  latest: Notice | null;
}
export interface LiveEvent {
  version: 1;
  id: string;
  at: string;
  type: RuleKind | 'notification' | 'automation_changed';
  notice?: Notice;
}
export type MacroStep = { type: 'key'; code: string } | { type: 'mouse'; button: 'left' | 'right' | 'middle' };
export interface AutomationProfile {
  input: { kind: 'keyboard'; code: string }
    | { kind: 'alternate'; leftCode: string; rightCode: string }
    | { kind: 'cycle'; codes: string[] }
    | { kind: 'macro'; steps: MacroStep[] }
    | { kind: 'stick'; side: 'left' | 'right'; x: number; y: number };
  holdMs: number;
  intervalMs: number;
  durationSeconds: number;
}
export interface AutomationStatus {
  supported: boolean;
  state: 'idle' | 'running' | 'error';
  runId: string | null;
  message: string | null;
  endsAt: string | null;
}
export type BackendState = 'starting' | 'ready' | 'failed' | 'stopped';
export interface BackendStatus {
  state: BackendState;
  reason: string | null;
  attempt: number;
  pid: number | null;
}
export interface Api {
  snapshot(signal?: AbortSignal): Promise<Snapshot>;
  layout(value: Layout): Promise<void>;
  minimize(): Promise<void>;
  restore(): Promise<void>;
  topmost(enabled: boolean): Promise<void>;
  rules(): Promise<Rule[]>;
  addRule(rule: Omit<Rule, 'id'>): Promise<Rule>;
  updateRule(rule: Rule): Promise<Rule>;
  deleteRule(id: string): Promise<void>;
  notices(): Promise<Notice[]>;
  config(): Promise<Config>;
  saveConfig(config: Config): Promise<Config>;
  logs(level: Level | ''): Promise<Log[]>;
  exportLogs(level: Level | ''): Promise<Blob>;
  clearLogs(): Promise<void>;
  automation(signal?: AbortSignal): Promise<AutomationStatus>;
  startAutomation(profile: AutomationProfile): Promise<AutomationStatus>;
  stopAutomation(runId: string): Promise<AutomationStatus>;
}
declare global {
  interface Window {
    desktop?: {
      applySettings(settings: DesktopSettings): Promise<void>;
      getBackendStatus?(): Promise<BackendStatus>;
      retryBackend?(): Promise<BackendStatus>;
      getAuthToken?(): Promise<string>;
      onBackendStatus?(callback: (status: BackendStatus) => void): () => void;
    };
  }
}

