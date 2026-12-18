/**
 * The flag triangle and asset markers, as SVG strings (Leaflet divIcons take
 * HTML) and as a React component for lists.
 */

import { inkOn } from "../utils/flags";
import type { AssetState, Flag } from "../types";
import { escapeHtml } from "../utils/format";

/** Triangle in the rule's colour, with a thin dark edge so pale colours (yellow) still read on the map. */
export function triangleSvg(color: string, size = 14): string {
  const ink = inkOn(color);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16" aria-hidden="true">` +
    `<path d="M8 1.6 15 14.2H1Z" fill="${color}" stroke="#1c2b39" stroke-width="1" stroke-linejoin="round"/>` +
    `<rect x="7.2" y="6" width="1.6" height="4.2" rx=".6" fill="${ink}"/><circle cx="8" cy="12" r=".95" fill="${ink}"/></svg>`
  );
}

export function Triangle({ color, size = 14, title }: { color: string; size?: number; title?: string }) {
  return <span className="fm-tri" title={title} dangerouslySetInnerHTML={{ __html: triangleSvg(color, size) }} />;
}

const STATE_COLOR: Record<AssetState, string> = { driving: "#1a73e8", stopped: "#1a73e8", offline: "#8a9099", unknown: "#8a9099" };

function glyph(state: AssetState, bearing: number): string {
  if (state === "driving") return `<svg width="14" height="14" viewBox="0 0 14 14" style="transform:rotate(${Math.round(bearing)}deg)"><path d="M7 1.5 11.5 12 7 9.6 2.5 12Z" fill="#fff"/></svg>`;
  if (state === "stopped") return `<svg width="14" height="14" viewBox="0 0 14 14"><rect x="3.5" y="3.5" width="7" height="7" rx="1" fill="#fff"/></svg>`;
  return `<svg width="14" height="14" viewBox="0 0 14 14"><path d="M3 3l8 8M11 3l-8 8" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/></svg>`;
}

export const MAX_MARKER_FLAGS = 3;

/** Marker HTML: status disc, flag triangles at its lower right, optional name label. */
export function assetMarkerHtml(name: string, state: AssetState, bearing: number, flags: Flag[], label: boolean, selected: boolean): string {
  const tris = flags.slice(0, MAX_MARKER_FLAGS).map((f) => triangleSvg(f.color, 15)).join("");
  const more = flags.length > MAX_MARKER_FLAGS ? `<span class="fm-mk-more">+${flags.length - MAX_MARKER_FLAGS}</span>` : "";
  return (
    `<div class="fm-mk${selected ? " fm-mk--sel" : ""}">` +
    `<div class="fm-mk-disc" style="background:${STATE_COLOR[state]}">${glyph(state, bearing)}</div>` +
    (flags.length ? `<div class="fm-mk-flags">${tris}${more}</div>` : "") +
    (label ? `<div class="fm-mk-label">${escapeHtml(name)}</div>` : "") +
    `</div>`
  );
}

export function StateDot({ state }: { state: AssetState }) {
  return <span className={`fm-state fm-state--${state}`} dangerouslySetInnerHTML={{ __html: glyph(state, 0) }} />;
}

export const STATE_LABEL: Record<AssetState, string> = { driving: "Driving", stopped: "Stopped", offline: "Not communicating", unknown: "No position yet" };
