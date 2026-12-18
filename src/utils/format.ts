/** Formatting helpers. Times are shown in the browser's local time zone. */

const KM_PER_MILE = 1.609344;

export function speedText(kmh: number, metric: boolean): string {
  if (!Number.isFinite(kmh)) return "—";
  return metric ? `${Math.round(kmh)} km/h` : `${Math.round(kmh / KM_PER_MILE)} mph`;
}

export function speedValue(kmh: number, metric: boolean): number {
  return metric ? kmh : kmh / KM_PER_MILE;
}

export function distanceText(km: number, metric: boolean): string {
  if (!Number.isFinite(km)) return "—";
  const v = metric ? km : km / KM_PER_MILE;
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${metric ? "km" : "mi"}`;
}

export function durationText(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "—";
  const totalMin = Math.floor(ms / 60000);
  if (totalMin < 1) return "<1m";
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${m}m`;
}

export function timeText(t: number): string {
  return new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function dateTimeText(t: number): string {
  return new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function dayKey(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function dayLabel(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric", year: "numeric" });
}

export function agoText(t: number, now: number): string {
  const ms = now - t;
  if (ms < 60000) return "just now";
  return `${durationText(ms)} ago`;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);
}

/** "HH:MM:SS", "d.HH:MM:SS.fffffff" or a number of seconds → ms. */
export function parseTimeSpan(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v * 1000 : 0;
  if (typeof v !== "string" || !v) return 0;
  const m = /^(-)?(?:(\d+)\.)?(\d{1,2}):(\d{2}):(\d{2})(\.\d+)?$/.exec(v.trim());
  if (!m) return 0;
  const ms = ((Number(m[2] ?? 0) * 24 + Number(m[3])) * 3600 + Number(m[4]) * 60 + Number(m[5]) + Number(m[6] ?? 0)) * 1000;
  return m[1] ? -ms : Math.round(ms);
}

/** yyyy-mm-dd for <input type="date">, local. */
export function toDateInput(d: Date): string {
  return dayKey(d.getTime());
}

export function fromDateInput(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}
