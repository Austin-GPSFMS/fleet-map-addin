/**
 * Settings shared by everyone on the database: which exception rules are
 * drawn as flags, how long a flag stays after its exception ends, and how
 * often the live map refreshes.
 */

import { useMemo, useState } from "react";
import { Banner, Button, Checkbox } from "@geotab/zenith";
import type { RuleInfo, SharedSettings } from "../types";
import { LINGER_CHOICES, REFRESH_CHOICES, flagRuleSet } from "../utils/flags";
import { Triangle } from "./icons";

interface SettingsPanelProps {
  rules: Map<string, RuleInfo>;
  settings: SharedSettings;
  savedBy: string;
  /** Why the settings can only be kept in this browser, if so. */
  localOnlyReason: string | null;
  saving: boolean;
  onSave: (s: SharedSettings) => void;
  onClose: () => void;
}

export function SettingsPanel({ rules, settings, savedBy, localOnlyReason, saving, onSave, onClose }: SettingsPanelProps) {
  const [draft, setDraft] = useState<SharedSettings>(settings);
  const [query, setQuery] = useState("");
  const enabled = useMemo(() => flagRuleSet(rules, draft), [rules, draft]);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...rules.values()]
      .filter((r) => !q || r.name.toLowerCase().includes(q))
      .sort((a, b) => Number(a.baseType === "Stock") - Number(b.baseType === "Stock") || a.name.localeCompare(b.name));
  }, [rules, query]);

  const toggle = (id: string) => {
    const next = new Set(enabled);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setDraft({ ...draft, flagRuleIds: [...next] });
  };

  return (
    <div className="fm-drawer-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="fm-drawer" role="dialog" aria-label="Fleet Map settings">
        <div className="fm-drawer-head">
          <h3>Settings</h3>
          <button type="button" className="fm-back" onClick={onClose} aria-label="Close settings">×</button>
        </div>
        <div className="fm-drawer-body">
          {localOnlyReason ? (
            <Banner type="warning" header="Saved in this browser only">
              {localOnlyReason}
            </Banner>
          ) : (
            <p className="fm-muted">These settings apply to everyone who opens Fleet Map on this database.{savedBy ? ` Last saved by ${savedBy}.` : ""}</p>
          )}

          <h4>Flags on the map and exceptions on trips</h4>
          <p className="fm-muted">
            Each ticked rule shows a triangle beside an asset while its exception is active, and is listed and drawn on trips in Trips history. Unticked rules are left out of both. The colour is the rule's own colour — change it on the rule in MyGeotab (Rules → edit → colour) and it changes here.
          </p>
          <div className="fm-settings-row">
            <input className="fm-input" type="search" placeholder="Find a rule" aria-label="Find a rule" value={query} onChange={(e) => setQuery(e.target.value)} />
            <button type="button" className="fm-link" onClick={() => setDraft({ ...draft, flagRuleIds: null })}>
              Reset to this database's own rules
            </button>
          </div>
          <div className="fm-rule-list">
            {list.map((r) => (
              <div key={r.id} className="fm-rule">
                <Checkbox checked={enabled.has(r.id)} onChange={() => toggle(r.id)}>
                  <span className="fm-rule-label">
                    <Triangle color={r.color} size={16} />
                    {r.name}
                    {r.baseType === "Stock" ? <span className="fm-muted"> · Geotab built-in</span> : null}
                  </span>
                </Checkbox>
              </div>
            ))}
            {!list.length ? <div className="fm-empty">No rule matches.</div> : null}
          </div>

          <h4>Clearing</h4>
          <label className="fm-field">
            Keep a flag after its exception ends for
            <select value={draft.lingerHours} onChange={(e) => setDraft({ ...draft, lingerHours: Number(e.target.value) })}>
              {[...new Set([...LINGER_CHOICES, draft.lingerHours])].sort((a, b) => a - b).map((h) => (
                <option key={h} value={h}>
                  {h === 0 ? "0 hours — clear as soon as it ends" : `${h} hour${h === 1 ? "" : "s"}`}
                </option>
              ))}
            </select>
          </label>
          <div className="fm-rule">
            <Checkbox checked={draft.singleFlag} onChange={(e) => setDraft({ ...draft, singleFlag: e.target.checked })}>
              Show only the most recent flag on each asset
            </Checkbox>
          </div>

          <h4>Live map</h4>
          <label className="fm-field">
            Refresh positions and flags every
            <select value={draft.refreshSeconds} onChange={(e) => setDraft({ ...draft, refreshSeconds: Number(e.target.value) })}>
              {[...new Set([...REFRESH_CHOICES, draft.refreshSeconds])].sort((a, b) => a - b).map((s) => (
                <option key={s} value={s}>
                  {s} seconds
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="fm-drawer-foot">
          <Button type="tertiary" onClick={onClose}>Cancel</Button>
          <Button type="primary" disabled={saving} onClick={() => onSave(draft)}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </div>
  );
}
