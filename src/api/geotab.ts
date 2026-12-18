/**
 * Promise-based wrappers around the MyGeotab Add-In `api.call` interface and
 * the loaders for the live map and trips history.
 *
 * Mirrors faults-severity-addin/src/api/geotab.ts: every call goes through
 * `apiCall` so there is one place to pace requests and surface errors.
 */

import type {
  DeviceInfo,
  ExceptionInfo,
  FaultInfo,
  GeotabApi,
  GeotabGroup,
  GeotabSession,
  LogPoint,
  RuleInfo,
  SharedSettings,
  SharedSettingsRecord,
  SpeedLimitPoint,
  StatusInfo,
  TripRaw,
  ZoneInfo,
} from "../types";
import { clampShared, normalizeException, normalizeRule, ruleColor } from "../utils/flags";
import { parseTimeSpan } from "../utils/format";
import { normalizeLog, normalizeTrip, normalizeZone } from "../utils/trips";

const INTER_CALL_DELAY_MS = 40;
const RESULTS_LIMIT = 50000;

/**
 * Fixed add-in id for this add-in's AddInData records — an encoded GUID in
 * the Geotab "a" + base64url format. Unique to Fleet Map; do not reuse
 * across add-ins.
 */
export const ADDIN_DATA_ID = "a2dcJiy7CzkesofsC9RlV1Q";

// ---------------------------------------------------------------------------
// Low-level call helpers
// ---------------------------------------------------------------------------

export function apiCall<T = unknown>(api: GeotabApi, method: string, params: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    try {
      api.call(
        method,
        params,
        (result) => setTimeout(() => resolve(result as T), INTER_CALL_DELAY_MS),
        (err) => reject(err)
      );
    } catch (err) {
      reject(err);
    }
  });
}

export function apiMultiCall<T = unknown>(api: GeotabApi, calls: Array<[string, unknown]>): Promise<T[]> {
  if (calls.length === 0) return Promise.resolve([]);
  if (typeof api.multiCall !== "function") {
    return calls.reduce<Promise<T[]>>((p, c) => p.then((acc) => apiCall<T>(api, c[0], c[1]).then((r) => [...acc, r])), Promise.resolve([]));
  }
  return new Promise((resolve, reject) => {
    try {
      api.multiCall!(
        calls,
        (result) => setTimeout(() => resolve(result as T[]), INTER_CALL_DELAY_MS),
        (err) => reject(err)
      );
    } catch (err) {
      reject(err);
    }
  });
}

export function friendlyError(err: unknown): string {
  if (err == null) return "Unknown error.";
  if (typeof err === "string") return err;
  if (typeof err === "object") {
    const e = err as { name?: string; message?: string };
    if (e.name === "InvalidUserException" || /InvalidUser/i.test(String(err))) {
      return "Session expired — refresh the MyGeotab page to re-authenticate.";
    }
    if (/quota/i.test(e.message ?? "")) return `${e.message} — wait a minute and try again.`;
    if (/PermissionException|not have permission|SecurityClearance/i.test(`${e.name} ${e.message}`)) {
      return `${e.message ?? "Permission denied"} — this user's security clearance doesn't allow that.`;
    }
    if (e.message) return e.message;
  }
  return String(err);
}

export function fetchSession(api: GeotabApi): Promise<GeotabSession | null> {
  return new Promise((resolve) => {
    if (typeof api.getSession !== "function") {
      resolve(null);
      return;
    }
    let settled = false;
    const done = (s: GeotabSession | null) => {
      if (settled) return;
      settled = true;
      resolve(s);
    };
    setTimeout(() => done(null), 3000);
    try {
      api.getSession((credentials, server) => {
        if (!credentials?.sessionId) {
          done(null);
          return;
        }
        done({ server: server || credentials.path || "my.geotab.com", database: credentials.database, userName: credentials.userName, sessionId: credentials.sessionId });
      });
    } catch {
      done(null);
    }
  });
}

const refId = (v: unknown): string => (typeof v === "string" ? v : v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string" ? (v as { id: string }).id : "");

/** Get with a propertySelector, falling back to the full entity on servers that reject it. */
async function getTrimmed<T>(api: GeotabApi, params: Record<string, unknown>, fields: string[]): Promise<T[]> {
  try {
    return await apiCall<T[]>(api, "Get", { ...params, propertySelector: { fields, isIncluded: true } });
  } catch {
    return apiCall<T[]>(api, "Get", params);
  }
}

// ---------------------------------------------------------------------------
// Reference data (once per page open)
// ---------------------------------------------------------------------------

export async function fetchGroups(api: GeotabApi): Promise<Map<string, GeotabGroup>> {
  const groups = await apiCall<GeotabGroup[]>(api, "Get", { typeName: "Group", resultsLimit: 10000 });
  return new Map(groups.map((g) => [g.id, g]));
}

/** Active devices only (fromDate = now leaves out archived units). */
export async function fetchDevices(api: GeotabApi): Promise<Map<string, DeviceInfo>> {
  const devices = await getTrimmed<{ id: string; name?: string; serialNumber?: string; groups?: Array<{ id: string }> }>(
    api,
    { typeName: "Device", search: { fromDate: new Date().toISOString() }, resultsLimit: RESULTS_LIMIT },
    ["id", "name", "serialNumber", "groups"]
  );
  const out = new Map<string, DeviceInfo>();
  for (const d of devices) {
    if (!d?.id || d.id === "NoDeviceId") continue;
    out.set(d.id, { id: d.id, name: d.name?.trim() || d.serialNumber || d.id, serialNumber: (d.serialNumber ?? "").trim(), groupIds: (d.groups ?? []).map((g) => g.id) });
  }
  return out;
}

/** Every exception rule with the colour the database gave it. */
export async function fetchRules(api: GeotabApi): Promise<Map<string, RuleInfo>> {
  const rows = await getTrimmed<unknown>(api, { typeName: "Rule", resultsLimit: 10000 }, ["id", "name", "color", "baseType"]);
  const out = new Map<string, RuleInfo>();
  for (const r of rows) {
    const rule = normalizeRule(r);
    if (rule) out.set(rule.id, rule);
  }
  return out;
}

/** The signed-in user's unit preference; miles when it can't be read. */
export async function fetchIsMetric(api: GeotabApi, userName: string): Promise<boolean> {
  try {
    const users = await apiCall<Array<{ isMetric?: boolean }>>(api, "Get", { typeName: "User", search: { name: userName } });
    return users[0]?.isMetric === true;
  } catch {
    return false;
  }
}

export async function fetchZones(api: GeotabApi): Promise<ZoneInfo[]> {
  const rows = await getTrimmed<unknown>(api, { typeName: "Zone", search: { fromDate: new Date().toISOString() }, resultsLimit: RESULTS_LIMIT }, ["id", "name", "points", "fillColor", "displayed"]);
  const out: ZoneInfo[] = [];
  for (const r of rows) {
    if ((r as { displayed?: boolean })?.displayed === false) continue;
    const z = normalizeZone(r, ruleColor);
    if (z) out.push(z);
  }
  return out;
}

const userNameCache = new Map<string, string>();

/** Driver names for the ids that occur, asked once each. */
export async function fetchUserNames(api: GeotabApi, ids: Iterable<string>): Promise<Map<string, string>> {
  const missing = [...new Set(ids)].filter((id) => id && id !== "UnknownDriverId" && !userNameCache.has(id));
  for (let i = 0; i < missing.length; i += 100) {
    const chunk = missing.slice(i, i + 100);
    try {
      const res = await apiMultiCall<Array<{ firstName?: string; lastName?: string; name?: string }>>(
        api,
        chunk.map((id) => ["Get", { typeName: "User", search: { id } }] as [string, unknown])
      );
      res.forEach((rows, n) => {
        const u = Array.isArray(rows) ? rows[0] : undefined;
        userNameCache.set(chunk[n], u ? [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || u.name || "" : "");
      });
    } catch {
      chunk.forEach((id) => userNameCache.set(id, ""));
    }
  }
  return userNameCache;
}

// ---------------------------------------------------------------------------
// Live map
// ---------------------------------------------------------------------------

export function normalizeStatus(raw: unknown): StatusInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const deviceId = refId(r.device);
  if (!deviceId || typeof r.latitude !== "number" || typeof r.longitude !== "number") return null;
  const t = typeof r.dateTime === "string" ? Date.parse(r.dateTime) : NaN;
  const driverId = refId(r.driver);
  return {
    deviceId,
    lat: r.latitude,
    lng: r.longitude,
    bearing: typeof r.bearing === "number" ? r.bearing : 0,
    speed: typeof r.speed === "number" ? r.speed : 0,
    dateTime: Number.isFinite(t) ? t : 0,
    communicating: r.isDeviceCommunicating !== false,
    driving: r.isDriving === true,
    stateMs: r.currentStateDuration != null ? parseTimeSpan(r.currentStateDuration) : null,
    driverId: driverId === "UnknownDriverId" ? "" : driverId,
  };
}

export async function fetchStatuses(api: GeotabApi): Promise<Map<string, StatusInfo>> {
  const rows = await apiCall<unknown[]>(api, "Get", { typeName: "DeviceStatusInfo", resultsLimit: RESULTS_LIMIT });
  const out = new Map<string, StatusInfo>();
  for (const r of rows) {
    const s = normalizeStatus(r);
    if (s) out.set(s.deviceId, s);
  }
  return out;
}

/** Above this many flag rules one fleet-wide read is cheaper than one per rule. */
const PER_RULE_MAX = 25;

/**
 * Exceptions of the flag rules that are going now or ended inside the
 * look-back. One request per rule (in a single multiCall) keeps noisy stock
 * rules out of the answer.
 */
export async function fetchLiveExceptions(api: GeotabApi, ruleIds: string[], lookbackMs: number, now: number): Promise<ExceptionInfo[]> {
  if (!ruleIds.length) return [];
  const search = { fromDate: new Date(now - lookbackMs).toISOString(), toDate: new Date(now + 60_000).toISOString() };
  let rows: unknown[];
  if (ruleIds.length <= PER_RULE_MAX) {
    const res = await apiMultiCall<unknown[]>(
      api,
      ruleIds.map((id) => ["Get", { typeName: "ExceptionEvent", search: { ...search, ruleSearch: { id } }, resultsLimit: RESULTS_LIMIT }] as [string, unknown])
    );
    rows = res.flat();
  } else {
    rows = await apiCall<unknown[]>(api, "Get", { typeName: "ExceptionEvent", search, resultsLimit: RESULTS_LIMIT });
  }
  const out: ExceptionInfo[] = [];
  for (const r of rows) {
    const e = normalizeException(r, now);
    if (e) out.push(e);
  }
  return out;
}

const diagnosticNames = new Map<string, { name: string; code: string }>();

/** Engine faults on one asset — shown in its panel so nobody has to leave the map to see why it is flagged. */
export async function fetchRecentFaults(api: GeotabApi, deviceId: string, hours: number): Promise<FaultInfo[]> {
  const now = Date.now();
  const rows = await apiCall<Array<Record<string, unknown>>>(api, "Get", {
    typeName: "FaultData",
    search: { deviceSearch: { id: deviceId }, fromDate: new Date(now - hours * 3600_000).toISOString(), toDate: new Date(now).toISOString() },
    resultsLimit: 500,
  });
  const ids = [...new Set(rows.map((r) => refId(r.diagnostic)).filter((id) => id && !diagnosticNames.has(id)))];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const res = await apiMultiCall<Array<{ name?: string; code?: number }>>(
      api,
      chunk.map((id) => ["Get", { typeName: "Diagnostic", search: { id } }] as [string, unknown])
    );
    res.forEach((r, n) => diagnosticNames.set(chunk[n], { name: r?.[0]?.name ?? chunk[n], code: r?.[0]?.code != null ? String(r[0].code) : "" }));
  }
  const newest = new Map<string, FaultInfo>();
  for (const r of rows) {
    const diag = refId(r.diagnostic);
    const t = typeof r.dateTime === "string" ? Date.parse(r.dateTime) : NaN;
    if (!diag || !Number.isFinite(t)) continue;
    const d = diagnosticNames.get(diag);
    const status = refId((r.faultStates as { effectiveStatus?: unknown } | undefined)?.effectiveStatus);
    const state = /Inactive/i.test(status) ? "Inactive" : /Cleared/i.test(status) ? "Cleared" : typeof r.faultState === "string" && r.faultState !== "None" ? r.faultState : "";
    const key = `${diag}|${refId(r.failureMode)}`;
    const cur = newest.get(key);
    if (!cur || t > cur.dateTime) newest.set(key, { id: key, dateTime: t, name: d?.name ?? diag, code: d?.code ?? "", state });
  }
  return [...newest.values()].sort((a, b) => b.dateTime - a.dateTime);
}

// ---------------------------------------------------------------------------
// Trips history
// ---------------------------------------------------------------------------

export interface HistoryLoad {
  trips: TripRaw[];
  logs: Map<string, LogPoint[]>;
  exceptions: ExceptionInfo[];
  /** Devices whose GPS log came back at the result limit (path may be cut short). */
  truncated: string[];
}

/** Devices per multiCall (3 requests each). */
const HISTORY_CHUNK = 8;

export async function fetchHistory(api: GeotabApi, deviceIds: string[], from: Date, to: Date, onProgress?: (done: number, total: number) => void): Promise<HistoryLoad> {
  const out: HistoryLoad = { trips: [], logs: new Map(), exceptions: [], truncated: [] };
  const span = { fromDate: from.toISOString(), toDate: to.toISOString() };
  const now = Date.now();
  for (let i = 0; i < deviceIds.length; i += HISTORY_CHUNK) {
    const chunk = deviceIds.slice(i, i + HISTORY_CHUNK);
    const calls: Array<[string, unknown]> = [];
    for (const id of chunk) {
      const search = { ...span, deviceSearch: { id } };
      calls.push(["Get", { typeName: "Trip", search, resultsLimit: RESULTS_LIMIT }]);
      calls.push(["Get", { typeName: "LogRecord", search, resultsLimit: RESULTS_LIMIT }]);
      calls.push(["Get", { typeName: "ExceptionEvent", search, resultsLimit: RESULTS_LIMIT }]);
    }
    const res = await apiMultiCall<unknown[]>(api, calls);
    chunk.forEach((id, n) => {
      for (const r of res[n * 3] ?? []) {
        const t = normalizeTrip(r);
        if (t) out.trips.push(t);
      }
      const rawLogs = res[n * 3 + 1] ?? [];
      if (rawLogs.length >= RESULTS_LIMIT) out.truncated.push(id);
      const pts: LogPoint[] = [];
      for (const r of rawLogs) {
        const p = normalizeLog(r);
        if (p) pts.push(p);
      }
      pts.sort((a, b) => a.t - b.t);
      out.logs.set(id, pts);
      for (const r of res[n * 3 + 2] ?? []) {
        const e = normalizeException(r, now);
        if (e) out.exceptions.push(e);
      }
    });
    onProgress?.(Math.min(deviceIds.length, i + chunk.length), deviceIds.length);
  }
  return out;
}

/** Address for each stop, 400 per request. Missing answers are simply left out. */
export async function fetchAddresses(api: GeotabApi, stops: Array<{ id: string; lat: number; lng: number }>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < stops.length; i += 400) {
    const chunk = stops.slice(i, i + 400);
    try {
      const res = await apiCall<Array<{ formattedAddress?: string }>>(api, "GetAddresses", { coordinates: chunk.map((s) => ({ x: s.lng, y: s.lat })), movingAddresses: false });
      res.forEach((a, n) => {
        if (a?.formattedAddress && chunk[n]) out.set(chunk[n].id, a.formattedAddress);
      });
    } catch {
      /* addresses are a nicety — the trip list works without them */
    }
  }
  return out;
}

/** Posted road speed along one asset's travel; empty when the server can't say. */
export async function fetchSpeedLimits(api: GeotabApi, deviceId: string, from: number, to: number): Promise<SpeedLimitPoint[]> {
  try {
    const rows = await apiCall<Array<{ k?: string; v?: number }>>(api, "GetRoadMaxSpeeds", {
      deviceSearch: { id: deviceId },
      fromDate: new Date(from).toISOString(),
      toDate: new Date(to).toISOString(),
    });
    const out: SpeedLimitPoint[] = [];
    for (const r of rows ?? []) {
      const t = typeof r?.k === "string" ? Date.parse(r.k) : NaN;
      if (Number.isFinite(t) && typeof r.v === "number") out.push({ t, limit: r.v });
    }
    return out.sort((a, b) => a.t - b.t);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Shared settings (AddInData, one record per database)
// ---------------------------------------------------------------------------

export async function fetchSharedSettings(api: GeotabApi): Promise<SharedSettingsRecord | null> {
  const rows = await apiCall<Array<{ id?: string; details?: unknown }>>(api, "Get", { typeName: "AddInData", search: { addInId: ADDIN_DATA_ID }, resultsLimit: 1000 });
  return parseSettingsRows(rows);
}

export function parseSettingsRows(rows: Array<{ id?: string; details?: unknown }>): SharedSettingsRecord | null {
  let best: SharedSettingsRecord | null = null;
  for (const r of rows ?? []) {
    let d: unknown = r.details;
    if (typeof d === "string") {
      try {
        d = JSON.parse(d);
      } catch {
        continue;
      }
    }
    if (!d || typeof d !== "object" || (d as { kind?: unknown }).kind !== "settings") continue;
    const o = d as Record<string, unknown>;
    const rec: SharedSettingsRecord = { id: r.id, kind: "settings", by: typeof o.by === "string" ? o.by : "", at: typeof o.at === "string" ? o.at : "", ...clampShared(o as Partial<SharedSettings>) };
    if (!best || rec.at > best.at) best = rec;
  }
  return best;
}

export async function saveSharedSettings(api: GeotabApi, rec: SharedSettingsRecord): Promise<string> {
  const { id, ...details } = rec;
  const entity: Record<string, unknown> = { addInId: ADDIN_DATA_ID, details, groups: [{ id: "GroupCompanyId" }] };
  if (id) {
    await apiCall(api, "Set", { typeName: "AddInData", entity: { ...entity, id } });
    return id;
  }
  return apiCall<string>(api, "Add", { typeName: "AddInData", entity });
}
