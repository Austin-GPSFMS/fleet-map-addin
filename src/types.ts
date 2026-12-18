/** Shared types: the slice of the MyGeotab API this add-in touches, and its own view models. */

export interface GeotabApi {
  call: (method: string, params: unknown, ok: (result: unknown) => void, fail: (err: unknown) => void) => void;
  multiCall?: (calls: Array<[string, unknown]>, ok: (result: unknown) => void, fail: (err: unknown) => void) => void;
  getSession?: (cb: (credentials: { database: string; userName: string; sessionId: string; path?: string }, server?: string) => void) => void;
}

export interface GeotabPageState {
  getState?: () => Record<string, unknown>;
  setState?: (s: Record<string, unknown>) => void;
  gotoPage?: (page: string, args?: Record<string, unknown>) => void;
}

export interface GeotabGroup {
  id: string;
  name?: string;
  children?: Array<{ id: string }>;
}

export interface DeviceInfo {
  id: string;
  name: string;
  serialNumber: string;
  groupIds: string[];
}

/** An exception rule, with the colour the database gave it. */
export interface RuleInfo {
  id: string;
  name: string;
  /** CSS colour from Rule.color. */
  color: string;
  /** "Stock" for Geotab's built-in rules, "Custom" for the database's own. */
  baseType: string;
}

export interface ExceptionInfo {
  id: string;
  ruleId: string;
  deviceId: string;
  /** ms since epoch */
  from: number;
  /** ms since epoch; null while the exception is still going. */
  to: number | null;
}

export interface StatusInfo {
  deviceId: string;
  lat: number;
  lng: number;
  bearing: number;
  /** km/h */
  speed: number;
  dateTime: number;
  communicating: boolean;
  driving: boolean;
  /** ms in the current driving / stopped state, when the API gives it. */
  stateMs: number | null;
  driverId: string;
  /** Exceptions the server lists as active on the asset right now (DeviceStatusInfo.exceptionEvents). */
  active: ExceptionInfo[];
}

/** One triangle on the map: an exception rule that is active (or recently was) on an asset. */
export interface Flag {
  ruleId: string;
  name: string;
  color: string;
  ongoing: boolean;
  /** Start of the newest exception of this rule. */
  from: number;
  /** End of the newest exception; null while ongoing. */
  to: number | null;
  /** Exceptions of this rule inside the look-back. */
  count: number;
}

/** "restricted" = Restricted Data Mode (suspended plan): the server withholds the GPS position. */
export type AssetState = "driving" | "stopped" | "offline" | "restricted" | "unknown";

export interface LiveAsset {
  device: DeviceInfo;
  status: StatusInfo | null;
  state: AssetState;
  flags: Flag[];
}

export interface ZoneInfo {
  id: string;
  name: string;
  color: string;
  points: Array<[number, number]>; // [lat, lng]
  bbox: [number, number, number, number]; // minLat, minLng, maxLat, maxLng
}

export interface LogPoint {
  t: number;
  lat: number;
  lng: number;
  /** km/h */
  speed: number;
}

export interface TripRaw {
  id: string;
  deviceId: string;
  driverId: string;
  start: number;
  stop: number;
  nextStart: number | null;
  /** km */
  distance: number;
  drivingMs: number;
  idlingMs: number;
  stopMs: number;
  /** km/h */
  maxSpeed: number;
  avgSpeed: number;
  stopLat: number | null;
  stopLng: number | null;
}

export interface TripException {
  id: string;
  ruleId: string;
  name: string;
  color: string;
  from: number;
  to: number;
  points: LogPoint[];
}

export interface TripView extends TripRaw {
  key: string;
  assetName: string;
  /** Colour of this asset on the map when several are shown. */
  assetColor: string;
  points: LogPoint[];
  exceptions: TripException[];
  /** Where the trip ended: zone names if any, else the address. */
  stopPlace: string;
  /** Local calendar day, YYYY-MM-DD. */
  day: string;
}

export interface SpeedLimitPoint {
  t: number;
  /** km/h; 0 or less = unknown */
  limit: number;
}

export interface FaultInfo {
  id: string;
  dateTime: number;
  name: string;
  code: string;
  state: string;
}

/** Shared per database (AddInData). */
export interface SharedSettings {
  /** Rules drawn as flags; null = the database's own (custom) rules. */
  flagRuleIds: string[] | null;
  /** A flag stays this many hours after its exception ends. */
  lingerHours: number;
  /** Only the newest flag per asset. */
  singleFlag: boolean;
  refreshSeconds: number;
}

export interface SharedSettingsRecord extends SharedSettings {
  id?: string;
  kind: "settings";
  by: string;
  at: string;
}

/** Kept in this browser only. */
export interface LocalPrefs {
  base: "streets" | "satellite";
  showZones: boolean;
  showLabels: boolean;
  colorBy: "speed" | "asset";
  listOpen: boolean;
}

export interface GeotabSession {
  server: string;
  database: string;
  userName: string;
  sessionId: string;
}
