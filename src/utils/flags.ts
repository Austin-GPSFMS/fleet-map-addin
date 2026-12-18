/**
 * Flag rules — pure, offline-testable.
 *
 * A flag is the coloured triangle MyGeotab used to draw beside an asset for
 * each exception rule that fired on it. Here the colour always comes from
 * the rule itself (Rule.color in the database), and a flag stays for a set
 * number of hours after its exception ends, then clears.
 */

import type { AssetState, DeviceInfo, ExceptionInfo, Flag, GeotabGroup, LiveAsset, RuleInfo, SharedSettings, StatusInfo } from "../types";

export const DEFAULT_SHARED: SharedSettings = { flagRuleIds: null, lingerHours: 12, singleFlag: false, refreshSeconds: 30 };

export const LINGER_CHOICES = [0, 1, 2, 4, 8, 12, 24, 48, 72];
export const REFRESH_CHOICES = [15, 30, 60, 120];

export function clampShared(s: Partial<SharedSettings> | null | undefined): SharedSettings {
  const n = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  return {
    flagRuleIds: Array.isArray(s?.flagRuleIds) ? s!.flagRuleIds.filter((x): x is string => typeof x === "string") : null,
    lingerHours: n(s?.lingerHours, 0, 168, DEFAULT_SHARED.lingerHours),
    singleFlag: s?.singleFlag === true,
    refreshSeconds: n(s?.refreshSeconds, 15, 600, DEFAULT_SHARED.refreshSeconds),
  };
}

/** Rule.color is {r,g,b,a} with each part 0–255. */
export function ruleColor(c: unknown): string {
  if (typeof c === "string" && c) return c;
  if (!c || typeof c !== "object") return "#6b7280";
  const o = c as Record<string, unknown>;
  const p = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(255, Math.max(0, Math.round(v))) : 0);
  return `#${[p(o.r), p(o.g), p(o.b)].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** Black or white, whichever reads on the colour. */
export function inkOn(hex: string): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return "#fff";
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h, 16));
  return (r * 299 + g * 587 + b * 114) / 1000 > 160 ? "#111827" : "#fff";
}

export function normalizeRule(raw: unknown): RuleInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !r.id) return null;
  return {
    id: r.id,
    name: typeof r.name === "string" && r.name.trim() ? r.name.trim() : r.id,
    color: ruleColor(r.color),
    baseType: typeof r.baseType === "string" ? r.baseType : "Custom",
  };
}

const refId = (v: unknown): string => (typeof v === "string" ? v : v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string" ? (v as { id: string }).id : "");

/** An exception with no end, or an end in the future, is still going. */
export function normalizeException(raw: unknown, now: number): ExceptionInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const ruleId = refId(r.rule);
  const deviceId = refId(r.device);
  const from = typeof r.activeFrom === "string" ? Date.parse(r.activeFrom) : NaN;
  if (!ruleId || !deviceId || !Number.isFinite(from)) return null;
  const end = typeof r.activeTo === "string" ? Date.parse(r.activeTo) : NaN;
  const to = Number.isFinite(end) && end <= now + 60_000 ? end : null;
  return { id: typeof r.id === "string" ? r.id : `${ruleId}|${deviceId}|${from}`, ruleId, deviceId, from, to };
}

/** Which rules are drawn as flags: the saved list, else the database's own (non-stock) rules, else all. */
export function flagRuleSet(rules: Map<string, RuleInfo>, settings: SharedSettings): Set<string> {
  if (settings.flagRuleIds) return new Set(settings.flagRuleIds.filter((id) => rules.has(id)));
  const custom = [...rules.values()].filter((r) => r.baseType !== "Stock");
  return new Set((custom.length ? custom : [...rules.values()]).map((r) => r.id));
}

/**
 * Flags for one asset: one per rule, from that rule's newest exception.
 * Shown while the exception is going and for `lingerHours` after it ends.
 * Order: ongoing first, then most recent.
 */
export function flagsFor(exceptions: ExceptionInfo[], rules: Map<string, RuleInfo>, enabled: Set<string>, settings: SharedSettings, now: number): Flag[] {
  const lingerMs = settings.lingerHours * 3600_000;
  const byRule = new Map<string, Flag>();
  for (const e of exceptions) {
    if (!enabled.has(e.ruleId)) continue;
    if (e.from > now + 60_000) continue;
    const rule = rules.get(e.ruleId);
    if (!rule) continue;
    const ongoing = e.to === null;
    if (!ongoing && now - (e.to as number) > lingerMs) continue;
    const cur = byRule.get(e.ruleId);
    if (!cur) {
      byRule.set(e.ruleId, { ruleId: e.ruleId, name: rule.name, color: rule.color, ongoing, from: e.from, to: e.to, count: 1 });
    } else {
      cur.count += 1;
      const newer = (ongoing && !cur.ongoing) || (ongoing === cur.ongoing && e.from > cur.from);
      if (newer) Object.assign(cur, { ongoing, from: e.from, to: e.to });
    }
  }
  const out = [...byRule.values()].sort((a, b) => Number(b.ongoing) - Number(a.ongoing) || (b.to ?? b.from) - (a.to ?? a.from) || a.name.localeCompare(b.name));
  return settings.singleFlag ? out.slice(0, 1) : out;
}

/**
 * Restricted Data Mode: the server answers latitude 1, longitude 1 instead of
 * the real position (seen on a live database, with Device.devicePlans
 * ["Suspend"]). Such an asset must never be drawn on the map.
 */
export function isMaskedPosition(s: StatusInfo | null): boolean {
  return !!s && s.lat === 1 && s.lng === 1;
}

export function assetState(s: StatusInfo | null, restricted = false): AssetState {
  if (restricted || isMaskedPosition(s)) return "restricted";
  if (!s || (s.lat === 0 && s.lng === 0)) return "unknown";
  if (!s.communicating) return "offline";
  return s.driving ? "driving" : "stopped";
}

export function buildLiveAssets(input: {
  devices: Map<string, DeviceInfo>;
  statuses: Map<string, StatusInfo>;
  exceptions: ExceptionInfo[];
  rules: Map<string, RuleInfo>;
  settings: SharedSettings;
  now: number;
  /** Devices on a suspended plan (Restricted Data Mode), when known. */
  restricted?: Set<string>;
}): LiveAsset[] {
  const enabled = flagRuleSet(input.rules, input.settings);
  const byDevice = new Map<string, ExceptionInfo[]>();
  for (const e of input.exceptions) {
    const list = byDevice.get(e.deviceId);
    if (list) list.push(e);
    else byDevice.set(e.deviceId, [e]);
  }
  const out: LiveAsset[] = [];
  for (const device of input.devices.values()) {
    const status = input.statuses.get(device.id) ?? null;
    out.push({ device, status, state: assetState(status, input.restricted?.has(device.id)), flags: flagsFor(byDevice.get(device.id) ?? [], input.rules, enabled, input.settings, input.now) });
  }
  return out.sort((a, b) => a.device.name.localeCompare(b.device.name, undefined, { numeric: true }));
}

/**
 * What is flagged now = what the server lists as active on each asset, plus
 * exceptions that ended recently (for the "keep a flag N hours" setting).
 *
 * An exception still going does NOT come back from Get ExceptionEvent with an
 * open end: its activeTo is the asset's latest data time. So "still going" is
 * decided only by DeviceStatusInfo.exceptionEvents; anything read separately
 * with the same id is that same exception and is dropped here.
 */
export function mergeLiveExceptions(statuses: Iterable<StatusInfo>, recent: ExceptionInfo[]): ExceptionInfo[] {
  const out: ExceptionInfo[] = [];
  const activeIds = new Set<string>();
  for (const s of statuses) {
    for (const e of s.active) {
      activeIds.add(e.id);
      out.push(e);
    }
  }
  for (const e of recent) if (!activeIds.has(e.id) && e.to !== null) out.push(e);
  return out;
}

/** Selected groups plus everything beneath them; null = no restriction. */
export function expandGroups(ids: string[], groups: Map<string, GeotabGroup>): Set<string> | null {
  if (!ids.length || ids.includes("GroupCompanyId")) return null;
  const out = new Set<string>();
  const walk = (id: string) => {
    if (out.has(id)) return;
    out.add(id);
    for (const c of groups.get(id)?.children ?? []) walk(c.id);
  };
  ids.forEach(walk);
  return out;
}

export interface LiveScope {
  groupScope: Set<string> | null;
  /** Empty = every asset. */
  selected: Set<string>;
  /** Only assets carrying one of these flags; empty = no flag filter. */
  flagFilter: Set<string>;
}

export function scopeAssets(assets: LiveAsset[], scope: LiveScope): LiveAsset[] {
  return assets.filter((a) => {
    if (scope.selected.size && !scope.selected.has(a.device.id)) return false;
    if (scope.groupScope && !a.device.groupIds.some((g) => scope.groupScope!.has(g))) return false;
    if (scope.flagFilter.size && !a.flags.some((f) => scope.flagFilter.has(f.ruleId))) return false;
    return true;
  });
}

/** Legend: every flag rule with how many of the given assets carry it. */
export function flagCounts(assets: LiveAsset[], rules: Map<string, RuleInfo>, enabled: Set<string>): Array<{ rule: RuleInfo; count: number }> {
  const counts = new Map<string, number>();
  for (const a of assets) for (const f of a.flags) counts.set(f.ruleId, (counts.get(f.ruleId) ?? 0) + 1);
  return [...enabled]
    .map((id) => rules.get(id))
    .filter((r): r is RuleInfo => !!r)
    .map((rule) => ({ rule, count: counts.get(rule.id) ?? 0 }))
    .sort((a, b) => a.rule.name.localeCompare(b.rule.name));
}

export function flagDurationText(f: Flag, now: number, fmt: (ms: number) => string): string {
  return f.ongoing ? fmt(now - f.from) : `ended ${fmt(now - (f.to as number))} ago`;
}
