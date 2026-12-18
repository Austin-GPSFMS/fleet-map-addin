/**
 * Offline rules check: bundles the pure flag / trip utilities and the
 * loaders with esbuild and runs them against the made-up demo api.
 *   npm test
 */
import { build } from "esbuild";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, ".build");
mkdirSync(outDir, { recursive: true });
const outFile = resolve(outDir, "rules.mjs");
await build({ entryPoints: [resolve(here, "rules-entry.ts")], bundle: true, format: "esm", platform: "node", outfile: outFile, logLevel: "silent" });
const m = await import(pathToFileURL(outFile).href);

const H = 3600_000;
const now = Date.parse("2026-12-17T18:00:00Z");
const api = () => m.createDemoApi(() => now);
let n = 0;
const check = async (name, fn) => { await fn(); n += 1; console.log("  ✓", name); };

const rules = new Map([
  ["on", { id: "on", name: "Ignition ON", color: "#2e7d32", baseType: "Custom" }],
  ["off", { id: "off", name: "Ignition OFF", color: "#0000ff", baseType: "Custom" }],
  ["cool", { id: "cool", name: "High coolant temp", color: "#e51c23", baseType: "Custom" }],
  ["spd", { id: "spd", name: "Speeding", color: "#ff7043", baseType: "Stock" }],
]);
const ex = (ruleId, fromH, toH, id = `${ruleId}${fromH}`) => ({ id, ruleId, deviceId: "d1", from: now - fromH * H, to: toH === null ? null : now - toH * H });
const S = m.DEFAULT_SHARED;

await check("rule colour comes from the rule: {r,g,b,a} → css, never a fixed red", () => {
  assert.equal(m.ruleColor({ r: 0, g: 0, b: 255, a: 255 }), "#0000ff");
  assert.equal(m.ruleColor({ r: 46, g: 125, b: 50, a: 255 }), "#2e7d32");
  assert.equal(m.ruleColor({ r: 300, g: -4, b: 12.6 }), "#ff000d");
  assert.equal(m.ruleColor(undefined), "#6b7280");
  assert.equal(m.normalizeRule({ id: "r1", name: " Ignition ON ", color: { r: 46, g: 125, b: 50, a: 255 } }).color, "#2e7d32");
  assert.equal(m.normalizeRule({ name: "no id" }), null);
  assert.equal(m.inkOn("#ffeb3b"), "#111827");
  assert.equal(m.inkOn("#0000ff"), "#fff");
});

await check("exception shapes: far-future or missing end = still going", () => {
  const e = (activeTo) => m.normalizeException({ id: "x", rule: { id: "on" }, device: { id: "d1" }, activeFrom: "2026-12-17T02:37:00Z", activeTo }, now);
  assert.equal(e("2050-01-01T00:00:00.000Z").to, null);
  assert.equal(e(undefined).to, null);
  assert.equal(e("2026-12-17T03:00:00Z").to, Date.parse("2026-12-17T03:00:00Z"));
  assert.equal(m.normalizeException({ rule: "on", device: "d1", activeFrom: "2026-12-17T02:37:00Z" }, now).ruleId, "on");
  assert.equal(m.normalizeException({ rule: { id: "on" }, activeFrom: "2026-12-17T02:37:00Z" }, now), null);
});

await check("which rules are flags: saved list, else the database's own rules, else all", () => {
  assert.deepEqual([...m.flagRuleSet(rules, S)].sort(), ["cool", "off", "on"]);
  assert.deepEqual([...m.flagRuleSet(rules, { ...S, flagRuleIds: ["spd", "gone"] })], ["spd"]);
  assert.equal(m.flagRuleSet(new Map([["spd", rules.get("spd")]]), S).size, 1);
  assert.equal(m.flagRuleSet(rules, { ...S, flagRuleIds: [] }).size, 0);
});

await check("flags: active shows, clears N hours after the exception ends, one per rule", () => {
  const enabled = m.flagRuleSet(rules, S);
  const f = (list, s = S) => m.flagsFor(list, rules, enabled, s, now);
  // Going now → shown with the rule's colour.
  assert.deepEqual(f([ex("on", 15.4, null)]).map((x) => [x.name, x.color, x.ongoing]), [["Ignition ON", "#2e7d32", true]]);
  // Ended 2 h ago, 12 h linger → still shown; ended 20 h ago → cleared.
  assert.equal(f([ex("cool", 3, 2)]).length, 1);
  assert.equal(f([ex("cool", 21, 20)]).length, 0);
  assert.equal(f([ex("cool", 3, 2)], { ...S, lingerHours: 1 }).length, 0);
  assert.equal(f([ex("cool", 3, 0.5)], { ...S, lingerHours: 0 }).length, 0);
  assert.equal(f([ex("cool", 300, null)], { ...S, lingerHours: 0 }).length, 1); // going = always shown
  // Several exceptions of one rule → one flag, newest wins, counted.
  const many = f([ex("cool", 9, 8), ex("cool", 3, 2), ex("cool", 5, 4)]);
  assert.equal(many.length, 1);
  assert.equal(many[0].count, 3);
  assert.equal(many[0].to, now - 2 * H);
  // An earlier one still going beats a later one that ended.
  assert.equal(f([ex("cool", 9, null), ex("cool", 3, 2)])[0].ongoing, true);
  // Not a flag rule / unknown rule → ignored.
  assert.equal(f([ex("spd", 1, null), ex("nope", 1, null)]).length, 0);
  // Order: going first, then most recently ended.
  assert.deepEqual(f([ex("cool", 3, 2), ex("off", 6, 5), ex("on", 1, null)]).map((x) => x.ruleId), ["on", "cool", "off"]);
  assert.equal(f([ex("cool", 3, 2), ex("on", 1, null)], { ...S, singleFlag: true }).length, 1);
  assert.equal(m.flagDurationText(f([ex("on", 15.4, null)])[0], now, m.durationText), "15h 24m");
  assert.equal(m.flagDurationText(f([ex("cool", 3, 2)])[0], now, m.durationText), "ended 2h 00m ago");
});

await check("settings are clamped; groups expand downward", () => {
  assert.deepEqual(m.clampShared({ lingerHours: 9999, refreshSeconds: 1, flagRuleIds: ["a", 3], singleFlag: "yes" }), { flagRuleIds: ["a"], lingerHours: 168, singleFlag: false, refreshSeconds: 15 });
  assert.deepEqual(m.clampShared(null), S);
  const groups = new Map([["GroupCompanyId", { id: "GroupCompanyId", children: [{ id: "a" }] }], ["a", { id: "a", children: [{ id: "a1" }] }], ["a1", { id: "a1" }], ["b", { id: "b" }]]);
  assert.equal(m.expandGroups([], groups), null);
  assert.equal(m.expandGroups(["GroupCompanyId"], groups), null);
  assert.deepEqual([...m.expandGroups(["a"], groups)].sort(), ["a", "a1"]);
});

await check("live map through the loaders: positions, flags, legend counts, scope", async () => {
  const a = api();
  const [devices, rs, statuses] = await Promise.all([m.fetchDevices(a), m.fetchRules(a), m.fetchStatuses(a)]);
  assert.equal(devices.size, 16);
  assert.equal(rs.get("rIgnOff").color, "#0000ff");
  const enabled = m.flagRuleSet(rs, S);
  assert.equal(enabled.has("RulePostedSpeedingId"), false);
  const recent = await m.fetchLiveExceptions(a, [...enabled], 12 * H, now);
  assert.equal(a.log.filter((l) => l === "Get:ExceptionEvent").length, enabled.size); // one request per flag rule
  assert.ok(recent.every((e) => enabled.has(e.ruleId)));
  // The server gives a still-going exception an end (the asset's latest data time), so the separate read
  // alone would call it "ended". What is active comes from DeviceStatusInfo; the same id is not counted twice.
  assert.ok(recent.every((e) => e.to !== null));
  const exceptions = m.mergeLiveExceptions(statuses.values(), recent);
  assert.equal(new Set(exceptions.map((e) => e.id)).size, exceptions.length);
  assert.equal(exceptions.filter((e) => e.to === null).length, 16 + 2); // ignition on/off per asset + battery drain + not running
  const assets = m.buildLiveAssets({ devices, statuses, exceptions, rules: rs, settings: S, now });
  const by = (name) => assets.find((x) => x.device.name === name);
  const names = (x) => x.flags.map((f) => f.name);
  // Not everything is red: each asset carries its own rule's colour.
  assert.deepEqual(by("Demo Loader 101").flags.map((f) => f.color), ["#2e7d32"]);
  assert.deepEqual(by("Demo Dozer 102").flags.map((f) => f.color), ["#0000ff"]);
  assert.deepEqual(names(by("Demo Service Truck 104")), ["Ignition ON", "High coolant temp"]);
  assert.deepEqual(names(by("Demo Hauler 106")), ["Ignition OFF", "Battery drain"]); // both going: most recently started first
  assert.deepEqual(names(by("Demo Dozer 109")), ["Ignition OFF"]); // idle ended 20 h ago → cleared
  assert.equal(by("Demo Loader 108").state, "offline");
  // Restricted Data Mode: the server answers 1, 1 — never a real position; flags still apply.
  assert.equal(by("Demo Crane 112").state, "restricted");
  assert.deepEqual([by("Demo Crane 112").status.lat, by("Demo Crane 112").status.lng], [1, 1]);
  assert.deepEqual(names(by("Demo Crane 112")), ["Ignition OFF"]);
  assert.deepEqual([...(await m.fetchRestrictedIds(a))], ["bC"]); // by plan, from the full Device entity
  assert.equal(m.buildLiveAssets({ devices, statuses, exceptions, rules: rs, settings: S, now, restricted: new Set(["b1"]) }).find((x) => x.device.id === "b1").state, "restricted");
  assert.deepEqual(by("Demo Loader 101").flags.map((f) => f.ongoing), [true]);
  assert.equal(by("Demo Service Truck 104").flags[1].ongoing, false);
  assert.equal(by("Demo Loader 101").state, "driving");
  const counts = Object.fromEntries(m.flagCounts(assets, rs, enabled).map((c) => [c.rule.name, c.count]));
  assert.deepEqual(counts, { "Battery drain": 1, "Extended idle": 1, "High coolant temp": 1, "Ignition OFF": 10, "Ignition ON": 6, "Ignition ON and not running": 1 });
  const scope = (o) => m.scopeAssets(assets, { groupScope: null, selected: new Set(), flagFilter: new Set(), ...o });
  assert.equal(scope({}).length, 16);
  assert.equal(scope({ selected: new Set(["b1", "b2", "b9"]) }).length, 3); // several assets at once
  assert.equal(scope({ flagFilter: new Set(["rCool"]) }).length, 1);
  assert.equal(scope({ groupScope: new Set(["gNorth"]) }).length, 8);
  // Shorter look-back in Settings clears the coolant flag that ended 2 h ago.
  const strict = m.buildLiveAssets({ devices, statuses, exceptions, rules: rs, settings: { ...S, lingerHours: 1 }, now });
  assert.deepEqual(strict.find((x) => x.device.name === "Demo Service Truck 104").flags.map((f) => f.name), ["Ignition ON"]);
});

await check("status + fault shapes", async () => {
  const s = m.normalizeStatus({ device: { id: "b1" }, latitude: 48.1, longitude: -102.9, bearing: 90, speed: 12, dateTime: "2026-12-17T17:59:00Z", isDeviceCommunicating: true, isDriving: false, currentStateDuration: "15:23:00", driver: "UnknownDriverId" });
  assert.equal(s.stateMs, 15 * H + 23 * 60_000);
  assert.equal(s.driverId, "");
  assert.equal(m.assetState(s), "stopped");
  assert.equal(m.assetState({ ...s, communicating: false }), "offline");
  assert.equal(m.assetState({ ...s, lat: 0, lng: 0 }), "unknown");
  assert.equal(m.assetState(null), "unknown");
  assert.equal(m.assetState({ ...s, lat: 1, lng: 1 }), "restricted");
  assert.equal(m.assetState(s, true), "restricted");
  assert.equal(m.isMaskedPosition({ ...s, lat: 1, lng: 1.0001 }), false);
  const withActive = m.normalizeStatus({ device: { id: "b1" }, latitude: 48.1, longitude: -102.9, dateTime: "2026-12-17T17:59:00Z", exceptionEvents: [{ id: "x1", rule: { id: "on" }, device: { id: "b1" }, activeFrom: "2026-03-11T18:06:34Z", activeTo: "2026-12-17T17:15:09Z" }, { rule: {} }] });
  assert.deepEqual(withActive.active, [{ id: "x1", ruleId: "on", deviceId: "b1", from: Date.parse("2026-03-11T18:06:34Z"), to: null }]);
  // Linger 0: nothing but what the server lists as active.
  assert.equal(m.mergeLiveExceptions([withActive], [{ id: "x1", ruleId: "on", deviceId: "b1", from: 1, to: 5 }, { id: "x2", ruleId: "cool", deviceId: "b1", from: 1, to: 5 }]).length, 2);
  assert.equal(m.normalizeStatus({ device: { id: "b1" } }), null);
  const faults = await m.fetchRecentFaults(api(), "b4", 24);
  assert.equal(faults.length, 1); // same code twice → newest only
  assert.equal(faults[0].name, "Engine coolant temperature above normal");
  assert.equal(faults[0].state, "Inactive");
});

await check("time spans and trip shapes", () => {
  assert.equal(m.parseTimeSpan("01:02:03"), 3723000);
  assert.equal(m.parseTimeSpan("1.02:00:00"), 26 * H);
  assert.equal(m.parseTimeSpan("00:00:01.5000000"), 1500);
  assert.equal(m.parseTimeSpan(90), 90000);
  assert.equal(m.parseTimeSpan("junk"), 0);
  const t = m.normalizeTrip({ id: "t1", device: { id: "b1" }, driver: "UnknownDriverId", start: "2026-12-17T13:00:00Z", stop: "2026-12-17T13:30:00Z", nextTripStart: "2026-12-17T15:00:00Z", distance: 20, drivingDuration: "00:30:00", idlingDuration: "00:05:00", stopDuration: "01:30:00", maximumSpeed: 90, averageSpeed: 40, stopPoint: { x: -98.5, y: 38.5 } });
  assert.deepEqual([t.drivingMs, t.idlingMs, t.stopLat, t.stopLng, t.driverId], [1800000, 300000, 38.5, -98.5, ""]);
  assert.equal(m.stoppedMs(t), 90 * 60_000);
  assert.equal(m.stoppedMs({ ...t, nextStart: null }), 90 * 60_000);
  assert.equal(m.normalizeTrip({ device: { id: "b1" }, start: "x" }), null);
  assert.equal(m.normalizeLog({ dateTime: "2026-12-17T13:00:00Z", latitude: 0, longitude: 0, speed: 3 }), null);
  assert.equal(m.normalizeLog({ dateTime: "2026-12-17T13:00:00Z", latitude: 38, longitude: -98, speed: 3 }).speed, 3);
});

await check("trips through the loaders: path per trip, exceptions on the path, stops in zones", async () => {
  const a = api();
  const rs = await m.fetchRules(a);
  const zones = await m.fetchZones(a);
  assert.equal(zones.length, 5);
  const from = new Date(now - 30 * H), to = new Date(now);
  const ids = ["b1", "b2", "b3"];
  // Step 1: the list — trips + exceptions only, no GPS points yet.
  const list = await m.fetchTripList(a, ids, from, to);
  assert.equal(a.log.filter((l) => /LogRecord/.test(l)).length, 0);
  assert.equal(a.log.filter((l) => l === "Get:Trip").length, 3);
  assert.ok(list.trips.length >= 4);
  assert.ok(list.exceptions.every((e) => e.to !== null));
  // Step 2: paths only for the asset-days that have trips, newest first, delivered in batches.
  const windows = m.pathWindows(list.trips, m.dayKey);
  assert.ok(windows.length >= 3 && windows.length <= 6);
  for (let i = 1; i < windows.length; i++) assert.ok(windows[i - 1].from >= windows[i].from);
  let logs = new Map(), batches = 0;
  const cut = await m.fetchPaths(a, windows, (pts, done, total) => { logs = m.mergePoints(logs, pts); batches += 1; assert.ok(done <= total); });
  assert.deepEqual(cut, []);
  assert.equal(batches, Math.ceil(windows.length / 4));
  assert.equal(a.log.filter((l) => /LogRecord/.test(l)).length, windows.length);
  for (const pts of logs.values()) for (let i = 1; i < pts.length; i++) assert.ok(pts[i - 1].t < pts[i].t); // merged in time order, no repeats
  let stopped = 0;
  await m.fetchPaths(a, windows, () => { stopped += 1; return false; }); // a new selection stops the old read
  assert.equal(stopped, 1);
  const data = { trips: list.trips, exceptions: list.exceptions, logs };
  const trips = m.buildTrips({ trips: data.trips, logs: data.logs, exceptions: data.exceptions, rules: rs, zones, addresses: new Map(), assetNames: new Map(ids.map((id) => [id, `Demo ${id}`])), assetOrder: ids, from: from.getTime(), to: to.getTime() });
  assert.equal(trips.length, data.trips.length);
  for (let i = 1; i < trips.length; i++) assert.ok(trips[i - 1].start <= trips[i].start);
  for (const t of trips) {
    assert.ok(t.points.length >= 8);
    assert.ok(t.points[0].t >= t.start && t.points.at(-1).t <= t.stop); // only this trip's points
    assert.match(t.stopPlace, /^Demo /); // every demo stop is inside a zone
    for (const e of t.exceptions) {
      assert.ok(e.from >= t.start && e.to <= t.stop);
      assert.ok(e.points.length >= 1);
      assert.equal(e.color, rs.get(e.ruleId).color);
    }
  }
  assert.ok(trips.some((t) => t.exceptions.some((e) => e.name === "Speeding")));
  assert.ok(trips.some((t) => t.exceptions.some((e) => e.name === "Extended idle")));
  assert.deepEqual([...new Set(trips.map((t) => t.assetColor))].length, new Set(trips.map((t) => t.deviceId)).size);
  const sum = m.totals(trips);
  assert.equal(sum.trips, trips.length);
  assert.ok(Math.abs(sum.distance - trips.reduce((x, t) => x + t.distance, 0)) < 1e-9);
  // Stops outside any zone fall back to the address.
  const noZone = m.buildTrips({ trips: data.trips, logs: data.logs, exceptions: [], rules: rs, zones: [], addresses: new Map([[data.trips[0].id, "12 Sample Rd"]]), assetNames: new Map(), assetOrder: ids, from: from.getTime(), to: to.getTime() });
  assert.equal(noZone.find((t) => t.id === data.trips[0].id).stopPlace, "12 Sample Rd");
  const addr = await m.fetchAddresses(a, [{ id: "t", lat: 38.4, lng: -98.7 }]);
  assert.match(addr.get("t"), /Sampletown/);
  const lim = await m.fetchSpeedLimits(a, "b1", from.getTime(), to.getTime());
  assert.ok(lim.length > 0 && lim.every((x, i) => i === 0 || lim[i - 1].t <= x.t));
});

await check("speed colouring, limits, nearest point, zones", () => {
  const pts = [10, 20, 60, 70, 120, 30].map((speed, i) => ({ t: i * 1000, lat: 38 + i * 0.001, lng: -98, speed }));
  const segs = m.speedSegments(pts, (k) => k);
  assert.deepEqual(segs.map((s) => s.band), [0, 2, 3]);
  assert.equal(segs.reduce((x, s) => x + s.points.length - 1, 0), pts.length - 1); // every stretch drawn once
  assert.equal(m.speedSegments(pts.slice(0, 1), (k) => k).length, 0);
  assert.equal(m.speedBandLabels(false)[0], "under 25 mph");
  assert.equal(m.speedBandLabels(true).at(-1), "65+ km/h");
  const limits = [{ t: 1000, limit: 89 }, { t: 3000, limit: 105 }, { t: 5000, limit: 0 }];
  assert.deepEqual([m.limitAt(limits, 500), m.limitAt(limits, 1000), m.limitAt(limits, 2999), m.limitAt(limits, 4000), m.limitAt(limits, 9000)], [0, 89, 89, 105, 0]);
  assert.equal(m.nearestPoint(pts, 38.0031, -98).t, 3000);
  assert.equal(m.nearestPoint([], 1, 1), null);
  const z = m.normalizeZone({ id: "z", name: "Yard", points: [{ x: -98.01, y: 38 }, { x: -97.99, y: 38 }, { x: -97.99, y: 38.02 }, { x: -98.01, y: 38.02 }] }, () => "#000");
  assert.deepEqual(m.zonesAt(38.01, -98, [z]), ["Yard"]);
  assert.deepEqual(m.zonesAt(38.03, -98, [z]), []);
  assert.equal(m.normalizeZone({ id: "z", points: [{ x: 1, y: 1 }] }, () => "#000"), null);
});

await check("period: today, yesterday, last 7 days, custom, limits", () => {
  const at = new Date(2026, 11, 17, 15, 30);
  const today = m.resolveRange({ kind: "today" }, at);
  assert.deepEqual([today.from.getHours(), today.from.getDate(), today.to.getTime()], [0, 17, at.getTime()]);
  const y = m.resolveRange({ kind: "yesterday" }, at);
  assert.deepEqual([y.from.getDate(), y.to.getDate(), y.to.getHours()], [16, 16, 23]);
  assert.equal(m.resolveRange({ kind: "last7" }, at).from.getDate(), 11);
  const c = m.resolveRange({ kind: "custom", from: "2026-12-10", to: "2026-12-12" }, at);
  assert.deepEqual([c.from.getDate(), c.to.getDate(), c.to.getHours()], [10, 12, 23]);
  assert.equal(m.resolveRange({ kind: "custom", from: "2026-12-17", to: "2026-12-17" }, at).to.getTime(), at.getTime()); // never past now
  assert.match(m.resolveRange({ kind: "custom", from: "2026-12-12", to: "2026-12-10" }, at).error, /before/);
  assert.match(m.resolveRange({ kind: "custom", from: "", to: "2026-12-10" }, at).error, /both/);
  assert.match(m.resolveRange({ kind: "custom", from: "2026-10-01", to: "2026-12-10" }, at).error, /31 days/);
  assert.match(m.resolveRange({ kind: "custom", from: "2027-01-01", to: "2027-01-02" }, at).error, /future/);
});

await check("CSV: one line per trip, units follow the user, values escaped", () => {
  const trip = { assetName: 'Demo "Big" Loader, 7', driverId: "u1", start: new Date(2026, 11, 17, 7, 0).getTime(), stop: new Date(2026, 11, 17, 7, 45).getTime(), nextStart: null, distance: 16.09344, drivingMs: 2700000, idlingMs: 60000, stopMs: 600000, maxSpeed: 96.56, avgSpeed: 48.28, stopPlace: "Demo Yard", stopLat: 38.42, stopLng: -98.71, exceptions: [{ name: "Speeding" }, { name: "Speeding" }, { name: "Extended idle" }] };
  const lines = m.tripsToCsv([trip], false, new Map([["u1", "Sam Demo"]])).split("\r\n");
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith("Asset,Driver,Start,Stop,Distance (mi)"));
  assert.ok(lines[1].startsWith('"Demo ""Big"" Loader, 7",Sam Demo,2026-12-17 07:00:00,2026-12-17 07:45:00,10.00,0:45:00,0:01:00,0:10:00,60,30,Demo Yard,38.420000,-98.710000,Speeding ×2; Extended idle'));
  assert.ok(m.tripsToCsv([trip], true, new Map()).split("\r\n")[1].includes(",16.09,"));
});

await check("shared settings: newest record wins, bad records skipped, round trip through the store", async () => {
  const rec = m.parseSettingsRows([
    { id: "r1", details: { kind: "settings", lingerHours: 4, at: "2026-12-01" } },
    { id: "r2", details: JSON.stringify({ kind: "settings", lingerHours: 24, flagRuleIds: ["rCool"], at: "2026-12-05", by: "pat.demo@example.com" }) },
    { id: "r3", details: "{broken" },
    { id: "r4", details: { kind: "other" } },
  ]);
  assert.deepEqual([rec.id, rec.lingerHours, rec.flagRuleIds, rec.by], ["r2", 24, ["rCool"], "pat.demo@example.com"]);
  assert.equal(m.parseSettingsRows([]), null);
  const a = api();
  assert.equal(await m.fetchSharedSettings(a), null);
  const id = await m.saveSharedSettings(a, { kind: "settings", by: "pat.demo@example.com", at: "2026-12-17T00:00:00Z", ...S, lingerHours: 8 });
  assert.equal((await m.fetchSharedSettings(a)).lingerHours, 8);
  await m.saveSharedSettings(a, { id, kind: "settings", by: "pat.demo@example.com", at: "2026-12-17T01:00:00Z", ...S, lingerHours: 2 });
  assert.equal(a.store.length, 1); // updated in place, not duplicated
  assert.equal((await m.fetchSharedSettings(a)).lingerHours, 2);
  a.readOnly = true;
  await assert.rejects(m.saveSharedSettings(a, { kind: "settings", by: "", at: "", ...S }));
  assert.match(m.friendlyError({ name: "JSONRPCError", message: "PermissionException: nope" }), /security clearance/);
});

await check("demo data is made up (public repo)", async () => {
  const a = api();
  for (const d of (await m.fetchDevices(a)).values()) { assert.match(d.name, /^Demo /); assert.match(d.serialNumber, /^G9DEMO/); }
  for (const z of await m.fetchZones(a)) assert.match(z.name, /^Demo /);
});

console.log(`\n${n} checks passed`);
