/**
 * Trips history: the trips of the selected assets for a period — list on
 * the left, the driven path on the map with speed colouring, the exceptions
 * that happened along it, and where and how long each stop was.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import { Banner, Button } from "@geotab/zenith";
import type { DeviceInfo, ExceptionInfo, GeotabApi, LocalPrefs, LogPoint, RuleInfo, SpeedLimitPoint, TripRaw, TripView, ZoneInfo } from "../types";
import { fetchAddresses, fetchPaths, fetchSpeedLimits, fetchTripList, friendlyError, mergePoints, pathWindows } from "../api/geotab";
import { dateTimeText, dayKey, dayLabel, distanceText, durationText, escapeHtml, speedText, speedValue, timeText, toDateInput } from "../utils/format";
import { MAX_HISTORY_ASSETS, SPEED_BANDS, buildTrips, limitAt, nearestPoint, resolveRange, speedBandLabels, speedSegments, stoppedMs, totals, zonesAt, type RangeSel } from "../utils/trips";
import { downloadCsv, tripsToCsv } from "../utils/csv";
import { MapPane } from "./MapPane";
import { Triangle, triangleSvg } from "./icons";

interface HistoryViewProps {
  api: GeotabApi;
  devices: Map<string, DeviceInfo>;
  /** Assets in Restricted Data Mode — no GPS, so no path. */
  restrictedIds: string[];
  /** Selected assets, in the order they were picked. */
  selectedIds: string[];
  rules: Map<string, RuleInfo>;
  /** The rules ticked in Settings — only their exceptions are listed and drawn. */
  enabledRules: Set<string>;
  zones: ZoneInfo[];
  metric: boolean;
  prefs: LocalPrefs;
  onPrefs: (p: LocalPrefs) => void;
  driverNames: Map<string, string>;
  ensureDrivers: (ids: string[]) => void;
  /** Bumped by Refresh. */
  reloadNonce: number;
}

const PRESETS: Array<{ label: string; sel: RangeSel }> = [
  { label: "Today", sel: { kind: "today" } },
  { label: "Yesterday", sel: { kind: "yesterday" } },
  { label: "Last 7 days", sel: { kind: "last7" } },
];

/** Re-fit the map once this many path batches are in, so the newest day is framed early. */
const PATHS_FIRST_FIT = 4;

interface Raw {
  trips: TripRaw[];
  exceptions: ExceptionInfo[];
  ids: string[];
  from: number;
  to: number;
  label: string;
}

export function HistoryView({ api, devices, restrictedIds, selectedIds, rules, enabledRules, zones, metric, prefs, onPrefs, driverNames, ensureDrivers, reloadNonce }: HistoryViewProps) {
  const [map, setMap] = useState<L.Map | null>(null);
  const [range, setRange] = useState<RangeSel>({ kind: "today" });
  const [customFrom, setCustomFrom] = useState(() => toDateInput(new Date()));
  const [customTo, setCustomTo] = useState(() => toDateInput(new Date()));
  const [raw, setRaw] = useState<Raw | null>(null);
  const [logs, setLogs] = useState<Map<string, LogPoint[]>>(new Map());
  const [addresses, setAddresses] = useState<Map<string, string>>(new Map());
  const [paths, setPaths] = useState<{ done: number; total: number } | null>(null);
  const [truncated, setTruncated] = useState<string[]>([]);
  const [limits, setLimits] = useState<Map<string, SpeedLimitPoint[]>>(new Map());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [fitNonce, setFitNonce] = useState(0);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const hoverRef = useRef<L.Tooltip | null>(null);
  const runRef = useRef(0);
  /** Set once the user pans or zooms after a load — the map then stops re-fitting itself. */
  const userMoved = useRef(false);

  const idsKey = selectedIds.join(",");
  const tooMany = selectedIds.length > MAX_HISTORY_ASSETS;
  const rangeKey = range.kind === "custom" ? `c|${range.from}|${range.to}` : range.kind;
  const rangeProblem = useMemo(() => {
    const r = resolveRange(range, new Date());
    return "error" in r ? r.error : null;
  }, [range]);

  /**
   * Load in the order the screen needs it:
   *   1. trips + exceptions (one small request) → the list and the stops show at once;
   *   2. the GPS path, only for the days that have trips, newest day first, drawn as it arrives;
   *   3. addresses and posted limits.
   */
  useEffect(() => {
    if (!selectedIds.length || tooMany || rangeProblem) {
      runRef.current += 1;
      setRaw(null);
      setBusy(null);
      setPaths(null);
      return;
    }
    const run = ++runRef.current;
    const live = () => run === runRef.current;
    const timer = window.setTimeout(async () => {
      const r = resolveRange(range, new Date());
      if ("error" in r) return;
      setBusy("Loading trips…");
      setError(null);
      try {
        const ids = selectedIds.filter((id) => devices.has(id));
        const data = await fetchTripList(api, ids, r.from, r.to);
        if (!live()) return;
        userMoved.current = false;
        setRaw({ trips: data.trips, exceptions: data.exceptions, ids, from: r.from.getTime(), to: r.to.getTime(), label: r.label });
        setLogs(new Map());
        setAddresses(new Map());
        setLimits(new Map());
        setTruncated([]);
        setActiveKey(null);
        setBusy(null);
        setFitNonce((n) => n + 1);
        ensureDrivers(data.trips.map((t) => t.driverId).filter(Boolean));

        const windows = pathWindows(data.trips, dayKey);
        if (windows.length) setPaths({ done: 0, total: windows.length });
        const cut = await fetchPaths(api, windows, (points, done, total) => {
          if (!live()) return false;
          setLogs((held) => mergePoints(held, points));
          setPaths({ done, total });
          if (done === PATHS_FIRST_FIT || done === total) setFitNonce((n) => n + 1);
        });
        if (!live()) return;
        setPaths(null);
        setTruncated(cut);

        const needAddress = data.trips.filter((t) => t.stopLat != null && t.stopLng != null && !zonesAt(t.stopLat, t.stopLng, zones).length).map((t) => ({ id: t.id, lat: t.stopLat as number, lng: t.stopLng as number }));
        if (needAddress.length) {
          const found = await fetchAddresses(api, needAddress);
          if (!live()) return;
          setAddresses(found);
        }
        const lim = new Map<string, SpeedLimitPoint[]>();
        for (const id of ids) {
          if (!data.trips.some((t) => t.deviceId === id)) continue;
          lim.set(id, await fetchSpeedLimits(api, id, r.from.getTime(), r.to.getTime()));
          if (!live()) return;
        }
        setLimits(lim);
      } catch (e) {
        if (!live()) return;
        setError(friendlyError(e));
        setBusy(null);
        setPaths(null);
      }
    }, 250);
    return () => window.clearTimeout(timer);
    // devices/rules/zones are stable for the life of the page; reloadNonce forces a re-read.
  }, [api, idsKey, rangeKey, tooMany, rangeProblem, reloadNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const trips = useMemo<TripView[]>(() => {
    if (!raw) return [];
    return buildTrips({ trips: raw.trips, logs, exceptions: raw.exceptions.filter((e) => enabledRules.has(e.ruleId)), rules, zones, addresses, assetNames: new Map(raw.ids.map((id) => [id, devices.get(id)?.name ?? id])), assetOrder: raw.ids, from: raw.from, to: raw.to });
  }, [raw, logs, addresses, rules, enabledRules, zones, devices]);

  useEffect(() => {
    if (!map) return;
    const moved = () => {
      userMoved.current = true;
    };
    const el = map.getContainer();
    el.addEventListener("mousedown", moved);
    el.addEventListener("wheel", moved, { passive: true });
    el.addEventListener("touchstart", moved, { passive: true });
    return () => {
      el.removeEventListener("mousedown", moved);
      el.removeEventListener("wheel", moved);
      el.removeEventListener("touchstart", moved);
    };
  }, [map]);

  useEffect(() => {
    if (!map) return;
    layerRef.current = L.layerGroup().addTo(map);
    hoverRef.current = L.tooltip({ direction: "top", offset: [0, -8], className: "fm-tt" });
    return () => {
      layerRef.current?.remove();
      layerRef.current = null;
    };
  }, [map]);

  const multi = selectedIds.length > 1;
  const colorBy = prefs.colorBy;

  // Draw.
  useEffect(() => {
    const layer = layerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();
    hoverRef.current?.remove();
    const toUnit = (kmh: number) => speedValue(kmh, metric);
    const stopNo = new Map<string, number>();
    for (const t of trips) {
      const dim = activeKey !== null && activeKey !== t.key;
      const opacity = dim ? 0.25 : 1;
      const latlngs = t.points.map((p) => [p.lat, p.lng] as L.LatLngTuple);
      if (latlngs.length >= 2) {
        L.polyline(latlngs, { color: "#fff", weight: 7, opacity: dim ? 0.2 : 0.9, interactive: false }).addTo(layer);
        if (colorBy === "speed") {
          for (const seg of speedSegments(t.points, toUnit)) {
            L.polyline(seg.points.map((p) => [p.lat, p.lng] as L.LatLngTuple), { color: SPEED_BANDS[seg.band].color, weight: 4, opacity, interactive: false }).addTo(layer);
          }
        } else {
          L.polyline(latlngs, { color: t.assetColor, weight: 4, opacity, interactive: false }).addTo(layer);
        }
        // Exceptions along the path, in the rule's colour.
        for (const e of t.exceptions) {
          // A rule that is on for (nearly) the whole trip — "Ignition ON", "After hours" — gets its triangle only;
          // painting it would hide the speed colours under one solid line.
          const wholeTrip = e.to - e.from >= 0.9 * (t.stop - t.start);
          if (e.points.length >= 2 && !wholeTrip) {
            const ll = e.points.map((p) => [p.lat, p.lng] as L.LatLngTuple);
            L.polyline(ll, { color: "#1c2b39", weight: 10, opacity: dim ? 0.15 : 0.9, interactive: false }).addTo(layer);
            L.polyline(ll, { color: e.color, weight: 7, opacity, interactive: false }).addTo(layer);
          }
          const at = e.points[0];
          if (at) {
            L.marker([at.lat, at.lng], { icon: L.divIcon({ className: "fm-exc-host", html: triangleSvg(e.color, 20), iconSize: [20, 20], iconAnchor: [10, 18] }), opacity: dim ? 0.35 : 1, zIndexOffset: 400 })
              .bindTooltip(`<b>${escapeHtml(e.name)}</b><br>${escapeHtml(t.assetName)}<br>${timeText(e.from)}${e.to - e.from >= 60_000 ? ` – ${timeText(e.to)} (${durationText(e.to - e.from)})` : ""}`, { direction: "top", offset: [0, -16], className: "fm-tt" })
              .on("click", () => setActiveKey(t.key))
              .addTo(layer);
          }
        }
        // Wide invisible line that takes the mouse: hover for time / speed, click to select.
        const hit = L.polyline(latlngs, { color: "#000", weight: 16, opacity: 0 }).addTo(layer);
        hit.on("mousemove", (ev: L.LeafletMouseEvent) => {
          const p = nearestPoint(t.points, ev.latlng.lat, ev.latlng.lng);
          const tip = hoverRef.current;
          if (!p || !tip) return;
          const limit = limitAt(limits.get(t.deviceId) ?? [], p.t);
          const over = limit > 0 && p.speed > limit + 1;
          tip
            .setLatLng([p.lat, p.lng])
            .setContent(
              `<b>${escapeHtml(t.assetName)}</b><br>${dateTimeText(p.t)}<br>${speedText(p.speed, metric)}` +
                (limit > 0 ? ` · limit ${speedText(limit, metric)}${over ? ` <b class="fm-over">+${Math.round(speedValue(p.speed - limit, metric))}</b>` : ""}` : "")
            )
            .addTo(map);
        });
        hit.on("mouseout", () => hoverRef.current?.remove());
        hit.on("click", () => setActiveKey((k) => (k === t.key ? null : t.key)));
      }
      if (t.stopLat != null && t.stopLng != null) {
        const n = (stopNo.get(t.deviceId) ?? 0) + 1;
        stopNo.set(t.deviceId, n);
        const stopped = stoppedMs(t);
        L.marker([t.stopLat, t.stopLng], {
          icon: L.divIcon({ className: "fm-stop-host", html: `<div class="fm-stop" style="border-color:${multi ? t.assetColor : "#1c2b39"}">${n}</div>`, iconSize: [22, 22], iconAnchor: [11, 11] }),
          opacity: dim ? 0.35 : 1,
          zIndexOffset: 300,
        })
          .bindTooltip(
            `<b>Stop ${n} — ${escapeHtml(t.assetName)}</b><br>` +
              (t.stopPlace ? `${escapeHtml(t.stopPlace)}<br>` : "") +
              `Arrived ${dateTimeText(t.stop)}` +
              (stopped > 0 ? `<br>Stopped ${durationText(stopped)}` : "") +
              (t.idlingMs > 0 ? `<br>Idling ${durationText(t.idlingMs)}` : ""),
            { direction: "top", offset: [0, -12], className: "fm-tt" }
          )
          .on("click", () => setActiveKey(t.key))
          .addTo(layer);
      }
    }
  }, [map, trips, activeKey, colorBy, metric, limits, multi]);

  // Fit: after the trip list lands and again once paths are in (unless the user has moved the map); the one trip when selected.
  useEffect(() => {
    if (!map || !trips.length) return;
    if (!activeKey && userMoved.current) return;
    const src = activeKey ? trips.filter((t) => t.key === activeKey) : trips;
    const pts: L.LatLngTuple[] = [];
    for (const t of src) {
      for (const p of t.points) pts.push([p.lat, p.lng]);
      if (t.stopLat != null && t.stopLng != null) pts.push([t.stopLat, t.stopLng]);
    }
    if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [50, 50], maxZoom: 16 });
  }, [map, fitNonce, activeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const restrictedSelected = selectedIds.filter((id) => restrictedIds.includes(id)).map((id) => devices.get(id)?.name ?? id);
  const sum = useMemo(() => totals(trips), [trips]);
  const days = useMemo(() => {
    const m = new Map<string, TripView[]>();
    for (const t of trips) {
      const list = m.get(t.day);
      if (list) list.push(t);
      else m.set(t.day, [t]);
    }
    return [...m.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));
  }, [trips]);

  const exportCsv = useCallback(() => {
    downloadCsv(`trips-${toDateInput(new Date())}.csv`, tripsToCsv(trips, metric, driverNames));
  }, [trips, metric, driverNames]);

  const applyCustom = () => setRange({ kind: "custom", from: customFrom, to: customTo });
  const bandLabels = speedBandLabels(metric);
  const usedRules = useMemo(() => {
    const m = new Map<string, { name: string; color: string }>();
    for (const t of trips) for (const e of t.exceptions) m.set(e.ruleId, { name: e.name, color: e.color });
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [trips]);
  const assetLegend = useMemo(() => {
    const m = new Map<string, { name: string; color: string }>();
    for (const t of trips) m.set(t.deviceId, { name: t.assetName, color: t.assetColor });
    return [...m.values()];
  }, [trips]);

  return (
    <>
      <div className="fm-subbar fm-noprint">
        <div className="fm-seg" role="group" aria-label="Period">
          {PRESETS.map((p) => (
            <button key={p.label} type="button" className={`fm-seg-btn${range.kind === p.sel.kind ? " fm-seg-btn--on" : ""}`} aria-pressed={range.kind === p.sel.kind} onClick={() => setRange(p.sel)}>
              {p.label}
            </button>
          ))}
        </div>
        <span className={`fm-dates${range.kind === "custom" ? " fm-dates--on" : ""}`}>
          <input type="date" aria-label="From date" value={customFrom} max={toDateInput(new Date())} onChange={(e) => setCustomFrom(e.target.value)} />
          <span>to</span>
          <input type="date" aria-label="To date" value={customTo} max={toDateInput(new Date())} onChange={(e) => setCustomTo(e.target.value)} />
          <Button type="secondary" onClick={applyCustom}>Show dates</Button>
        </span>
        <span className="fm-spacer" />
        <span className="fm-muted">Colour path by</span>
        <div className="fm-seg" role="group" aria-label="Colour path by">
          {(["speed", "asset"] as const).map((c) => (
            <button key={c} type="button" className={`fm-seg-btn${colorBy === c ? " fm-seg-btn--on" : ""}`} aria-pressed={colorBy === c} onClick={() => onPrefs({ ...prefs, colorBy: c })}>
              {c === "speed" ? "Speed" : "Asset"}
            </button>
          ))}
        </div>
        <Button type="secondary" onClick={exportCsv} disabled={!trips.length}>Export CSV</Button>
        <Button type="secondary" onClick={() => window.print()} disabled={!trips.length}>Print</Button>
      </div>

      {error ? (
        <Banner type="error" header="Couldn't load trips">
          {error}
        </Banner>
      ) : null}
      {restrictedSelected.length ? (
        <Banner type="info" header="Restricted Data Mode">
          {restrictedSelected.join(", ")} {restrictedSelected.length === 1 ? "is" : "are"} in Restricted Data Mode, so GPS coordinates are unavailable and no path can be drawn for {restrictedSelected.length === 1 ? "it" : "them"}.
        </Banner>
      ) : null}
      {truncated.length ? (
        <Banner type="warning" header="Path may be incomplete">
          {truncated.map((id) => devices.get(id)?.name ?? id).join(", ")} returned the maximum number of GPS points for one day. Part of that day's path may be missing.
        </Banner>
      ) : null}

      <div className="fm-body">
        <aside className="fm-side">
          <div className="fm-side-head">
            {trips.length ? (
              <span className="fm-totals">
                <b>{sum.trips}</b> trip{sum.trips === 1 ? "" : "s"} · <b>{distanceText(sum.distance, metric)}</b> · {durationText(sum.drivingMs)} driving
                {sum.idlingMs > 0 ? ` · ${durationText(sum.idlingMs)} idling` : ""}
                {sum.exceptions ? ` · ${sum.exceptions} exception${sum.exceptions === 1 ? "" : "s"}` : ""}
              </span>
            ) : (
              <span className="fm-muted">Trips history</span>
            )}
            {activeKey ? (
              <button type="button" className="fm-link" onClick={() => setActiveKey(null)}>Show all</button>
            ) : null}
          </div>
          <div className="fm-list">
            {busy ? <div className="fm-empty fm-progress">{busy}</div> : null}
            {paths ? <div className="fm-paths fm-progress">Drawing paths… {paths.done} of {paths.total}</div> : null}
            {!selectedIds.length ? <div className="fm-empty">Pick one or more assets in the search box above to see their trips.</div> : null}
            {tooMany ? <div className="fm-empty">Trips history shows up to {MAX_HISTORY_ASSETS} assets at a time — {selectedIds.length} are selected. Remove a few in the search box above.</div> : null}
            {rangeProblem && selectedIds.length ? <div className="fm-empty">{rangeProblem}</div> : null}
            {!busy && raw && !trips.length ? <div className="fm-empty">No trips for {raw.label}.</div> : null}
            {days.map(([day, list]) => (
              <div key={day} className="fm-day">
                <div className="fm-day-head">
                  <span>{dayLabel(day)}</span>
                  <span className="fm-muted">{list.length} trip{list.length === 1 ? "" : "s"} · {distanceText(list.reduce((n, t) => n + t.distance, 0), metric)}</span>
                </div>
                {list.map((t) => {
                  const stopped = stoppedMs(t);
                  const driver = t.driverId ? driverNames.get(t.driverId) : "";
                  return (
                    <button key={t.key} type="button" className={`fm-trip${activeKey === t.key ? " fm-trip--on" : ""}`} aria-pressed={activeKey === t.key} onClick={() => setActiveKey((k) => (k === t.key ? null : t.key))}>
                      <span className="fm-trip-bar" style={{ background: multi ? t.assetColor : "#25477b" }} />
                      <span className="fm-trip-main">
                        <span className="fm-trip-top">
                          <b>{timeText(t.start)} – {timeText(t.stop)}</b>
                          <span>{distanceText(t.distance, metric)}</span>
                        </span>
                        {multi ? <span className="fm-trip-asset">{t.assetName}</span> : null}
                        <span className="fm-sub">
                          {durationText(t.drivingMs)} driving · max {speedText(t.maxSpeed, metric)}
                          {t.idlingMs > 0 ? ` · idling ${durationText(t.idlingMs)}` : ""}
                          {driver ? ` · ${driver}` : ""}
                        </span>
                        <span className="fm-sub">
                          {t.stopPlace ? `Stopped at ${t.stopPlace}` : "Stopped"}
                          {stopped > 0 ? ` for ${durationText(stopped)}` : ""}
                        </span>
                        {t.exceptions.length ? (
                          <span className="fm-trip-exc">
                            {t.exceptions.map((e) => (
                              <span key={e.id} className="fm-exc">
                                <Triangle color={e.color} size={14} />
                                {e.name} <span className="fm-muted">{timeText(e.from)}</span>
                              </span>
                            ))}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </aside>
        <MapPane
          prefs={prefs}
          onPrefs={onPrefs}
          zones={zones}
          onReady={setMap}
          legend={
            trips.length ? (
              <>
                {colorBy === "speed" ? (
                  <div className="fm-legend-row">
                    {SPEED_BANDS.map((b, i) => (
                      <span key={b.color} className="fm-legend-item">
                        <i className="fm-line" style={{ background: b.color }} />
                        {bandLabels[i]}
                      </span>
                    ))}
                  </div>
                ) : (
                  <div className="fm-legend-row">
                    {assetLegend.map((a) => (
                      <span key={a.name} className="fm-legend-item">
                        <i className="fm-line" style={{ background: a.color }} />
                        {a.name}
                      </span>
                    ))}
                  </div>
                )}
                {usedRules.length ? (
                  <div className="fm-legend-row">
                    {usedRules.map((r) => (
                      <span key={r.name} className="fm-legend-item">
                        <Triangle color={r.color} size={14} />
                        {r.name}
                      </span>
                    ))}
                  </div>
                ) : null}
              </>
            ) : null
          }
        />
      </div>
    </>
  );
}
