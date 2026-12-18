/**
 * Live map: where every asset is now, with a triangle in the exception
 * rule's own colour for each rule that is active (or recently was) on it.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import { Banner, Button } from "@geotab/zenith";
import type { FaultInfo, GeotabApi, LiveAsset, LocalPrefs, ZoneInfo } from "../types";
import { fetchRecentFaults, friendlyError } from "../api/geotab";
import { flagDurationText } from "../utils/flags";
import { agoText, dateTimeText, durationText, escapeHtml, speedText } from "../utils/format";
import { MapPane } from "./MapPane";
import { FlagRow, STATE_LABEL, StateDot, Triangle, assetMarkerHtml } from "./icons";

interface LiveViewProps {
  api: GeotabApi;
  assets: LiveAsset[];
  /** Changes when the user changes what is in scope — the map re-fits then, not on every refresh. */
  scopeKey: string;
  metric: boolean;
  now: number;
  prefs: LocalPrefs;
  onPrefs: (p: LocalPrefs) => void;
  zones: ZoneInfo[];
  driverNames: Map<string, string>;
  onShowTrips: (deviceId: string) => void;
  loading: boolean;
}

/** Above this many assets in view the map draws plain dots (hover for the name) instead of full markers. */
const MAX_FULL_MARKERS = 400;
const FAULT_HOURS = 24;

type SortKey = "name" | "flags" | "status";

/** Only assets with a real position are drawn: never one in Restricted Data Mode (its coordinates are a placeholder). */
function hasPosition(a: LiveAsset): boolean {
  return a.state !== "restricted" && a.state !== "unknown" && !!a.status;
}

const LIST_FLAGS = 4;

function tooltipHtml(a: LiveAsset, metric: boolean, now: number): string {
  const s = a.status;
  const lines = [`<b>${escapeHtml(a.device.name)}</b>`];
  if (s) lines.push(`${STATE_LABEL[a.state]}${a.state === "driving" ? ` · ${speedText(s.speed, metric)}` : ""} · ${agoText(s.dateTime, now)}`);
  for (const f of a.flags) {
    lines.push(`<span class="fm-tt-flag"><i style="background:${f.color}"></i>${escapeHtml(f.name)} — ${flagDurationText(f, now, durationText)}</span>`);
  }
  return lines.join("<br>");
}

export function LiveView({ api, assets, scopeKey, metric, now, prefs, onPrefs, zones, driverNames, onShowTrips, loading }: LiveViewProps) {
  const [map, setMap] = useState<L.Map | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [sort, setSort] = useState<SortKey>("name");
  const [moveTick, setMoveTick] = useState(0);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const fittedKeyRef = useRef<string | null>(null);

  const located = useMemo(() => assets.filter(hasPosition), [assets]);
  const offMap = assets.length - located.length;
  const detail = detailId ? (assets.find((a) => a.device.id === detailId) ?? null) : null;

  useEffect(() => {
    if (!map) return;
    layerRef.current = L.layerGroup().addTo(map);
    const onMove = () => setMoveTick((n) => n + 1);
    map.on("moveend", onMove);
    return () => {
      map.off("moveend", onMove);
      layerRef.current?.remove();
      layerRef.current = null;
    };
  }, [map]);

  // Fit to the assets when the scope changes (not on every refresh — that would fight the user's panning).
  useEffect(() => {
    if (!map || !located.length || fittedKeyRef.current === scopeKey) return;
    fittedKeyRef.current = scopeKey;
    map.fitBounds(L.latLngBounds(located.map((a) => [a.status!.lat, a.status!.lng] as L.LatLngTuple)), { padding: [50, 50], maxZoom: 15 });
  }, [map, located, scopeKey]);

  // Draw the markers for what is in view.
  useEffect(() => {
    const layer = layerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();
    const b = map.getBounds().pad(0.15);
    const inView = located.filter((a) => b.contains([a.status!.lat, a.status!.lng]));
    const full = inView.length <= MAX_FULL_MARKERS;
    for (const a of inView) {
      const s = a.status!;
      const selected = a.device.id === detailId;
      let m: L.Layer;
      if (full) {
        m = L.marker([s.lat, s.lng], {
          icon: L.divIcon({ className: "fm-mk-host", html: assetMarkerHtml(a.device.name, a.state, s.bearing, a.flags, prefs.showLabels, selected), iconSize: [28, 28], iconAnchor: [14, 14] }),
          zIndexOffset: selected ? 1000 : a.flags.length ? 500 : 0,
          keyboard: false,
        });
      } else {
        const color = a.flags[0]?.color ?? (a.state === "offline" || a.state === "unknown" ? "#8a9099" : "#1a73e8");
        m = L.circleMarker([s.lat, s.lng], { radius: selected ? 8 : 5, color: "#1c2b39", weight: 1, fillColor: color, fillOpacity: 1 });
      }
      m.bindTooltip(tooltipHtml(a, metric, now), { direction: "top", offset: [0, -14], className: "fm-tt" });
      m.on("click", () => setDetailId(a.device.id));
      m.addTo(layer);
    }
  }, [map, located, detailId, prefs.showLabels, metric, now, moveTick]);

  const locate = useCallback(
    (a: LiveAsset) => {
      if (map && hasPosition(a)) map.setView([a.status!.lat, a.status!.lng], Math.max(map.getZoom(), 15));
    },
    [map]
  );

  const sorted = useMemo(() => {
    const list = [...assets];
    if (sort === "flags") list.sort((a, b) => b.flags.length - a.flags.length || a.device.name.localeCompare(b.device.name, undefined, { numeric: true }));
    if (sort === "status") {
      const rank = { driving: 0, stopped: 1, offline: 2, restricted: 3, unknown: 4 } as const;
      list.sort((a, b) => rank[a.state] - rank[b.state] || a.device.name.localeCompare(b.device.name, undefined, { numeric: true }));
    }
    return list;
  }, [assets, sort]);

  return (
    <div className="fm-body">
      <aside className="fm-side">
        {detail ? (
          <AssetDetail api={api} asset={detail} metric={metric} now={now} driverNames={driverNames} onBack={() => setDetailId(null)} onLocate={() => locate(detail)} onTrips={() => onShowTrips(detail.device.id)} />
        ) : (
          <>
            <div className="fm-side-head">
              <span>
                <b>{assets.length}</b> asset{assets.length === 1 ? "" : "s"}
                {offMap ? <span className="fm-sub">{offMap} not on the map (restricted or no position)</span> : null}
              </span>
              <label className="fm-muted">
                Sort by{" "}
                <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
                  <option value="name">Name</option>
                  <option value="flags">Flags</option>
                  <option value="status">Status</option>
                </select>
              </label>
            </div>
            <div className="fm-list">
              {sorted.slice(0, 1000).map((a) => (
                <button key={a.device.id} type="button" className="fm-row" onClick={() => { setDetailId(a.device.id); locate(a); }}>
                  <StateDot state={a.state} />
                  <span className="fm-row-main">
                    <span className="fm-row-name">{a.device.name}</span>
                    <span className="fm-sub">
                      {STATE_LABEL[a.state]}
                      {a.state === "driving" && a.status ? ` · ${speedText(a.status.speed, metric)}` : ""}
                      {a.state === "stopped" && a.status?.stateMs != null ? ` · ${durationText(a.status.stateMs)}` : ""}
                      {a.state === "offline" && a.status ? ` · last heard ${agoText(a.status.dateTime, now)}` : ""}
                      {a.state === "restricted" ? " · not shown on the map" : ""}
                    </span>
                  </span>
                  <span className="fm-row-flags">
                    <FlagRow flags={a.flags} max={LIST_FLAGS} titleOf={(f) => `${f.name} — ${flagDurationText(f, now, durationText)}`} />
                  </span>
                </button>
              ))}
              {!assets.length ? <div className="fm-empty">{loading ? "Loading assets…" : "No assets match the search, groups and flag filter above."}</div> : null}
              {sorted.length > 1000 ? <div className="fm-empty">Showing the first 1,000 — narrow it with the search or groups above.</div> : null}
            </div>
          </>
        )}
      </aside>
      <MapPane
        prefs={prefs}
        onPrefs={onPrefs}
        zones={zones}
        onReady={setMap}
        controls={
          <label className="fm-check">
            <input type="checkbox" checked={prefs.showLabels} onChange={(e) => onPrefs({ ...prefs, showLabels: e.target.checked })} /> Names
          </label>
        }
      />
    </div>
  );
}

interface AssetDetailProps {
  api: GeotabApi;
  asset: LiveAsset;
  metric: boolean;
  now: number;
  driverNames: Map<string, string>;
  onBack: () => void;
  onLocate: () => void;
  onTrips: () => void;
}

function AssetDetail({ api, asset, metric, now, driverNames, onBack, onLocate, onTrips }: AssetDetailProps) {
  const [faults, setFaults] = useState<FaultInfo[] | null>(null);
  const [faultError, setFaultError] = useState<string | null>(null);
  const id = asset.device.id;

  useEffect(() => {
    let alive = true;
    setFaults(null);
    setFaultError(null);
    fetchRecentFaults(api, id, FAULT_HOURS)
      .then((f) => alive && setFaults(f))
      .catch((e) => alive && setFaultError(friendlyError(e)));
    return () => {
      alive = false;
    };
  }, [api, id]);

  const s = asset.status;
  const restricted = asset.state === "restricted";
  const driver = s?.driverId ? driverNames.get(s.driverId) || "Driver" : "Unknown driver";
  return (
    <div className="fm-detail">
      <div className="fm-detail-head">
        <button type="button" className="fm-back" onClick={onBack} aria-label="Back to the asset list">‹</button>
        <div>
          <h3>{asset.device.name}</h3>
          <span className="fm-sub">{asset.device.serialNumber}</span>
        </div>
      </div>
      <div className="fm-detail-actions">
        <Button type="secondary" onClick={onLocate} disabled={!s || restricted}>Locate</Button>
        <Button type="secondary" onClick={onTrips}>Trips</Button>
      </div>
      {restricted ? (
        <Banner type="info" header="Restricted Data Mode">
          {asset.device.name} is in Restricted Data Mode, so its GPS coordinates are currently unavailable and it cannot be displayed on the map. Its exception events are still listed below.
        </Banner>
      ) : null}

      <section>
        <h4>Events</h4>
        {asset.flags.length ? (
          <ul className="fm-events">
            {asset.flags.map((f) => (
              <li key={f.ruleId}>
                <Triangle color={f.color} size={18} />
                <span className="fm-event-name">
                  {f.name}
                  <span className="fm-sub">
                    {f.ongoing ? `Active since ${dateTimeText(f.from)}` : `${dateTimeText(f.from)} – ${dateTimeText(f.to as number)}`}
                    {f.count > 1 ? ` · ${f.count} times` : ""}
                  </span>
                </span>
                <span className="fm-event-time">{flagDurationText(f, now, durationText)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="fm-muted">No flagged exception rules on this asset right now.</p>
        )}
      </section>

      <section>
        <h4>Status</h4>
        <dl className="fm-kv">
          <dt>State</dt>
          <dd>
            {STATE_LABEL[asset.state]}
            {s?.stateMs != null && (asset.state === "driving" || asset.state === "stopped") ? ` for ${durationText(s.stateMs)}` : ""}
          </dd>
          {s ? (
            <>
              {restricted ? null : (
                <>
                  <dt>Speed</dt>
                  <dd>{speedText(s.speed, metric)}</dd>
                </>
              )}
              <dt>Last update</dt>
              <dd>{dateTimeText(s.dateTime)} ({agoText(s.dateTime, now)})</dd>
              <dt>Driver</dt>
              <dd>{driver}</dd>
              <dt>Position</dt>
              <dd>{restricted ? "Unavailable (Restricted Data Mode)" : `${s.lat.toFixed(5)}, ${s.lng.toFixed(5)}`}</dd>
            </>
          ) : null}
        </dl>
      </section>

      <section>
        <h4>Engine faults, last {FAULT_HOURS} hours</h4>
        {faultError ? <p className="fm-muted">Couldn't read faults: {faultError}</p> : null}
        {!faultError && faults === null ? <p className="fm-muted">Loading…</p> : null}
        {faults && !faults.length ? <p className="fm-muted">None.</p> : null}
        {faults?.length ? (
          <ul className="fm-faults">
            {faults.map((f) => (
              <li key={f.id}>
                <span>
                  {f.name}
                  <span className="fm-sub">
                    {f.code ? `Code ${f.code} · ` : ""}
                    {dateTimeText(f.dateTime)}
                  </span>
                </span>
                {f.state ? <span className={`fm-pill fm-pill--${f.state.toLowerCase()}`}>{f.state}</span> : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}
