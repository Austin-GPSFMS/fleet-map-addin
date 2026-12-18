import type { TripView } from "../types";
import { stoppedMs } from "./trips";

const KM_PER_MILE = 1.609344;

function cell(v: string | number): string {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const hms = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

export function tripsToCsv(trips: TripView[], metric: boolean, driverNames: Map<string, string>): string {
  const d = metric ? "km" : "mi";
  const sp = metric ? "km/h" : "mph";
  const conv = (km: number) => (metric ? km : km / KM_PER_MILE);
  const local = (t: number) => {
    const x = new Date(t);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())} ${p(x.getHours())}:${p(x.getMinutes())}:${p(x.getSeconds())}`;
  };
  const header = ["Asset", "Driver", "Start", "Stop", `Distance (${d})`, "Driving", "Idling", "Stopped after", `Max speed (${sp})`, `Avg speed (${sp})`, "Stopped at", "Stop latitude", "Stop longitude", "Exceptions"];
  const lines = [header.map(cell).join(",")];
  for (const t of trips) {
    const counts = new Map<string, number>();
    for (const e of t.exceptions) counts.set(e.name, (counts.get(e.name) ?? 0) + 1);
    lines.push(
      [
        t.assetName,
        driverNames.get(t.driverId) ?? "",
        local(t.start),
        local(t.stop),
        conv(t.distance).toFixed(2),
        hms(t.drivingMs),
        hms(t.idlingMs),
        hms(stoppedMs(t)),
        Math.round(conv(t.maxSpeed)),
        Math.round(conv(t.avgSpeed)),
        t.stopPlace,
        t.stopLat?.toFixed(6) ?? "",
        t.stopLng?.toFixed(6) ?? "",
        [...counts].map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join("; "),
      ]
        .map(cell)
        .join(",")
    );
  }
  return lines.join("\r\n");
}

export function downloadCsv(name: string, csv: string): void {
  const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
