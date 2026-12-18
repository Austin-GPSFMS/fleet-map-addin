/**
 * Standalone preview: a stand-in MyGeotab api serving made-up data, so the
 * page runs through exactly the same loaders as inside MyGeotab.
 *
 * Everything here is invented (this repository is public): asset names,
 * users, zones and coordinates do not describe any real fleet.
 */

import type { GeotabApi } from "../types";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const BASE: [number, number] = [38.42, -98.71]; // open country, nobody's yard

function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const RULES = [
  { id: "rIgnOn", name: "Ignition ON", color: { r: 46, g: 125, b: 50, a: 255 }, baseType: "Custom" },
  { id: "rIgnOff", name: "Ignition OFF", color: { r: 0, g: 0, b: 255, a: 255 }, baseType: "Custom" },
  { id: "rBatt", name: "Battery drain", color: { r: 142, g: 36, b: 170, a: 255 }, baseType: "Custom" },
  { id: "rIdle", name: "Extended idle", color: { r: 79, g: 195, b: 247, a: 255 }, baseType: "Custom" },
  { id: "rCool", name: "High coolant temp", color: { r: 229, g: 28, b: 35, a: 255 }, baseType: "Custom" },
  { id: "rNotRun", name: "Ignition ON and not running", color: { r: 255, g: 235, b: 59, a: 255 }, baseType: "Custom" },
  { id: "RulePostedSpeedingId", name: "Speeding", color: { r: 255, g: 112, b: 67, a: 255 }, baseType: "Stock" },
  { id: "RuleHarshBrakingId", name: "Harsh braking", color: { r: 121, g: 85, b: 72, a: 255 }, baseType: "Stock" },
];

const GROUPS = [
  { id: "GroupCompanyId", name: "Company Group", children: [{ id: "gNorth" }, { id: "gSouth" }] },
  { id: "gNorth", name: "Demo North Field", children: [] },
  { id: "gSouth", name: "Demo South Field", children: [] },
];

const KINDS = ["Loader", "Dozer", "Pump Truck", "Service Truck", "Crane", "Hauler", "Pickup"];

/** One demo asset is on a suspended plan: Restricted Data Mode, position withheld. */
const RESTRICTED_INDEX = 11;

const DEVICES = Array.from({ length: 16 }, (_, i) => ({
  id: `b${(i + 1).toString(16).toUpperCase()}`,
  name: `Demo ${KINDS[i % KINDS.length]} ${101 + i}`,
  serialNumber: `G9DEMO${String(i + 1).padStart(6, "0")}`,
  groups: [{ id: i % 2 ? "gSouth" : "gNorth" }],
  devicePlans: i === RESTRICTED_INDEX ? ["Suspend"] : ["ProPlus"],
}));

const SITES: Array<{ name: string; at: [number, number] }> = [
  { name: "Demo Yard", at: BASE },
  { name: "Demo Site A", at: [38.5, -98.55] },
  { name: "Demo Site B", at: [38.33, -98.86] },
  { name: "Demo Site C", at: [38.47, -98.93] },
  { name: "Demo Fuel Stop", at: [38.37, -98.6] },
];

function square(at: [number, number], half: number) {
  const [la, ln] = at;
  const k = half / Math.cos((la * Math.PI) / 180);
  return [
    { y: la - half, x: ln - k },
    { y: la - half, x: ln + k },
    { y: la + half, x: ln + k },
    { y: la + half, x: ln - k },
  ];
}

const ZONES = SITES.map((s, i) => ({ id: `z${i}`, name: s.name, displayed: true, fillColor: { r: 0, g: 132, b: 194, a: 60 }, points: square(s.at, 0.006) }));

interface DemoTrip {
  id: string;
  device: { id: string };
  driver: { id: string } | string;
  start: string;
  stop: string;
  nextTripStart?: string;
  distance: number;
  drivingDuration: string;
  idlingDuration: string;
  stopDuration: string;
  maximumSpeed: number;
  averageSpeed: number;
  stopPoint: { x: number; y: number };
  _pts: Array<{ t: number; lat: number; lng: number; speed: number }>;
}

const span = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
};

const tripCache = new Map<string, DemoTrip[]>();

/** Trips of one device for one local-ish day (UTC day number), deterministic. */
function tripsForDay(devIdx: number, dayNo: number, now: number): DemoTrip[] {
  const key = `${devIdx}|${dayNo}`;
  const hit = tripCache.get(key);
  if (hit) return hit.filter((t) => Date.parse(t.stop) <= now);
  const r = rng(devIdx * 7919 + dayNo * 104729);
  const dev = DEVICES[devIdx];
  const trips: DemoTrip[] = [];
  if (devIdx % 5 === 4 && dayNo % 2) {
    tripCache.set(key, trips);
    return trips; // a parked day
  }
  let t = dayNo * DAY + (12 + r() * 1.5) * HOUR; // early morning, US central-ish
  let here = 0;
  const hops = 2 + Math.floor(r() * 3);
  for (let h = 0; h < hops; h++) {
    let dest = h === hops - 1 ? 0 : 1 + Math.floor(r() * (SITES.length - 1));
    if (dest === here) dest = (dest + 1) % SITES.length;
    const a = SITES[here].at;
    const b = SITES[dest].at;
    const km = Math.hypot((b[0] - a[0]) * 111, (b[1] - a[1]) * 87) * 1.25;
    const cruise = 55 + r() * 50; // km/h
    const driveMs = (km / (cruise * 0.8)) * HOUR;
    const n = Math.max(8, Math.round(driveMs / 30_000));
    const bend = (r() - 0.5) * 0.06;
    const pts: DemoTrip["_pts"] = [];
    let max = 0;
    for (let i = 0; i <= n; i++) {
      const f = i / n;
      const lat = a[0] + (b[0] - a[0]) * f + Math.sin(f * Math.PI) * bend;
      const lng = a[1] + (b[1] - a[1]) * f + Math.sin(f * Math.PI * 2) * bend * 0.5;
      const ramp = Math.min(1, f * 8, (1 - f) * 8);
      const speed = i === 0 || i === n ? 0 : Math.max(5, cruise * ramp * (0.85 + r() * 0.35));
      max = Math.max(max, speed);
      pts.push({ t: Math.round(t + driveMs * f), lat, lng, speed });
    }
    const stop = t + driveMs;
    const dwell = (0.4 + r() * 1.8) * HOUR;
    const idle = r() < 0.4 ? (5 + r() * 25) * 60_000 : 0;
    trips.push({
      id: `t${devIdx}-${dayNo}-${h}`,
      device: { id: dev.id },
      driver: devIdx % 3 === 0 ? { id: `u${devIdx % 4}` } : "UnknownDriverId",
      start: new Date(t).toISOString(),
      stop: new Date(stop).toISOString(),
      nextTripStart: h < hops - 1 ? new Date(stop + dwell).toISOString() : undefined,
      distance: km,
      drivingDuration: span(driveMs),
      idlingDuration: span(idle),
      stopDuration: span(dwell),
      maximumSpeed: max,
      averageSpeed: km / (driveMs / HOUR),
      stopPoint: { x: b[1], y: b[0] },
      _pts: pts,
    });
    t = stop + dwell;
    here = dest;
  }
  tripCache.set(key, trips);
  return trips.filter((x) => Date.parse(x.stop) <= now);
}

function tripsBetween(deviceId: string, from: number, to: number, now: number): DemoTrip[] {
  const idx = DEVICES.findIndex((d) => d.id === deviceId);
  if (idx < 0) return [];
  const out: DemoTrip[] = [];
  for (let day = Math.floor(from / DAY) - 1; day <= Math.floor(to / DAY); day++) {
    for (const t of tripsForDay(idx, day, now)) if (Date.parse(t.stop) >= from && Date.parse(t.start) <= to) out.push(t);
  }
  return out;
}

/** Exceptions on the trips: speeding where the demo path is fast, idling after some stops. */
function tripExceptions(deviceId: string, from: number, to: number, now: number) {
  const out: Array<Record<string, unknown>> = [];
  for (const t of tripsBetween(deviceId, from, to, now)) {
    const fast = t._pts.filter((p) => p.speed > 105);
    if (fast.length >= 3) {
      out.push({ id: `x-${t.id}-s`, rule: { id: "RulePostedSpeedingId" }, device: { id: deviceId }, activeFrom: new Date(fast[0].t).toISOString(), activeTo: new Date(fast[Math.min(fast.length - 1, 6)].t).toISOString() });
    }
    if (t.idlingDuration !== "00:00:00") {
      const s = Date.parse(t.stop);
      out.push({ id: `x-${t.id}-i`, rule: { id: "rIdle" }, device: { id: deviceId }, activeFrom: new Date(s - 4 * 60_000).toISOString(), activeTo: new Date(s).toISOString() });
    }
  }
  return out;
}

/** What each demo asset is doing right now. */
function liveState(i: number) {
  if (i === 7) return "offline";
  return i % 3 === 0 ? "driving" : "stopped";
}

function statuses(now: number) {
  const live = liveExceptions(now);
  return DEVICES.map((d, i) => {
    const r = rng(i * 31 + 5);
    const masked = i === RESTRICTED_INDEX;
    const site = SITES[i % SITES.length].at;
    const state = liveState(i);
    const drift = state === "driving" ? ((now / 60_000) % 30) / 2000 : 0;
    return {
      device: { id: d.id },
      // Restricted Data Mode: the server answers 1, 1 instead of the position.
      latitude: masked ? 1 : site[0] + (r() - 0.5) * 0.09 + drift,
      longitude: masked ? 1 : site[1] + (r() - 0.5) * 0.12 + drift,
      bearing: Math.round(r() * 360),
      speed: state === "driving" ? 40 + Math.round(r() * 50) : 0,
      dateTime: new Date(state === "offline" ? now - 3 * DAY : now - 20_000).toISOString(),
      isDeviceCommunicating: state !== "offline",
      isDriving: state === "driving",
      currentStateDuration: span((0.2 + r() * 5) * HOUR),
      driver: i % 3 === 0 ? { id: `u${i % 4}` } : "UnknownDriverId",
      // What is active on the asset right now.
      exceptionEvents: live.filter((e) => e.ongoing && e.device.id === d.id).map(({ ongoing, ...e }) => {
        void ongoing;
        return e;
      }),
    };
  });
}

function liveExceptions(now: number) {
  const ex = (id: string, rule: string, dev: number, startH: number, endH: number | null) => ({
    id,
    rule: { id: rule },
    device: { id: DEVICES[dev].id },
    activeFrom: new Date(now - startH * HOUR).toISOString(),
    // Still going: like the real server, the end is the asset's latest data time — not an open end.
    activeTo: new Date(endH === null ? now - 20_000 : now - endH * HOUR).toISOString(),
    ongoing: endH === null,
  });
  const out = DEVICES.map((_, i) => {
    const s = liveState(i);
    return s === "driving" ? ex(`l-on-${i}`, "rIgnOn", i, 0.5 + i * 0.3, null) : ex(`l-off-${i}`, "rIgnOff", i, 2 + i, null);
  });
  out.push(ex("l-cool-1", "rCool", 3, 3, 2)); // ended 2 h ago — still inside a 12 h look-back
  out.push(ex("l-cool-0", "rCool", 3, 30, 29.5));
  out.push(ex("l-batt", "rBatt", 5, 15.4, null));
  out.push(ex("l-idle-old", "rIdle", 8, 21, 20)); // ended 20 h ago — cleared at 12 h
  out.push(ex("l-idle", "rIdle", 10, 1.2, 0.3));
  out.push(ex("l-notrun", "rNotRun", 13, 0.8, null));
  out.push(ex("l-speed", "RulePostedSpeedingId", 0, 0.4, 0.35));
  return out;
}

const USERS = [
  { id: "u0", name: "alex.demo@example.com", firstName: "Alex", lastName: "Demo" },
  { id: "u1", name: "sam.demo@example.com", firstName: "Sam", lastName: "Demo" },
  { id: "u2", name: "jo.demo@example.com", firstName: "Jo", lastName: "Demo" },
  { id: "u3", name: "kit.demo@example.com", firstName: "Kit", lastName: "Demo" },
];

const DIAGNOSTICS: Record<string, { id: string; name: string; code: number }> = {
  dxCool: { id: "dxCool", name: "Engine coolant temperature above normal", code: 110 },
  dxBatt: { id: "dxBatt", name: "Battery voltage low", code: 168 },
};

export interface DemoApi extends GeotabApi {
  /** For tests: every request, as "Method:TypeName". */
  log: string[];
  store: Array<{ id: string; addInId: string; details: unknown }>;
  readOnly: boolean;
}

export function createDemoApi(clock: () => number = Date.now): DemoApi {
  const store: DemoApi["store"] = [];
  const log: string[] = [];
  let nextId = 1;
  const overlap = (a0: number, a1: number, p: { fromDate?: string; toDate?: string }) => a1 >= Date.parse(p.fromDate ?? "1970-01-01") && a0 <= Date.parse(p.toDate ?? "2100-01-01");

  const handle = (method: string, params: unknown): unknown => {
    const p = (params ?? {}) as { typeName?: string; search?: Record<string, unknown> & { fromDate?: string; toDate?: string }; entity?: Record<string, unknown>; coordinates?: Array<{ x: number; y: number }>; deviceSearch?: { id: string }; fromDate?: string; toDate?: string };
    const now = clock();
    log.push(`${method}:${p.typeName ?? ""}`);
    const s = p.search ?? {};
    const devId = (s.deviceSearch as { id?: string } | undefined)?.id;
    if (method === "GetAddresses") {
      return (p.coordinates ?? []).map((c) => ({ formattedAddress: `${Math.abs(Math.round(c.y * 1000) % 900) + 100} Demo County Rd, Sampletown` }));
    }
    if (method === "GetRoadMaxSpeeds") {
      const out: Array<{ k: string; v: number }> = [];
      for (const t of tripsBetween(p.deviceSearch?.id ?? "", Date.parse(p.fromDate ?? ""), Date.parse(p.toDate ?? ""), now)) {
        t._pts.forEach((pt, i) => {
          if (i % 6 === 0) out.push({ k: new Date(pt.t).toISOString(), v: i % 12 === 0 ? 105 : 89 });
        });
      }
      return out;
    }
    if (method === "Get") {
      switch (p.typeName) {
        case "Group":
          return GROUPS;
        case "Device":
          // As on the real server, devicePlans only comes with the full entity.
          return (p as { propertySelector?: unknown }).propertySelector ? DEVICES.map(({ devicePlans, ...d }) => (void devicePlans, d)) : DEVICES;
        case "Rule":
          return RULES;
        case "Zone":
          return ZONES;
        case "User":
          if (s.id) return USERS.filter((u) => u.id === s.id);
          return [{ name: s.name, isMetric: false }];
        case "DeviceStatusInfo":
          return statuses(now);
        case "ExceptionEvent": {
          const ruleId = (s.ruleSearch as { id?: string } | undefined)?.id;
          let rows: Array<Record<string, unknown>> = liveExceptions(now).map(({ ongoing, ...e }) => {
            void ongoing;
            return e;
          });
          if (devId) rows = rows.filter((e) => (e.device as { id: string }).id === devId).concat(tripExceptions(devId, Date.parse(s.fromDate ?? ""), Date.parse(s.toDate ?? ""), now));
          return rows.filter((e) => (!ruleId || (e.rule as { id: string }).id === ruleId) && overlap(Date.parse(e.activeFrom as string), Math.min(Date.parse(e.activeTo as string), now), s));
        }
        case "Trip":
          return tripsBetween(devId ?? "", Date.parse(s.fromDate ?? ""), Date.parse(s.toDate ?? ""), now).map(({ _pts, ...t }) => {
            void _pts;
            return t;
          });
        case "LogRecord": {
          const out: Array<Record<string, unknown>> = [];
          for (const t of tripsBetween(devId ?? "", Date.parse(s.fromDate ?? ""), Date.parse(s.toDate ?? ""), now)) {
            for (const pt of t._pts) out.push({ device: { id: devId }, dateTime: new Date(pt.t).toISOString(), latitude: pt.lat, longitude: pt.lng, speed: pt.speed });
          }
          return out;
        }
        case "FaultData": {
          const idx = DEVICES.findIndex((d) => d.id === devId);
          const f = (diag: string, h: number, status: string) => ({ id: `f-${diag}-${h}`, device: { id: devId }, diagnostic: { id: diag }, failureMode: "NoFailureModeId", faultState: "Active", faultStates: { effectiveStatus: status }, dateTime: new Date(now - h * HOUR).toISOString() });
          if (idx === 3) return [f("dxCool", 2.5, "FaultStatusInactiveId"), f("dxCool", 2.8, "FaultStatusActiveId")];
          if (idx === 5) return [f("dxBatt", 1, "FaultStatusActiveId")];
          return [];
        }
        case "Diagnostic":
          return DIAGNOSTICS[s.id as string] ? [DIAGNOSTICS[s.id as string]] : [];
        case "AddInData":
          return JSON.parse(JSON.stringify(store.filter((r) => r.addInId === s.addInId)));
        default:
          return [];
      }
    }
    if (p.typeName !== "AddInData") throw { message: `Demo api: unexpected ${method} ${p.typeName}` };
    if (api.readOnly) throw { name: "JSONRPCError", message: "PermissionException: user does not have permission to modify AddInData" };
    const entity = p.entity as { id?: string; addInId: string; details: unknown };
    if (method === "Add") {
      const id = `aid${nextId++}`;
      store.push({ ...entity, id });
      return id;
    }
    if (method === "Set") {
      const i = store.findIndex((r) => r.id === entity.id);
      if (i < 0) throw { message: "not found" };
      store[i] = entity as DemoApi["store"][number];
      return null;
    }
    throw { message: `Demo api: unexpected ${method}` };
  };

  const api: DemoApi = {
    log,
    store,
    readOnly: false,
    call(method, params, ok, fail) {
      setTimeout(() => {
        try {
          ok(handle(method, params));
        } catch (e) {
          fail(e);
        }
      }, 1);
    },
    multiCall(calls, ok, fail) {
      setTimeout(() => {
        try {
          ok(calls.map(([m, p]) => handle(m, p)));
        } catch (e) {
          fail(e);
        }
      }, 1);
    },
    getSession(cb) {
      cb({ database: "demo_database", userName: "pat.demo@example.com", sessionId: "demo" }, "my.example.com");
    },
  };
  return api;
}
