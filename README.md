# Fleet Map — MyGeotab add-in

A live map and trips history page that GPSFMS controls, so its layout stays
put when MyGeotab's own Map page is redesigned.

* **Search at the top.** One search box in the top bar; tick as many assets
  as you need ("Select all matching" for a whole name pattern). Groups filter
  beside it. Nothing moves into a side panel.
* **Flags in the rule's own colour.** Every exception rule chosen in Settings
  shows as a triangle beside the asset while its exception is active — in the
  colour set on that rule in the database (`Rule.color`), read through the
  API. Several rules on one asset show several triangles.
* **Why it is flagged, on the map page.** Click an asset: **Events** lists
  each rule by name with how long it has been active (or when it ended), and
  **Engine faults, last 24 hours** lists the fault codes on that asset.
* **Flags clear.** A flag shows while the server lists the exception as active
  on the asset, and stays for a set number of hours after it ends (default 12,
  0–72 in Settings), then disappears.
* **Restricted Data Mode.** An asset on a suspended plan has no GPS position
  (the server answers latitude 1, longitude 1). It is listed and labelled,
  its events still show, and it is never drawn on the map.
* **Legend = filter.** The row under the top bar lists every flag rule with a
  count; click one to show only the assets carrying it.
* **Trips history** for up to 25 selected assets, up to 31 days: trips by day,
  path coloured by speed (or by asset), exceptions drawn on the path in the
  rule's colour, zones, numbered stops with stop / idle time and the zone or
  address, hover the path for time, speed and posted limit, CSV export, print.

Built on the GPSFMS standard stack: Vite + React 19 + TypeScript +
`@geotab/zenith`, Leaflet 1.9 (bundled, no CDN), OpenStreetMap streets and
Esri World Imagery satellite tiles.

## What it does not do

* It is its own page (a page add-in), not a change to MyGeotab's Map page —
  Geotab gives add-ins no way to move the search box on their page. Users open
  **Fleet Map** from the menu instead of Map.
* The base map is OpenStreetMap / Esri, not Google: no Street View, no traffic.
* A database with many custom rules gets a long legend: it shows the rules in
  use first, the rest behind "+N more rules". Untick rules you don't want as
  flags in Settings.
* Names on tightly packed assets overlap (no leader lines yet) — zoom in, or
  switch **Names** off and hover.
* Times are shown in the browser's time zone.

## Settings

Shared by everyone on the database (`AddInData`, add-in id
`a2dcJiy7CzkesofsC9RlV1Q`, one record, `details.kind = "settings"`):

| Field | Meaning |
|---|---|
| `flagRuleIds` | Rules drawn as flags. `null` = every rule that is not a Geotab built-in (the database's own rules). |
| `lingerHours` | Hours a flag stays after its exception ends. |
| `singleFlag` | Only the most recent flag per asset. |
| `refreshSeconds` | Live map refresh interval. |

A user whose clearance cannot write AddInData keeps the change in their own
browser and is told so. Base map, zones, names and path colouring are
per-browser preferences.

## API use

Once per page open: `Get` `Group`, `Device` (active), `Rule`, `Zone`,
`AddInData`, `User` (unit preference).

Also once, in the background: the full `Device` entity, to read `devicePlans`
(it cannot be asked for with a propertySelector) and mark suspended-plan
assets as Restricted Data Mode.

Live map, every refresh (default 30 s, only while the Live tab is showing and
the user is on the page): one `Get DeviceStatusInfo` — its `exceptionEvents`
are the exceptions active on each asset now. If flags are kept after they end
(`lingerHours` > 0), also one multiCall of `Get ExceptionEvent`, one request
per flag rule over just that many hours (a single fleet-wide request above 25
flag rules). Opening an asset: one `Get FaultData` for it, plus
`Get Diagnostic` for codes not yet seen.

Trips history loads in the order the screen needs it:

1. `Get Trip` + `Get ExceptionEvent` per asset (one multiCall per 12 assets) —
   the trip list and stop markers show as soon as this lands.
2. `Get LogRecord` only for the asset-days that have trips, from the day's
   first trip start to its last stop, newest day first, 4 per multiCall, drawn
   as each batch arrives.
3. `GetAddresses` for stops outside a zone and `GetRoadMaxSpeeds` per asset
   (both optional — a failure only loses the address or the posted limit).

Writes: `Add` / `Set` on `AddInData` only.

## Learned on the first live run (v1.1.0)

* A still-going exception does **not** come back from `Get ExceptionEvent`
  with an open end: its `activeTo` is the asset's latest data time. "Active
  now" is therefore taken only from `DeviceStatusInfo.exceptionEvents`.
* Restricted Data Mode: `DeviceStatusInfo` latitude 1 / longitude 1, and
  `Device.devicePlans` contains `Suspend`.

## Still to verify

1. The menu position: `config.json` uses `"path": "ActivityLink/"`.
2. `GetRoadMaxSpeeds` returns limits (hover a trip path).
3. Refresh cost on a large database: `DeviceStatusInfo` is about 2 KB per
   asset with its active exceptions — raise the refresh interval in Settings
   if needed.

## Develop

```
cd C:\Users\User\Projects\fleet-map-addin
npm install
npm run dev          # standalone preview with a made-up demo fleet
npm test             # rules: flags, clearing, trips, loaders, CSV, settings
npm run build        # typecheck + dist/
python test/run_browser_test.py   # optional: headless end-to-end (needs playwright)
```

`dist/` is committed — GitHub Pages serves it. `vite.config.ts` `base` is the
absolute Pages URL because MyGeotab injects the page into my.geotab.com.

## Push to GitHub & enable Pages

Create an empty public repo `Austin-GPSFMS/fleet-map-addin`, then:

```
cd C:\Users\User\Projects\fleet-map-addin
git init -b main
git add .
git commit -m "Fleet Map add-in v1.0.0"
git remote add origin https://github.com/Austin-GPSFMS/fleet-map-addin.git
git push -u origin main
```

Repo → Settings → Pages → Deploy from branch → `main` / root. Then in
MyGeotab: Administration → System → System Settings → Add-Ins → New Add-In →
paste `config.json`.

This repo is public: demo and test data are made up. Keep client names,
database names, user names and device ids out of code, tests and docs.
