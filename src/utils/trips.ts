/**
 * Trips history rules — pure, offline-testable: API shapes → trips with
 * their path, the exceptions that happened on them and where they ended.
 */

import type { ExceptionInfo, LogPoint, RuleInfo, SpeedLimitPoint, TripException, TripRaw, TripView, ZoneInfo } from "../types";
import { dayKey, parseTimeSpan } from "./format";

/** Asset colours on the map when several assets are shown (colour-blind-safe set). */
export const ASSET_COLORS = ["#0072b2", "#d55e00", "#009e73", "#cc79a7", "#e69f00", "#56b4e9", "#7b3294", "#8c510a", "#1b7837", "#c51b7d"];

/** Speed bands in the user's unit (mph or km/h). */
export const SPEED_BANDS: Array<{ max: number; color: string }> = [
  { max: 25, color: "#2c7bb6" },
  { max: 45, color: "#1a9850" },
  { max: 65, color: "#f4a100" },
  { max: Infinity, color: "#d7191c" },
];

export function speedBand(value: number): number {
  for (let i = 0; i < SPEED_BANDS.length; i++) if (value < SPEED_BANDS[i].max) return i;
  return SPEED_BANDS.length - 1;
}

export function speedBandLabels(metric: boolean): string[] {
  const u = metric ? "km/h" : "mph";
  return SPEED_BANDS.map((b, i) => (i === 0 ? `under ${b.max} ${u}` : b.max === Infinity ? `${SPEED_BANDS[i - 1].max}+ ${u}` : `${SPEED_BANDS[i - 1].max}–${b.max} ${u}`));
}

const refId = (v: unknown): string => (typeof v === "string" ? v : v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string" ? (v as { id: string }).id : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const time = (v: unknown): number => (typeof v === "string" ? Date.parse(v) : NaN);

export function normalizeTrip(raw: unknown): TripRaw | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const deviceId = refId(r.device);
  const start = time(r.start);
  const stop = time(r.stop);
  if (!deviceId || !Number.isFinite(start) || !Number.isFinite(stop)) return null;
  const next = time(r.nextTripStart);
  const sp = r.stopPoint as { x?: unknown; y?: unknown } | undefined;
  const hasPoint = sp && typeof sp.x === "number" && typeof sp.y === "number" && !(sp.x === 0 && sp.y === 0);
  const driverId = refId(r.driver);
  return {
    id: typeof r.id === "string" ? r.id : `${deviceId}|${start}`,
    deviceId,
    driverId: driverId === "UnknownDriverId" ? "" : driverId,
    start,
    stop,
    nextStart: Number.isFinite(next) && next > stop ? next : null,
    distance: num(r.distance),
    drivingMs: parseTimeSpan(r.drivingDuration) || Math.max(0, stop - start),
    idlingMs: parseTimeSpan(r.idlingDuration),
    stopMs: parseTimeSpan(r.stopDuration),
    maxSpeed: num(r.maximumSpeed),
    avgSpeed: num(r.averageSpeed),
    stopLat: hasPoint ? (sp!.y as number) : null,
    stopLng: hasPoint ? (sp!.x as number) : null,
  };
}

export function normalizeLog(raw: unknown): LogPoint | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const t = time(r.dateTime);
  if (!Number.isFinite(t) || typeof r.latitude !== "number" || typeof r.longitude !== "number") return null;
  if (r.latitude === 0 && r.longitude === 0) return null;
  return { t, lat: r.latitude, lng: r.longitude, speed: num(r.speed) };
}

/** First index with t >= target (points sorted by t). */
export function lowerBound(points: Array<{ t: number }>, target: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function slicePoints(points: LogPoint[], from: number, to: number): LogPoint[] {
  return points.slice(lowerBound(points, from), lowerBound(points, to + 1));
}

export function pointInPolygon(lat: number, lng: number, pts: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [yi, xi] = pts[i];
    const [yj, xj] = pts[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function zonesAt(lat: number, lng: number, zones: ZoneInfo[]): string[] {
  const out: string[] = [];
  for (const z of zones) {
    if (lat < z.bbox[0] || lat > z.bbox[2] || lng < z.bbox[1] || lng > z.bbox[3]) continue;
    if (pointInPolygon(lat, lng, z.points)) out.push(z.name);
  }
  return out;
}

export function normalizeZone(raw: unknown, colorOf: (c: unknown) => string): ZoneInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !Array.isArray(r.points)) return null;
  const points: Array<[number, number]> = [];
  for (const p of r.points as Array<{ x?: unknown; y?: unknown }>) if (p && typeof p.x === "number" && typeof p.y === "number") points.push([p.y, p.x]);
  if (points.length < 3) return null;
  let minLat = 90, minLng = 180, maxLat = -90, maxLng = -180;
  for (const [la, ln] of points) {
    if (la < minLat) minLat = la;
    if (la > maxLat) maxLat = la;
    if (ln < minLng) minLng = ln;
    if (ln > maxLng) maxLng = ln;
  }
  return { id: r.id, name: typeof r.name === "string" && r.name.trim() ? r.name.trim() : r.id, color: colorOf(r.fillColor), points, bbox: [minLat, minLng, maxLat, maxLng] };
}

export interface BuildTripsInput {
  trips: TripRaw[];
  /** Per device, sorted by time. */
  logs: Map<string, LogPoint[]>;
  exceptions: ExceptionInfo[];
  rules: Map<string, RuleInfo>;
  zones: ZoneInfo[];
  /** Address per trip id (optional). */
  addresses: Map<string, string>;
  assetNames: Map<string, string>;
  /** Order of the selected assets — decides their colours. */
  assetOrder: string[];
  from: number;
  to: number;
}

export function buildTrips(input: BuildTripsInput): TripView[] {
  const excByDevice = new Map<string, ExceptionInfo[]>();
  for (const e of input.exceptions) {
    const list = excByDevice.get(e.deviceId);
    if (list) list.push(e);
    else excByDevice.set(e.deviceId, [e]);
  }
  const out: TripView[] = [];
  for (const t of input.trips) {
    if (t.stop < input.from || t.start > input.to) continue;
    const logs = input.logs.get(t.deviceId) ?? [];
    const points = slicePoints(logs, t.start, t.stop);
    const exceptions: TripException[] = [];
    for (const e of excByDevice.get(t.deviceId) ?? []) {
      const eTo = e.to ?? t.stop;
      if (e.from > t.stop || eTo < t.start) continue;
      const rule = input.rules.get(e.ruleId);
      if (!rule) continue;
      const a = Math.max(e.from, t.start);
      const b = Math.min(eTo, t.stop);
      let pts = slicePoints(points, a, b);
      // A momentary exception between two GPS points: pin it to the nearest point.
      if (!pts.length && points.length) {
        const i = Math.min(points.length - 1, lowerBound(points, a));
        pts = [points[i]];
      }
      exceptions.push({ id: e.id, ruleId: e.ruleId, name: rule.name, color: rule.color, from: a, to: b, points: pts });
    }
    exceptions.sort((x, y) => x.from - y.from);
    const last = points[points.length - 1];
    const stopLat = t.stopLat ?? last?.lat ?? null;
    const stopLng = t.stopLng ?? last?.lng ?? null;
    const inZones = stopLat != null && stopLng != null ? zonesAt(stopLat, stopLng, input.zones) : [];
    const idx = Math.max(0, input.assetOrder.indexOf(t.deviceId));
    out.push({
      ...t,
      stopLat,
      stopLng,
      key: `${t.deviceId}|${t.start}`,
      assetName: input.assetNames.get(t.deviceId) ?? t.deviceId,
      assetColor: ASSET_COLORS[idx % ASSET_COLORS.length],
      points,
      exceptions,
      stopPlace: inZones.length ? inZones.join(", ") : (input.addresses.get(t.id) ?? ""),
      day: dayKey(t.start),
    });
  }
  return out.sort((a, b) => a.start - b.start || a.assetName.localeCompare(b.assetName));
}

/** Time stopped after the trip, until the next one starts (or the API's own figure). */
export function stoppedMs(t: TripRaw): number {
  if (t.nextStart) return t.nextStart - t.stop;
  return t.stopMs;
}

export interface TripTotals {
  trips: number;
  distance: number;
  drivingMs: number;
  idlingMs: number;
  maxSpeed: number;
  exceptions: number;
}

export function totals(trips: TripView[]): TripTotals {
  const out: TripTotals = { trips: trips.length, distance: 0, drivingMs: 0, idlingMs: 0, maxSpeed: 0, exceptions: 0 };
  for (const t of trips) {
    out.distance += t.distance;
    out.drivingMs += t.drivingMs;
    out.idlingMs += t.idlingMs;
    out.maxSpeed = Math.max(out.maxSpeed, t.maxSpeed);
    out.exceptions += t.exceptions.length;
  }
  return out;
}

/** Consecutive points in the same speed band become one polyline (bands share their boundary point). */
export function speedSegments(points: LogPoint[], toUnit: (kmh: number) => number): Array<{ band: number; points: LogPoint[] }> {
  const out: Array<{ band: number; points: LogPoint[] }> = [];
  if (points.length < 2) return out;
  let cur: { band: number; points: LogPoint[] } | null = null;
  for (let i = 1; i < points.length; i++) {
    const band = speedBand(toUnit(Math.max(points[i - 1].speed, points[i].speed)));
    if (!cur || cur.band !== band) {
      cur = { band, points: [points[i - 1], points[i]] };
      out.push(cur);
    } else cur.points.push(points[i]);
  }
  return out;
}

/** Posted limit in force at a moment (limits sorted by time); 0 = unknown. */
export function limitAt(limits: SpeedLimitPoint[], t: number): number {
  if (!limits.length) return 0;
  const i = lowerBound(limits, t + 1) - 1;
  return i >= 0 && limits[i].limit > 0 ? limits[i].limit : 0;
}

/** Nearest logged point to a position, by squared degrees (fine at hover scale). */
export function nearestPoint(points: LogPoint[], lat: number, lng: number): LogPoint | null {
  let best: LogPoint | null = null;
  let bestD = Infinity;
  const k = Math.cos((lat * Math.PI) / 180);
  for (const p of points) {
    const d = (p.lat - lat) ** 2 + ((p.lng - lng) * k) ** 2;
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

export interface RangeSel {
  kind: "today" | "yesterday" | "last7" | "custom";
  /** yyyy-mm-dd, local — custom only */
  from?: string;
  to?: string;
}

export const MAX_RANGE_DAYS = 31;
export const MAX_HISTORY_ASSETS = 25;

export function resolveRange(sel: RangeSel, now: Date): { from: Date; to: Date; label: string } | { error: string } {
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const today = startOfDay(now);
  const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  if (sel.kind === "today") return { from: today, to: now, label: "today" };
  if (sel.kind === "yesterday") return { from: addDays(today, -1), to: new Date(today.getTime() - 1), label: "yesterday" };
  if (sel.kind === "last7") return { from: addDays(today, -6), to: now, label: "last 7 days" };
  const parse = (s?: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? "");
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  };
  const a = parse(sel.from);
  const b = parse(sel.to);
  if (!a || !b) return { error: "Pick both a from and a to date." };
  if (a > b) return { error: "The from date must be on or before the to date." };
  if (a > now) return { error: "The from date is in the future." };
  const end = new Date(Math.min(addDays(b, 1).getTime() - 1, now.getTime()));
  if ((end.getTime() - a.getTime()) / 86400_000 > MAX_RANGE_DAYS) return { error: `Pick ${MAX_RANGE_DAYS} days or fewer.` };
  const f = (d: Date) => d.toLocaleDateString([], { month: "short", day: "numeric" });
  return { from: a, to: end, label: a.getTime() === startOfDay(end).getTime() ? f(a) : `${f(a)} – ${f(end)}` };
}
