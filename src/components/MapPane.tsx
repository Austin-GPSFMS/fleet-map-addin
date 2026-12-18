/**
 * The Leaflet map both views draw on: street / satellite base, zone shapes,
 * and the layer controls. The map object is handed to the parent once ready.
 */

import { useEffect, useRef, type ReactNode } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { LocalPrefs, ZoneInfo } from "../types";
import { escapeHtml } from "../utils/format";

const STREETS = { url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", attr: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors', maxNative: 19 };
const SATELLITE = {
  url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
  attr: "Imagery &copy; Esri, Maxar, Earthstar Geographics",
  maxNative: 19,
};

/** Zones drawn at once; beyond this only the ones nearest the view centre. */
const MAX_ZONES_DRAWN = 400;

interface MapPaneProps {
  prefs: LocalPrefs;
  onPrefs: (p: LocalPrefs) => void;
  zones: ZoneInfo[];
  onReady: (map: L.Map | null) => void;
  /** Extra switches for the layer box (labels, colour mode…). */
  controls?: ReactNode;
  /** Legend box, lower left. */
  legend?: ReactNode;
}

export function MapPane({ prefs, onPrefs, zones, onReady, controls, legend }: MapPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseRef = useRef<L.TileLayer | null>(null);
  const zoneLayerRef = useRef<L.LayerGroup | null>(null);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, { preferCanvas: true, zoomControl: false, worldCopyJump: true });
    L.control.zoom({ position: "topright" }).addTo(map);
    L.control.scale({ position: "bottomright", imperial: true, metric: true }).addTo(map);
    map.createPane("fm-zones").style.zIndex = "350";
    zoneLayerRef.current = L.layerGroup().addTo(map);
    map.setView([39.5, -98.35], 4);
    mapRef.current = map;
    onReadyRef.current(map);
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(containerRef.current);
    return () => {
      ro.disconnect();
      onReadyRef.current(null);
      map.remove();
      mapRef.current = null;
      baseRef.current = null;
      zoneLayerRef.current = null;
    };
  }, []);

  // Base layer.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    baseRef.current?.remove();
    const b = prefs.base === "satellite" ? SATELLITE : STREETS;
    baseRef.current = L.tileLayer(b.url, { attribution: b.attr, maxZoom: 20, maxNativeZoom: b.maxNative, crossOrigin: true }).addTo(map);
    baseRef.current.bringToBack();
  }, [prefs.base]);

  // Zones: only those touching the view, redrawn as the map moves.
  useEffect(() => {
    const map = mapRef.current;
    const layer = zoneLayerRef.current;
    if (!map || !layer) return;
    const draw = () => {
      layer.clearLayers();
      if (!prefs.showZones || !zones.length) return;
      const b = map.getBounds().pad(0.1);
      let inView = zones.filter((z) => z.bbox[2] >= b.getSouth() && z.bbox[0] <= b.getNorth() && z.bbox[3] >= b.getWest() && z.bbox[1] <= b.getEast());
      if (inView.length > MAX_ZONES_DRAWN) {
        const c = map.getCenter();
        const d = (z: ZoneInfo) => ((z.bbox[0] + z.bbox[2]) / 2 - c.lat) ** 2 + ((z.bbox[1] + z.bbox[3]) / 2 - c.lng) ** 2;
        inView = inView.sort((x, y) => d(x) - d(y)).slice(0, MAX_ZONES_DRAWN);
      }
      for (const z of inView) {
        L.polygon(z.points, { pane: "fm-zones", color: z.color, weight: 1.5, fillColor: z.color, fillOpacity: 0.15 })
          .bindTooltip(`<b>${escapeHtml(z.name)}</b><br>Zone`, { sticky: true })
          .addTo(layer);
      }
    };
    draw();
    map.on("moveend", draw);
    return () => {
      map.off("moveend", draw);
    };
  }, [zones, prefs.showZones]);

  return (
    <div className="fm-map-wrap">
      <div ref={containerRef} className="fm-map" />
      <div className="fm-layers fm-noprint">
        <div className="fm-seg" role="group" aria-label="Base map">
          {(["streets", "satellite"] as const).map((b) => (
            <button key={b} type="button" className={`fm-seg-btn${prefs.base === b ? " fm-seg-btn--on" : ""}`} aria-pressed={prefs.base === b} onClick={() => onPrefs({ ...prefs, base: b })}>
              {b === "streets" ? "Streets" : "Satellite"}
            </button>
          ))}
        </div>
        <label className="fm-check">
          <input type="checkbox" checked={prefs.showZones} onChange={(e) => onPrefs({ ...prefs, showZones: e.target.checked })} /> Zones
        </label>
        {controls}
      </div>
      {legend ? <div className="fm-legend">{legend}</div> : null}
    </div>
  );
}
