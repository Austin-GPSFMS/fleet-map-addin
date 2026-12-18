/**
 * The search box at the top of the page: type to find assets, tick as many
 * as you like. Stays where it is — it never moves into a side panel.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { DeviceInfo } from "../types";

interface AssetPickerProps {
  /** Assets on offer (already limited to the chosen groups). */
  devices: DeviceInfo[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  /** Flag triangles etc. shown at the right of a row. */
  renderExtra?: (id: string) => React.ReactNode;
}

const MAX_ROWS = 300;
const MAX_CHIPS = 3;

export function AssetPicker({ devices, selected, onChange, renderExtra }: AssetPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return devices;
    const words = q.split(/\s+/);
    return devices.filter((d) => {
      const hay = `${d.name} ${d.serialNumber}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [devices, query]);

  const byId = useMemo(() => new Map(devices.map((d) => [d.id, d])), [devices]);
  const chips = [...selected].map((id) => byId.get(id)).filter((d): d is DeviceInfo => !!d);
  const allShownSelected = matches.length > 0 && matches.every((d) => selected.has(d.id));

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  };
  const selectShown = () => {
    const next = new Set(selected);
    if (allShownSelected) matches.forEach((d) => next.delete(d.id));
    else matches.forEach((d) => next.add(d.id));
    onChange(next);
  };

  return (
    <div className={`fm-picker${open ? " fm-picker--open" : ""}`} ref={rootRef}>
      <div className="fm-picker-box" onClick={() => { setOpen(true); inputRef.current?.focus(); }}>
        <svg className="fm-picker-icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="m10.5 10.5 3.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        {chips.slice(0, MAX_CHIPS).map((d) => (
          <span key={d.id} className="fm-chip">
            {d.name}
            <button type="button" aria-label={`Remove ${d.name}`} onClick={(e) => { e.stopPropagation(); toggle(d.id); }}>×</button>
          </span>
        ))}
        {chips.length > MAX_CHIPS ? <span className="fm-chip fm-chip--more">+{chips.length - MAX_CHIPS} more</span> : null}
        <input
          ref={inputRef}
          className="fm-picker-input"
          type="text"
          value={query}
          placeholder={chips.length ? "Add assets…" : "Search assets — select as many as you need"}
          aria-label="Search assets"
          onFocus={() => setOpen(true)}
          onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
          onKeyDown={(e) => {
            if (e.key === "Escape") { setOpen(false); inputRef.current?.blur(); }
            if (e.key === "Enter" && matches.length === 1) toggle(matches[0].id);
            if (e.key === "Backspace" && !query && chips.length) toggle(chips[chips.length - 1].id);
          }}
        />
        {selected.size ? (
          <button type="button" className="fm-link fm-picker-clear" onClick={(e) => { e.stopPropagation(); onChange(new Set()); setQuery(""); }}>
            Clear ({selected.size})
          </button>
        ) : null}
      </div>
      {open ? (
        <div className="fm-picker-menu" role="listbox" aria-multiselectable="true">
          <div className="fm-picker-head">
            <button type="button" className="fm-link" onClick={selectShown} disabled={!matches.length}>
              {allShownSelected ? "Unselect" : "Select"} {query.trim() ? `all ${matches.length} matching` : `all ${matches.length}`}
            </button>
            <span className="fm-muted">{selected.size ? `${selected.size} selected` : "None selected — showing every asset"}</span>
            <button type="button" className="fm-link" onClick={() => { setOpen(false); setQuery(""); }}>Done</button>
          </div>
          <div className="fm-picker-list">
            {matches.slice(0, MAX_ROWS).map((d) => (
              <label key={d.id} className="fm-picker-row" role="option" aria-selected={selected.has(d.id)}>
                <input type="checkbox" checked={selected.has(d.id)} onChange={() => toggle(d.id)} />
                <span className="fm-picker-name">{d.name}</span>
                <span className="fm-picker-extra">{renderExtra?.(d.id)}</span>
                <span className="fm-muted fm-picker-serial">{d.serialNumber}</span>
              </label>
            ))}
            {!matches.length ? <div className="fm-empty">No asset matches “{query}”.</div> : null}
            {matches.length > MAX_ROWS ? <div className="fm-empty">Showing the first {MAX_ROWS} of {matches.length} — keep typing to narrow it down, or use “Select all {matches.length} matching”.</div> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
