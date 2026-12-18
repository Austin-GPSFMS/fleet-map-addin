import type { LocalPrefs } from "../types";

const KEY = "gpsfms.fleetMap.prefs.v1";

export const DEFAULT_PREFS: LocalPrefs = { base: "streets", showZones: true, showLabels: true, colorBy: "speed", listOpen: true };

export function loadPrefs(): LocalPrefs {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return DEFAULT_PREFS;
    const p = JSON.parse(raw) as Partial<LocalPrefs>;
    return {
      base: p.base === "satellite" ? "satellite" : "streets",
      showZones: p.showZones !== false,
      showLabels: p.showLabels !== false,
      colorBy: p.colorBy === "asset" ? "asset" : "speed",
      listOpen: p.listOpen !== false,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(p: LocalPrefs): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* private mode — preferences just don't persist */
  }
}

const SHARED_FALLBACK_KEY = "gpsfms.fleetMap.shared.v1";

/** Used when the user's clearance can't write AddInData: the settings stay in this browser. */
export function loadLocalShared(): unknown {
  try {
    const raw = window.localStorage.getItem(SHARED_FALLBACK_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveLocalShared(s: unknown): void {
  try {
    window.localStorage.setItem(SHARED_FALLBACK_KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}
