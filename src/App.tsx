/**
 * Fleet Map — a live map and trips history page whose layout GPSFMS
 * controls, so it stays put when MyGeotab's own Map page is redesigned.
 *
 *   • Search at the top, any number of assets at once.
 *   • A triangle beside each asset for every flagged exception rule, in the
 *     rule's own colour, with the rule named in the asset's Events list.
 *   • Trips history for the selected assets: path by speed, exceptions on
 *     the path, zones, stops and idling, CSV / print.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Banner, Button } from "@geotab/zenith";
import type { DeviceInfo, ExceptionInfo, GeotabApi, GeotabGroup, GeotabPageState, GeotabSession, LocalPrefs, RuleInfo, SharedSettings, SharedSettingsRecord, StatusInfo, ZoneInfo } from "./types";
import { fetchDevices, fetchGroups, fetchIsMetric, fetchLiveExceptions, fetchRestrictedIds, fetchRules, fetchSession, fetchSharedSettings, fetchStatuses, fetchUserNames, fetchZones, friendlyError, saveSharedSettings } from "./api/geotab";
import { DEFAULT_SHARED, buildLiveAssets, clampShared, expandGroups, flagCounts, flagRuleSet, mergeLiveExceptions, scopeAssets } from "./utils/flags";
import { createDemoApi } from "./utils/demo";
import { loadLocalShared, loadPrefs, saveLocalShared, savePrefs } from "./utils/storage";
import { timeText } from "./utils/format";
import { AssetPicker } from "./components/AssetPicker";
import { GroupFilterPicker } from "./components/GroupFilterPicker";
import { LiveView } from "./components/LiveView";
import { HistoryView } from "./components/HistoryView";
import { SettingsPanel } from "./components/SettingsPanel";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { FlagRow, Triangle } from "./components/icons";

interface AppProps {
  api: GeotabApi | null;
  pageState: GeotabPageState | null;
  /** Bumped by the add-in's focus() so a returning user gets fresh data. */
  focusNonce: number;
  /** False while the user is on another MyGeotab page — the live refresh stops. */
  active: boolean;
}

type Tab = "live" | "history";

/** Legend chips shown before "show all" when the database has many flag rules. */
const LEGEND_COLLAPSED = 12;

export default function App({ api: realApi, focusNonce, active }: AppProps) {
  const demoApi = useMemo(() => (realApi ? null : createDemoApi()), [realApi]);
  const api = (realApi ?? demoApi) as GeotabApi;
  const standalone = !realApi;

  const [tab, setTab] = useState<Tab>("live");
  const [session, setSession] = useState<GeotabSession | null>(null);
  const [groups, setGroups] = useState<Map<string, GeotabGroup>>(new Map());
  const [devices, setDevices] = useState<Map<string, DeviceInfo>>(new Map());
  const [rules, setRules] = useState<Map<string, RuleInfo>>(new Map());
  const [zones, setZones] = useState<ZoneInfo[]>([]);
  const [restricted, setRestricted] = useState<Set<string>>(new Set());
  const [legendOpen, setLegendOpen] = useState(false);
  const [metric, setMetric] = useState(false);
  const [settingsRec, setSettingsRec] = useState<SharedSettingsRecord | null>(null);
  const [settings, setSettings] = useState<SharedSettings>(DEFAULT_SHARED);
  const [localOnlyReason, setLocalOnlyReason] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<LocalPrefs>(loadPrefs);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [flagFilter, setFlagFilter] = useState<Set<string>>(new Set());

  const [statuses, setStatuses] = useState<Map<string, StatusInfo>>(new Map());
  const [exceptions, setExceptions] = useState<ExceptionInfo[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [driverNames, setDriverNames] = useState<Map<string, string>>(new Map());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  // The page fills what is left of the window below wherever MyGeotab puts it.
  const pageRef = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    const fit = () => {
      const top = pageRef.current?.getBoundingClientRect().top ?? 0;
      setHeight(Math.max(480, Math.floor(window.innerHeight - Math.max(0, top))));
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [ready]);

  const onPrefs = useCallback((p: LocalPrefs) => {
    setPrefs(p);
    savePrefs(p);
  }, []);

  // ---- Reference data, once ----
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const s = await fetchSession(api);
        const [g, d, r] = await Promise.all([fetchGroups(api), fetchDevices(api), fetchRules(api)]);
        if (!alive) return;
        setSession(s);
        setGroups(g);
        setDevices(d);
        setRules(r);
        let rec: SharedSettingsRecord | null = null;
        try {
          rec = await fetchSharedSettings(api);
        } catch {
          /* no AddInData read — fall through to local / defaults */
        }
        if (!alive) return;
        if (rec) {
          setSettingsRec(rec);
          setSettings(clampShared(rec));
        } else {
          const local = loadLocalShared();
          if (local && !standalone) setSettings(clampShared(local as Partial<SharedSettings>));
        }
        setReady(true);
        // Not needed for the first paint.
        fetchZones(api).then((z) => alive && setZones(z)).catch(() => undefined);
        fetchRestrictedIds(api).then((r) => alive && setRestricted(r));
        if (s) fetchIsMetric(api, s.userName).then((m) => alive && setMetric(m));
      } catch (e) {
        if (alive) setError(friendlyError(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [api, standalone]);

  const enabledRules = useMemo(() => flagRuleSet(rules, settings), [rules, settings]);
  const enabledKey = useMemo(() => [...enabledRules].sort().join(","), [enabledRules]);

  // ---- Live polling (only while the Live tab is showing and the browser tab is visible) ----
  const inFlight = useRef(false);
  const rerun = useRef(false);
  const loadLive = useCallback(async () => {
    if (inFlight.current) {
      // Something changed (settings, Refresh) mid-read: read again as soon as this one lands.
      rerun.current = true;
      return;
    }
    inFlight.current = true;
    setLiveBusy(true);
    try {
      const t = Date.now();
      const st = await fetchStatuses(api);
      // Active exceptions come with the statuses; a second read is only needed for flags kept after they end.
      const lingerMs = settings.lingerHours * 3600_000;
      const recent = lingerMs > 0 ? await fetchLiveExceptions(api, enabledKey ? enabledKey.split(",") : [], lingerMs + 5 * 60_000, t) : [];
      setStatuses(st);
      setExceptions(mergeLiveExceptions(st.values(), recent));
      setNow(Date.now());
      setUpdatedAt(Date.now());
      setLiveError(null);
      const drivers = [...st.values()].map((s) => s.driverId).filter(Boolean);
      if (drivers.length) fetchUserNames(api, drivers).then((m) => setDriverNames(new Map(m)));
    } catch (e) {
      setLiveError(friendlyError(e));
    } finally {
      inFlight.current = false;
      setLiveBusy(false);
      if (rerun.current) {
        rerun.current = false;
        setRefreshNonce((n) => n + 1);
      }
    }
  }, [api, enabledKey, settings.lingerHours]);

  useEffect(() => {
    if (!ready || !active || tab !== "live") return;
    void loadLive();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadLive();
    }, settings.refreshSeconds * 1000);
    return () => window.clearInterval(timer);
  }, [ready, active, tab, loadLive, settings.refreshSeconds, refreshNonce, focusNonce]);

  // ---- Scope ----
  const groupScope = useMemo(() => expandGroups(groupIds, groups), [groupIds, groups]);
  const pickable = useMemo(() => {
    const list = [...devices.values()].filter((d) => !groupScope || d.groupIds.some((g) => groupScope.has(g)));
    return list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }, [devices, groupScope]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allAssets = useMemo(() => buildLiveAssets({ devices, statuses, exceptions, rules, settings, now, restricted }), [devices, statuses, exceptions, rules, settings, now, restricted]);
  const flagsById = useMemo(() => new Map(allAssets.map((a) => [a.device.id, a.flags])), [allAssets]);
  const inScope = useMemo(() => scopeAssets(allAssets, { groupScope, selected: selectedSet, flagFilter: new Set() }), [allAssets, groupScope, selectedSet]);
  const shown = useMemo(() => (flagFilter.size ? inScope.filter((a) => a.flags.some((f) => flagFilter.has(f.ruleId))) : inScope), [inScope, flagFilter]);
  const legend = useMemo(() => flagCounts(inScope, rules, enabledRules), [inScope, rules, enabledRules]);
  // Many flag rules: show the ones in use first, the rest behind "+N more rules".
  const legendShown = useMemo(() => {
    if (legendOpen || legend.length <= LEGEND_COLLAPSED) return legend;
    return legend.filter((l) => l.count > 0 || flagFilter.has(l.rule.id)).slice(0, LEGEND_COLLAPSED * 2);
  }, [legend, legendOpen, flagFilter]);
  const legendHidden = legend.length - legendShown.length;
  const restrictedNames = useMemo(() => allAssets.filter((a) => a.state === "restricted").map((a) => a.device.id), [allAssets]);
  const scopeKey = `${selectedIds.join(",")}|${groupIds.join(",")}|${[...flagFilter].join(",")}`;

  const onPick = useCallback((next: Set<string>) => {
    // Keep the order assets were picked in — it decides their colours in trips history.
    setSelectedIds((prev) => [...prev.filter((id) => next.has(id)), ...[...next].filter((id) => !prev.includes(id))]);
  }, []);

  const ensureDrivers = useCallback(
    (ids: string[]) => {
      if (ids.length) fetchUserNames(api, ids).then((m) => setDriverNames(new Map(m)));
    },
    [api]
  );

  const saveSettings = useCallback(
    async (next: SharedSettings) => {
      setSaving(true);
      const clean = clampShared(next);
      const rec: SharedSettingsRecord = { ...clean, id: settingsRec?.id, kind: "settings", by: session?.userName ?? "", at: new Date().toISOString() };
      try {
        const id = await saveSharedSettings(api, rec);
        setSettingsRec({ ...rec, id });
        setLocalOnlyReason(null);
      } catch (e) {
        saveLocalShared(clean);
        setLocalOnlyReason(`${friendlyError(e)} The settings were kept for you in this browser; other users still see the saved ones.`);
      }
      setSettings(clean);
      setFlagFilter(new Set());
      setSaving(false);
      setSettingsOpen(false);
    },
    [api, session, settingsRec]
  );

  const toggleFlagFilter = (id: string) => {
    const next = new Set(flagFilter);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setFlagFilter(next);
  };

  if (error) {
    return (
      <div className="fm-page">
        <Banner type="error" header="Fleet Map couldn't start">
          {error}
        </Banner>
      </div>
    );
  }

  return (
    <div className={`fm-page fm-page--${tab}`} ref={pageRef} style={height ? { height } : undefined}>
      <div className="fm-topbar fm-noprint">
        <div className="fm-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "live"} className={`fm-tab${tab === "live" ? " fm-tab--on" : ""}`} onClick={() => setTab("live")}>
            Live map
          </button>
          <button type="button" role="tab" aria-selected={tab === "history"} className={`fm-tab${tab === "history" ? " fm-tab--on" : ""}`} onClick={() => setTab("history")}>
            Trips history
          </button>
        </div>
        <AssetPicker
          devices={pickable}
          selected={selectedSet}
          onChange={onPick}
          renderExtra={(id) => <FlagRow flags={flagsById.get(id) ?? []} max={4} size={14} />}
        />
        <div className="fm-groups-picker">{groups.size ? <GroupFilterPicker groupsById={groups} onChange={setGroupIds} /> : null}</div>
        <Button type="secondary" onClick={() => setRefreshNonce((n) => n + 1)} disabled={liveBusy && tab === "live"}>
          Refresh
        </Button>
        <Button type="tertiary" onClick={() => setSettingsOpen(true)} disabled={!ready}>
          Settings
        </Button>
      </div>

      {standalone ? (
        <Banner type="info" header="Standalone preview">
          Made-up demo fleet. Inside MyGeotab this page shows the database's own assets, rules and rule colours.
        </Banner>
      ) : null}

      {tab === "live" ? (
        <div className="fm-subbar fm-noprint">
          <span className="fm-muted">Flags</span>
          <div className="fm-flag-legend">
            {legendShown.map(({ rule, count }) => (
              <button key={rule.id} type="button" className={`fm-flag-chip${flagFilter.has(rule.id) ? " fm-flag-chip--on" : ""}`} aria-pressed={flagFilter.has(rule.id)} title={`Show only assets flagged “${rule.name}”`} onClick={() => toggleFlagFilter(rule.id)}>
                <Triangle color={rule.color} size={15} />
                {rule.name}
                <b>{count}</b>
              </button>
            ))}
            {ready && !legend.length ? <span className="fm-muted">No exception rules are set to show as flags — choose them in Settings.</span> : null}
            {legendHidden > 0 || (legendOpen && legend.length > LEGEND_COLLAPSED) ? (
              <button type="button" className="fm-link" onClick={() => setLegendOpen((o) => !o)}>
                {legendOpen ? "Show fewer" : `+${legendHidden} more rule${legendHidden === 1 ? "" : "s"}`}
              </button>
            ) : null}
            {flagFilter.size ? (
              <button type="button" className="fm-link" onClick={() => setFlagFilter(new Set())}>
                Clear filter
              </button>
            ) : null}
          </div>
          <span className="fm-spacer" />
          <span className="fm-muted fm-updated">
            {liveError ? `Refresh failed: ${liveError}` : updatedAt ? `Updated ${timeText(updatedAt)} · refreshes every ${settings.refreshSeconds}s` : "Loading…"}
          </span>
        </div>
      ) : null}

      {/* Both views stay mounted so switching tabs keeps the map position and the loaded trips. */}
      <div className={`fm-view${tab === "live" ? "" : " fm-view--hidden"}`}>
        <ErrorBoundary label="live map">
          <LiveView
            api={api}
            assets={shown}
            scopeKey={scopeKey}
            metric={metric}
            now={now}
            prefs={prefs}
            onPrefs={onPrefs}
            zones={zones}
            driverNames={driverNames}
            loading={!updatedAt}
            onShowTrips={(id) => {
              setSelectedIds([id]);
              setTab("history");
            }}
          />
        </ErrorBoundary>
      </div>
      <div className={`fm-view${tab === "history" ? "" : " fm-view--hidden"}`}>
        <ErrorBoundary label="trips history">
          {ready ? (
            <HistoryView api={api} devices={devices} restrictedIds={restrictedNames} selectedIds={selectedIds} rules={rules} enabledRules={enabledRules} zones={zones} metric={metric} prefs={prefs} onPrefs={onPrefs} driverNames={driverNames} ensureDrivers={ensureDrivers} reloadNonce={refreshNonce} />
          ) : null}
        </ErrorBoundary>
      </div>

      {settingsOpen ? <SettingsPanel rules={rules} settings={settings} savedBy={settingsRec?.by ?? ""} localOnlyReason={localOnlyReason} saving={saving} onSave={saveSettings} onClose={() => setSettingsOpen(false)} /> : null}
    </div>
  );
}
