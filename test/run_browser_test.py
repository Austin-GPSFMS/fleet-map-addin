"""
Headless end-to-end check of the built add-in (dist/).

    npm run build
    python3 test/run_browser_test.py

Part 1 runs the standalone preview (the bundled made-up demo fleet).
Part 2 runs it the way MyGeotab does — initialize(api) / focus / blur — with
a small mock api, proving rule colours come from the database, settings are
saved to AddInData, and the live refresh stops when the user leaves the page.
Map tiles are answered with a blank image, so no network is needed.
"""
import base64, mimetypes, pathlib, re
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
BASE = "https://austin-gpsfms.github.io/fleet-map-addin/dist/"
SHOTS = ROOT / "test" / "shots"
SHOTS.mkdir(exist_ok=True)
BLANK = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN49uodAAV4Ar/vFFy8AAAAAElFTkSuQmCC")

MOCK = r"""
(() => {
  const now = Date.now(), iso = (h) => new Date(now - h * 3600e3).toISOString();
  const db = { store: [], nextId: 1, readOnly: false, log: [] };
  const devices = [
    { id: "b1", name: "Demo Rig 1", serialNumber: "G9DEMO000001", groups: [{ id: "g1" }] },
    { id: "b2", name: "Demo Rig 2", serialNumber: "G9DEMO000002", groups: [{ id: "g1" }] },
    { id: "b3", name: "Demo Rig 3", serialNumber: "G9DEMO000003", groups: [{ id: "g2" }] },
  ];
  const rules = [
    { id: "rOn", name: "Ignition ON", color: { r: 46, g: 125, b: 50, a: 255 }, baseType: "Custom" },
    { id: "rOff", name: "Ignition OFF", color: { r: 0, g: 0, b: 255, a: 255 }, baseType: "Custom" },
    { id: "rHot", name: "High coolant temp", color: { r: 229, g: 28, b: 35, a: 255 }, baseType: "Custom" },
    { id: "RuleSpeedId", name: "Speeding", color: { r: 255, g: 112, b: 67, a: 255 }, baseType: "Stock" },
  ];
  const exceptions = [
    { id: "e1", rule: { id: "rOn" }, device: { id: "b1" }, activeFrom: iso(15.4), activeTo: iso(0.01) },
    { id: "e2", rule: { id: "rOff" }, device: { id: "b2" }, activeFrom: iso(40 * 24), activeTo: iso(30) },
    { id: "e3", rule: { id: "rHot" }, device: { id: "b3" }, activeFrom: iso(30), activeTo: iso(29) },
    { id: "e4", rule: { id: "rOff" }, device: { id: "b3" }, activeFrom: iso(3), activeTo: iso(0.01) },
    { id: "e5", rule: { id: "RuleSpeedId" }, device: { id: "b1" }, activeFrom: iso(1), activeTo: iso(0.9) },
  ];
  const handle = (method, p) => {
    db.log.push(method + ":" + (p.typeName || ""));
    const t = p.typeName, s = p.search || {};
    if (method === "GetAddresses") return p.coordinates.map(() => ({ formattedAddress: "1 Sample Rd" }));
    if (method === "GetRoadMaxSpeeds") return [];
    if (method === "Get") {
      if (t === "AddInData") return JSON.parse(JSON.stringify(db.store.filter((r) => r.addInId === s.addInId)));
      if (t === "Group") return [{ id: "GroupCompanyId", name: "Company Group", children: [{ id: "g1" }, { id: "g2" }] }, { id: "g1", name: "Demo East", children: [] }, { id: "g2", name: "Demo West", children: [] }];
      if (t === "Device") return devices;
      if (t === "Rule") return rules;
      if (t === "User") return [{ name: "pat.demo@example.com", isMetric: true }];
      if (t === "DeviceStatusInfo") return devices.map((d, i) => ({ device: { id: d.id }, latitude: 38.4 + i * 0.05, longitude: -98.7 + i * 0.07, bearing: 45, speed: i === 0 ? 64 : 0, dateTime: iso(0.01), isDeviceCommunicating: true, isDriving: i === 0, currentStateDuration: "02:10:00", driver: "UnknownDriverId", exceptionEvents: exceptions.filter((e) => e.device.id === d.id && ["e1", "e2", "e4"].includes(e.id)) }));
      if (t === "ExceptionEvent") return exceptions.filter((e) => (!s.ruleSearch || e.rule.id === s.ruleSearch.id) && (!s.deviceSearch || e.device.id === s.deviceSearch.id));
      return [];
    }
    if (db.readOnly) throw { name: "JSONRPCError", message: "PermissionException: user does not have permission to modify AddInData" };
    if (method === "Add") { const id = "aid" + db.nextId++; db.store.push({ ...p.entity, id }); return id; }
    if (method === "Set") { const i = db.store.findIndex((r) => r.id === p.entity.id); if (i < 0) throw { message: "not found" }; db.store[i] = p.entity; return null; }
    throw { message: "unexpected " + method };
  };
  const api = {
    call(method, params, ok, fail) { setTimeout(() => { try { ok(handle(method, params)); } catch (e) { fail(e); } }, 1); },
    multiCall(calls, ok, fail) { setTimeout(() => { try { ok(calls.map(([m, p]) => handle(m, p))); } catch (e) { fail(e); } }, 1); },
    getSession(cb) { cb({ database: "demo_database", userName: "pat.demo@example.com", sessionId: "x" }, "my.example.com"); },
  };
  window.__db = db;
  const a = window.geotab.addin.fleetMap();
  window.__addin = a; window.__api = api;
  a.initialize(api, {}, () => {});
})();
"""

checks = 0
def ok(cond, name):
    global checks
    if not cond:
        raise AssertionError(name)
    checks += 1
    print("  ✓", name)

def serve(route):
    path = route.request.url[len(BASE):].split("?")[0] or "index.html"
    file = DIST / path
    if not file.is_file():
        return route.fulfill(status=404, body="")
    route.fulfill(status=200, body=file.read_bytes(), content_type=mimetypes.guess_type(str(file))[0] or "application/octet-stream")

def tile(route):
    route.fulfill(status=200, body=BLANK, content_type="image/png", headers={"Access-Control-Allow-Origin": "*"})

def marker(page, name):
    return page.locator(".fm-mk", has=page.locator(".fm-mk-label", has_text=name))

def flag_colors(page, name):
    return marker(page, name).first.locator(".fm-mk-flags path").evaluate_all("els => els.map(e => e.getAttribute('fill'))")

def chip_count(page, rule):
    return int(page.locator(".fm-flag-chip", has_text=rule).locator("b").inner_text())

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.route(re.compile(r"tile\.openstreetmap\.org|arcgisonline\.com"), tile)
    page.route(BASE + "**", serve)

    # ================= Part 1: standalone preview =================
    page.goto(BASE + "index.html")
    page.wait_for_selector(".fm-mk")
    ok(page.get_by_text("Standalone preview").is_visible(), "standalone: preview banner")
    ok(page.locator(".fm-row").count() == 16 and page.locator(".fm-mk").count() == 15, "live: 16 assets in the list, 15 on the map")
    crane = page.locator(".fm-row", has_text="Demo Crane 112")
    ok("Restricted Data Mode" in crane.inner_text() and marker(page, "Demo Crane 112").count() == 0, "restricted data mode: listed and labelled, never drawn on the map")
    ok(page.get_by_text("1 not on the map").is_visible(), "restricted data mode: the list says how many are not on the map")
    box = page.locator(".fm-picker").bounding_box()
    ok(box["y"] < 60 and box["width"] > 300, "search box sits in the top bar, not a side panel")
    ok(flag_colors(page, "Demo Loader 101") == ["#2e7d32"], "flag colour = rule colour: Ignition ON is green")
    ok(flag_colors(page, "Demo Dozer 102") == ["#0000ff"], "flag colour = rule colour: Ignition OFF is blue")
    ok(flag_colors(page, "Demo Service Truck 104") == ["#2e7d32", "#e51c23"], "two rules on one asset → two triangles, each its own colour")
    ok(chip_count(page, "Ignition OFF") == 10 and chip_count(page, "High coolant temp") == 1, "legend counts per rule")
    ok(page.locator(".fm-flag-chip", has_text="Speeding").count() == 0, "Geotab built-in rules are not flags unless chosen")
    page.wait_for_timeout(400)
    page.screenshot(path=str(SHOTS / "1-live.png"))

    # Multi-select from the top search.
    page.locator(".fm-picker-input").click()
    page.locator(".fm-picker-input").fill("dozer")
    ok(page.locator(".fm-picker-row").count() == 3, "search: typing narrows the list")
    page.get_by_text("Select all 3 matching").click()
    page.locator(".fm-picker-input").fill("crane 105")
    page.locator(".fm-picker-row").first.click()
    page.screenshot(path=str(SHOTS / "2-picker.png"))
    page.get_by_role("button", name="Done").click()
    ok(page.locator(".fm-row").count() == 4 and page.locator(".fm-mk").count() == 4, "search: four assets selected at once → four on the map")
    ok("4" in page.locator(".fm-picker-clear").inner_text(), "search: selection count shown with Clear")
    page.locator(".fm-picker-clear").click()
    ok(page.locator(".fm-row").count() == 16, "search: Clear shows every asset again")

    # Flag filter.
    crane.click()
    page.wait_for_selector(".fm-detail")
    detail = page.locator(".fm-detail").inner_text()
    ok("GPS coordinates are currently unavailable" in detail and "Unavailable (Restricted Data Mode)" in detail and "Ignition OFF" in detail, "restricted data mode: asset panel explains it and still lists its events")
    ok(page.locator(".fm-detail-actions button", has_text="Locate").is_disabled(), "restricted data mode: Locate is off")
    page.locator(".fm-back").click()
    page.locator(".fm-flag-chip", has_text="High coolant temp").click()
    ok(page.locator(".fm-row").count() == 1 and "Service Truck 104" in page.locator(".fm-row").inner_text(), "legend chip filters to the assets carrying that flag")
    page.get_by_text("Clear filter").click()

    # Asset panel: why is it flagged?
    page.locator(".fm-row", has_text="Demo Service Truck 104").click()
    page.wait_for_selector(".fm-events li")
    events = page.locator(".fm-events").inner_text()
    ok("Ignition ON" in events and "High coolant temp" in events and "ended 2h 00m ago" in events, "asset panel: Events lists each rule by name with its time")
    page.wait_for_selector(".fm-faults li")
    ok("Engine coolant temperature above normal" in page.locator(".fm-faults").inner_text(), "asset panel: the engine fault behind the flag is shown on the map page")
    page.screenshot(path=str(SHOTS / "3-asset.png"))

    # Trips history from the asset.
    page.locator(".fm-detail-actions").get_by_text("Trips").click()
    page.get_by_role("button", name="Last 7 days").click()
    page.wait_for_selector(".fm-trip")
    page.wait_for_selector(".fm-progress", state="detached")
    n1 = page.locator(".fm-trip").count()
    ok(n1 >= 6 and page.locator(".fm-day").count() >= 4, f"history: trips grouped by day ({n1} trips)")
    ok(page.locator(".fm-stop").count() == n1, "history: a numbered stop marker per trip")
    ok(page.locator(".fm-legend").get_by_text("under 25 mph").is_visible(), "history: speed legend (mph for this user)")
    ok(page.locator(".fm-trip", has_text="Stopped at Demo ").count() == n1, "history: each stop named by its zone")
    ok(page.locator(".fm-exc").count() > 0 and page.locator(".fm-exc-host").count() > 0, "history: exceptions listed on the trip and drawn on the path")
    ok(page.locator(".fm-exc", has_text="Speeding").count() == 0 and page.locator(".fm-exc", has_text="Extended idle").count() > 0, "history: only rules ticked in Settings appear on trips (built-in Speeding is unticked)")
    page.wait_for_timeout(400)
    page.screenshot(path=str(SHOTS / "4-history.png"))
    page.locator(".fm-trip").first.click()
    ok(page.locator(".fm-trip--on").count() == 1 and page.get_by_text("Show all").is_visible(), "history: clicking a trip selects it")
    page.get_by_text("Show all").click()

    # Several assets at once.
    page.locator(".fm-picker-input").click()
    page.locator(".fm-picker-input").fill("loader")
    page.get_by_text("matching").click()
    page.get_by_role("button", name="Done").click()
    page.get_by_role("button", name="Yesterday").click()
    page.wait_for_timeout(700)
    page.wait_for_selector(".fm-progress", state="detached")
    page.wait_for_selector(".fm-trip-asset")
    assets = set(page.locator(".fm-trip-asset").all_inner_texts())
    ok(len(assets) >= 3, f"history: several assets together ({len(assets)} with trips)")
    page.get_by_role("button", name="Asset", exact=True).click()
    ok(page.locator(".fm-legend-item", has_text="Demo ").count() == len(assets), "history: colour by asset → legend names each asset")
    page.wait_for_timeout(400)
    page.screenshot(path=str(SHOTS / "5-history-multi.png"))
    with page.expect_download() as dl:
        page.get_by_role("button", name="Export CSV").click()
    csv = pathlib.Path(dl.value.path()).read_bytes().decode("utf-8-sig").strip().split("\r\n")
    ok(len(csv) == page.locator(".fm-trip").count() + 1 and csv[0].startswith("Asset,Driver,Start"), "history: CSV has one line per trip shown")
    page.locator('input[aria-label="From date"]').fill("2020-01-01")
    page.get_by_role("button", name="Show dates").click()
    ok(page.get_by_text("31 days or fewer").is_visible(), "history: an over-long period is refused with the reason")

    # Settings: clear flags sooner.
    page.get_by_role("tab", name="Live map").click()
    page.locator(".fm-picker-clear").click()
    page.get_by_role("button", name="Settings").click()
    page.wait_for_selector(".fm-drawer")
    ok(page.locator(".fm-rule").count() >= 8, "settings: every rule listed with its colour")
    page.locator(".fm-drawer select").first.select_option("1")
    page.screenshot(path=str(SHOTS / "6-settings.png"))
    page.get_by_role("button", name="Save").click()
    page.wait_for_selector(".fm-drawer", state="detached")
    page.wait_for_function("document.querySelectorAll('.fm-mk').length === 15")
    ok(flag_colors(page, "Demo Service Truck 104") == ["#2e7d32"] and chip_count(page, "High coolant temp") == 0, "settings: 1-hour clearing drops the flag that ended 2 hours ago")

    # ================= Part 2: inside MyGeotab (mock api) =================
    page.goto(BASE + "index.html")
    page.evaluate(MOCK)
    page.wait_for_selector(".fm-mk")
    ok(page.get_by_text("Standalone preview").count() == 0 and page.locator(".fm-row").count() == 3, "MyGeotab: the database's assets, no preview banner")
    ok(flag_colors(page, "Demo Rig 1") == ["#2e7d32"] and flag_colors(page, "Demo Rig 2") == ["#0000ff"], "MyGeotab: colours read from the database's rules")
    ok(flag_colors(page, "Demo Rig 3") == ["#0000ff"], "MyGeotab: an exception that ended 29 hours ago has cleared; one going for 40 days (last data 30 h ago) still shows")
    ok(page.evaluate("window.__db.log.filter(l => l === 'Get:ExceptionEvent').length") % 3 == 0, "MyGeotab: one exception request per flag rule")
    page.locator(".fm-row", has_text="Demo Rig 1").click()
    page.wait_for_selector(".fm-kv")
    ok("km/h" in page.locator(".fm-kv").inner_text(), "MyGeotab: units follow the signed-in user (metric here)")
    page.get_by_role("button", name="Settings").click()
    page.locator(".fm-rule-label", has_text="Speeding").click()
    page.get_by_role("button", name="Save").click()
    page.wait_for_selector(".fm-drawer", state="detached")
    page.wait_for_function("window.__db.store.length === 1")
    saved = page.evaluate("window.__db.store[0].details")
    ok(saved["kind"] == "settings" and "RuleSpeedId" in saved["flagRuleIds"] and saved["by"] == "pat.demo@example.com", "MyGeotab: settings saved to AddInData for everyone")
    page.wait_for_function("[...document.querySelectorAll('.fm-flag-chip')].some(c => c.textContent.includes('Speeding') && c.querySelector('b').textContent === '1')")
    ok(chip_count(page, "Speeding") == 1, "MyGeotab: a built-in rule becomes a flag once ticked")
    # Read-only user.
    page.evaluate("window.__db.readOnly = true")
    page.get_by_role("button", name="Settings").click()
    page.locator(".fm-drawer select").first.select_option("4")
    page.get_by_role("button", name="Save").click()
    page.wait_for_selector(".fm-drawer", state="detached")
    page.get_by_role("button", name="Settings").click()
    ok(page.get_by_text("Saved in this browser only").is_visible(), "MyGeotab: a user who can't write AddInData keeps the change locally and is told so")
    page.get_by_role("button", name="Cancel").click()
    # Leaving the page stops the refresh.
    page.evaluate("window.__addin.blur()")
    page.wait_for_timeout(300)
    before = page.evaluate("window.__db.log.length")
    page.evaluate("window.__addin.focus(window.__api, {})")
    page.wait_for_function(f"window.__db.log.length > {before}")
    ok(True, "MyGeotab: coming back to the page refreshes at once")

    real = [e for e in errors if "favicon" not in e]
    ok(not real, "no console errors" + (": " + " | ".join(real[:3]) if real else ""))
    browser.close()

print(f"\n{checks} checks passed")
