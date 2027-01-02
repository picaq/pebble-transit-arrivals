/*
 * index.js — phone side of Transit Minute (PebbleKit JS).
 *
 * Responsibilities:
 *   1. Serve the Clay settings page and persist settings in PHONE
 *      localStorage (settings never live on the watch — see config.js).
 *   2. Take the location fix (navigator.geolocation — the watch does NOT
 *      use its Location sensor; that kept the @moddable/pebbleproxy and
 *      extra watch code out of the tiny watch heap, playbook §B).
 *   3. Answer watch requests ("nearby", "arrivals") using transit.js,
 *      doing ALL merging/sorting/formatting here so the watch just renders.
 */

var Clay = require("@rebble/clay");
var clayConfig = require("./config");
var transit = require("./transit");
var holidays = require("./holidayCalendar");
var localSecrets = require("./localSecrets");

// Runs INSIDE the Clay settings webview (serialized by Clay). Its only job:
// a confirmation dialog when any 🗑 delete toggle is on at save time.
// Defensive try/catch throughout — if anything about Clay's DOM changes,
// deletion degrades to working without a dialog rather than breaking the
// page.
function clayCustomFn() {
  var clayConfig = this;
  clayConfig.on(clayConfig.EVENTS.AFTER_BUILD, function () {
    try {
      var btn = document.querySelector('button[type="submit"]') ||
        document.querySelector(".button--submit");
      if (!btn) return;
      btn.addEventListener("click", function (e) {
        try {
          var doomed = [];
          var items = clayConfig.getAllItems();
          for (var i = 0; i < items.length; i++) {
            var cfg = items[i].config || {};
            if (cfg.messageKey && cfg.messageKey.indexOf("Del_") === 0 && items[i].get()) {
              doomed.push(cfg.label || cfg.messageKey);
            }
          }
          if (doomed.length && !window.confirm(
            "Permanently delete " + doomed.length + " favorite stop(s)?\n\n" +
            doomed.join("\n"))) {
            e.preventDefault();
            e.stopImmediatePropagation();
          }
        } catch (err) { /* fall through: save proceeds without a dialog */ }
      }, true);
    } catch (err) { /* ignore */ }
  });
}

// autoHandleEvents:false — we intercept webviewclosed so settings stay on
// the phone instead of being pushed to the watch key-by-key.
var clay = new Clay(clayConfig, clayCustomFn, { autoHandleEvents: false });

var SETTINGS_KEY = "settings.v1";

// localSecrets.apiKey is a local dev convenience (see scripts/inject-api-key.js
// and .env.example) — seeds the settings page before you've saved anything
// via Clay. It is never committed; on a fresh clone it's "".
// Agencies with a dedicated toggle on the settings page.
var TOGGLED_AGENCIES = ["SF", "BA", "CT", "HCC", "FCC", "AC", "GG", "SM", "SB"];
var AGENCY_DEFAULTS_VERSION = 2;

var DEFAULT_SETTINGS = {
  apiKey: localSecrets.apiKey || "",
  agencies: TOGGLED_AGENCIES.slice(),
  agencyDefaultsVersion: AGENCY_DEFAULTS_VERSION,
  radiusM: 500,
  railRadiusX: 1, // rail reach ×this and rank ÷this (1 = off); see transit511 stopScale
  maxStops: 8,
  hideFavKm: 19 // favorites farther than this are left out of the rows response (~12 mi)
};

/* -------------------------------------------------------------- favorites */

// The phone owns the favorites list (the watch keeps nothing persistent —
// watch code and storage cost watch heap, playbook §B). Managed from the
// watch (Select on the arrivals screen → "fav" request) and from the Clay
// settings page (each favorite gets a remove toggle).
var FAVS_KEY = "favorites.v1";
// Cap historical hidden records, never active favorites. Unfavoriting hides
// rather than deletes; preserve names for a bounded set of those records.
var MAX_FAVORITES = 100;

function loadFavs() {
  try {
    var list = JSON.parse(localStorage.getItem(FAVS_KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

// Keep every active favorite. The 100-record budget applies to hidden
// historical records after reserving space for active records; if active
// favorites alone exceed 100, retain all of them and no hidden history.
// Hidden records are newest-first too, so trim the oldest hidden records.
function saveFavs(list) {
  var out = list.slice();
  var active = 0;
  for (var i = 0; i < out.length; i++) if (!out[i].hide) active++;
  var hiddenLimit = Math.max(0, MAX_FAVORITES - active);
  var hidden = 0;
  for (var j = 0; j < out.length; j++) if (out[j].hide) hidden++;
  for (var k = out.length - 1; k >= 0 && hidden > hiddenLimit; k--) {
    if (out[k].hide) {
      out.splice(k, 1);
      hidden--;
    }
  }
  try {
    localStorage.setItem(FAVS_KEY, JSON.stringify(out));
    return true;
  } catch (e) {
    console.log("favorites: storage write failed: " + (e && e.message ? e.message : e));
    return false;
  }
}

function notifyFavoriteStorageFailure() {
  if (Pebble.showSimpleNotificationOnPebble) {
    Pebble.showSimpleNotificationOnPebble(
      "Favorites not saved", "Phone storage is full. Free space and try again.");
  }
}

// Collapse records that now name the same stop. Two of them can only exist
// because a code was retired under them: favoriting both Balboa Park platforms
// once made two records, and migrating both onto the station they became
// (buildRows, via getFavoriteStatus's `canon`) points them at one stop — which
// is precisely the doubled "Balboa Park (BA)" the settings page was showing.
// The earliest record wins the slot (favorites are newest-first), but a
// visible duplicate un-hides it: if you ever starred either platform, you want
// the station.
function dedupeFavs(list) {
  var seen = {};
  var out = [];
  list.forEach(function (f) {
    var key = f.agency + ":" + f.code;
    var kept = seen[key];
    if (kept) {
      if (!f.hide) delete kept.hide;
      return;
    }
    seen[key] = f;
    out.push(f);
  });
  return out;
}

// One-time import of the legacy watch-side favorites list (the watch sends
// its old favorites.v1 JSON with nearby requests until one succeeds).
function importLegacyFavs(raw) {
  var legacy;
  try {
    legacy = JSON.parse(raw);
  } catch (e) {
    return;
  }
  if (!Array.isArray(legacy)) return;
  var favs = loadFavs();
  var have = {};
  favs.forEach(function (f) { have[f.agency + ":" + f.code] = 1; });
  legacy.forEach(function (f) {
    if (f && f.agency && f.code && !have[f.agency + ":" + f.code]) {
      favs.push({ agency: String(f.agency), code: String(f.code), name: String(f.name || f.code) });
    }
  });
  if (saveFavs(favs)) console.log("imported " + legacy.length + " legacy watch favorites");
  else notifyFavoriteStorageFailure();
}

function loadSettings() {
  try {
    var raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      var stored = JSON.parse(raw);
      var addShuttles = stored.agencyDefaultsVersion !== AGENCY_DEFAULTS_VERSION;
      // Spread-merge equivalent (PKJS is ES5-ish): defaults fill gaps.
      var merged = {};
      for (var k in DEFAULT_SETTINGS) merged[k] = DEFAULT_SETTINGS[k];
      for (var j in stored) merged[j] = stored[j];
      if (addShuttles) {
        merged.agencies = Array.isArray(merged.agencies) ? merged.agencies.slice() : [];
        ["HCC", "FCC"].forEach(function (agency) {
          if (merged.agencies.indexOf(agency) < 0) merged.agencies.push(agency);
        });
        merged.agencyDefaultsVersion = AGENCY_DEFAULTS_VERSION;
        saveSettings(merged);
        clearRowsCache();
      }
      return merged;
    }
  } catch (e) {
    console.log("settings: parse failed, using defaults");
  }
  var copy = {};
  for (var d in DEFAULT_SETTINGS) copy[d] = DEFAULT_SETTINGS[d];
  return copy;
}

function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

/* ------------------------------------------------------------- rows cache */

// Cached-list boot: the last computed rows list is persisted so the watch
// can render a list the instant it asks (even at cold app launch), before
// any geolocation or network work runs. A non-fresh "nearby" request is
// answered from this cache AS FINAL — no stale:1 flag, so the watch never
// schedules its fresh:1 revalidation follow-up. That follow-up was a
// second full rows parse ~11 s into boot, and it aborted "memory full"
// deterministically once the boot allocations carved the whole arena
// (playbook §B, sixteenth recurrence, captured 2026-07-12). Freshness now
// comes from the short serve window below instead: a cache young enough to
// serve is young enough to be true (you're still where you were), and
// anything older takes the normal single-parse fresh path. Manual
// pull-to-refresh still forces fresh:1. Only the normal page-0 list is
// cached — "load more" pages (buildMoreRows) are not, so a launch never
// flashes a long list.
var ROWS_CACHE_KEY = "rows.v1";
var ROWS_CACHE_VERSION = 5;
var PAGE_SEEN_KEY = "pageSeen.v1";

function listStopKey(agency, code) {
  if ((agency === "HCC" || agency === "FCC") && String(code) === "4208876") {
    return "GCC:4208876";
  }
  if (agency === "FCC" && String(code) === "4242119") code = "4208881";
  return agency + ":" + code;
}

function loadPageSeen() {
  try { return JSON.parse(localStorage.getItem(PAGE_SEEN_KEY) || "{}"); }
  catch (e) { return {}; }
}

function recordPageRows(rows, more) {
  var seen = more ? loadPageSeen() : {};
  rows.forEach(function (r) { seen[listStopKey(r.a, r.c)] = 1; });
  try { localStorage.setItem(PAGE_SEEN_KEY, JSON.stringify(seen)); }
  catch (e) {}
}
// Serve-as-final window. Past it, eat the geolocation + network wait
// rather than show possibly-moved distances with no revalidation behind
// them (there is none anymore).
var ROWS_FRESH_MS = 3 * 60 * 1000; // 3 min

// "Load more stops" grows from max(settings.radiusM, MORE_RADIUS_M), then
// doubles per page up to MORE_RADIUS_MAX_M.
// Widening is free: agency stop lists are already cached on the phone, and
// the radius is just a filter over them (no extra 511 calls).
// MORE_RADIUS_MAX_M spans the whole 511 service area — past it there is
// genuinely nothing left to find, and an empty page is the honest answer.
var MORE_RADIUS_M = 5000;
var MORE_RADIUS_MAX_M = 200000; // 200 km — beyond the Bay Area's far edge
var MORE_PAGE = 8;
// Page-0 list shape: how many rows the opening screen arrives with. The watch
// grows past this on Down ("load more"), retaining up to LIST_RETAIN_MAX=24
// rows (main.js); the ROWS_BUDGET below fits all 14 of page 0, so FAV_ROWS_MAX
// is a pure anti-monopoly cap (favorites can't push every nearby stop off the
// list), sized so the whole favorites roster shows when you're near it.
// Under the old 880 B budget it was 6: 13 visible favorites once filled
// 1143 B by themselves — respond() (whose shed floor was "never shed
// favorites") sent the oversized payload, the watch's SECOND parse of it
// faulted "memory full", and every non-favorite was shed, which read as
// "local stops don't load" (playbook §B, fifteenth recurrence,
// 2026-07-12). Nearest FAV_ROWS_MAX favorites show; local stops fill the
// rest; capped-out favorites stay saved and reappear when you're nearer
// them (or trim the list / lower hideFavKm on the settings page).
var FAV_ROWS_MAX = 10;
// Page-0 list length. NOT a ceiling on the watch's list — the watch has no
// row cap and appends farther stops on Down for as long as they exist. This
// is just how many rows the opening screen arrives with (and what fits
// ROWS_BUDGET in one reply); "load more" pages grow the list past it.
var WATCH_LIST_CAP = 14;
// Page-0 wire budget, enforced in respond(). 1600 B fits 14 compact rows
// (~100 B each) plus wrapper. RELAXED 2026-07-12 from 880 B — a 32 KB-arena
// trade (playbook §B, seventh/fifteenth recurrences) that the 72 KB heap
// on firmware ≥ v4.21.0 lifted; the parse spike is ~2× wire size, trivial
// against ~23 KB of free chunk. Revert to 880 for any 32 KB-firmware
// device. Budgets now bound the parse spike and the AppMessage transport,
// not survival.
var ROWS_BUDGET = 1600;
// Wire budget for "load more" pages — tighter than page 0 because a
// load-more response is the ONE payload the watch must parse beside a
// retained full list (appending is its purpose). 1000 B fits a full
// MORE_PAGE of 8 stops. RELAXED 2026-07-12 from 400 B, which was sized to
// the measured ~750 B worst-case free chunk on the 32 KB arena (playbook
// §B, thirteenth recurrence) — revert to 400 for 32 KB firmware.
var MORE_BUDGET = 1000;

// Returns { rows, fix } — fix being the age in minutes of the location fix
// these distances were measured from, recomputed on the way out so a list
// built from a remembered position discloses the same staleness on a cached
// serve as it did when it was fresh. Absent for a live fix.
function loadRowsCache() {
  try {
    var e = JSON.parse(localStorage.getItem(ROWS_CACHE_KEY) || "null");
    if (!e || e.v !== ROWS_CACHE_VERSION || !e.rows ||
        Date.now() - e.ts > ROWS_FRESH_MS) return null;
    return {
      rows: e.rows,
      fix: e.fixTs ? Math.max(1, Math.round((Date.now() - e.fixTs) / 60000)) : 0
    };
  } catch (x) {
    return null;
  }
}

function saveRowsCache(rows, fixAgeMin) {
  try {
    var e = { v: ROWS_CACHE_VERSION, ts: Date.now(), rows: rows };
    // Store WHEN the fix was taken, not how old it was — the cache outlives
    // the moment, and an age frozen at build time would under-report by the
    // serve window every time it was replayed.
    if (fixAgeMin) e.fixTs = Date.now() - fixAgeMin * 60000;
    localStorage.setItem(ROWS_CACHE_KEY, JSON.stringify(e));
  } catch (x) {
    // Quota — carry on; the watch just waits for the fresh compute.
  }
}

// The cached rows embed the favorites block and each row's `f` star flag, so
// ANY change to the favorites list or to the settings that shape the list
// (agencies, radius, hide line) makes them a lie. They are served as FINAL
// (no stale:1, no revalidation — see the cache comment above), so a stale
// entry is not merely early, it is what the watch shows for the rest of the
// serve window. Favoriting a stop, quitting, and relaunching inside those
// 3 minutes used to replay the pre-favorite rows: the stop came back
// unstarred and a re-star silently unfavorited it (the toggle trusted the
// watch's `f` flag; protocol.setFav no longer lets it). Drop the cache on
// every write instead of trying to patch it — a newly starred stop may not
// even be among the cached rows.
function clearRowsCache() {
  try {
    localStorage.removeItem(ROWS_CACHE_KEY);
  } catch (x) {
    // Nothing to do — a failed removal just means the next request rebuilds.
  }
}

/* ------------------------------------------------------- last known fix */

// The last successful GPS fix, kept so the nearby list survives GPS being
// off, a denied permission, or a location provider that simply never
// answers. Before this, a geolocation failure was terminal for the request:
// both call sites logged and returned the bare string "No phone location",
// even though findNearbyStops needs nothing from the network — the distance
// loop in transit511 is pure math over the cached agency stop lists, so a
// lat/lon is the ONLY missing ingredient for a fully offline list.
//
// Deliberately unversioned in its TTL: a fix from yesterday still ranks the
// stops around home correctly, and the alternative (no list at all) is
// strictly worse. Staleness is disclosed instead of enforced — the rows
// response carries `fix`, the age in minutes, and the watch says so.
var FIX_KEY = "lastfix.v1";

function saveFix(lat, lon) {
  try {
    localStorage.setItem(FIX_KEY, JSON.stringify({ lat: lat, lon: lon, ts: Date.now() }));
  } catch (x) {
    // Quota — the fix is a convenience, not a requirement.
  }
}

function loadFix() {
  try {
    var f = JSON.parse(localStorage.getItem(FIX_KEY) || "null");
    return f && typeof f.lat === "number" && typeof f.lon === "number" ? f : null;
  } catch (x) {
    return null;
  }
}

// Every location request in this file goes through here. cb(lat, lon, ageMin)
// where ageMin is 0 for a live fix and the age in minutes of a remembered
// one; cb(null) when there is nothing at all to work with.
//
// Three escalating attempts, cheapest last:
//  1. The normal request. enableHighAccuracy:false already asks the OS for
//     the coarse wifi/cell fix rather than warming up the GPS radio.
//  2. On failure, one retry that accepts anything the OS has lying around
//     (maximumAge an hour, timeout short) — this is what answers when GPS
//     is off but the phone has been on wifi all day.
//  3. The remembered fix from a previous run.
function locate(cb) {
  var live = { enableHighAccuracy: false, timeout: 10000, maximumAge: 120000 };
  var anyCached = { enableHighAccuracy: false, timeout: 3000, maximumAge: 60 * 60 * 1000 };

  function ok(pos) {
    saveFix(pos.coords.latitude, pos.coords.longitude);
    cb(pos.coords.latitude, pos.coords.longitude, 0);
  }

  function fallback() {
    var f = loadFix();
    if (!f) {
      console.log("geolocation failed and no remembered fix");
      return cb(null);
    }
    var ageMin = Math.max(0, Math.round((Date.now() - f.ts) / 60000));
    console.log("geolocation failed: using remembered fix (" + ageMin + "m old)");
    cb(f.lat, f.lon, ageMin);
  }

  navigator.geolocation.getCurrentPosition(ok, function (geoErr) {
    console.log("geolocation failed: " + (geoErr && geoErr.message) + " — retrying coarse");
    navigator.geolocation.getCurrentPosition(ok, fallback, anyCached);
  }, live);
}

var journeyFix = null;
var journeyFrameTime = 0;
var journeyFrame = null;
var journeyLivePending = false;
var journeyLiveAt = 0;

function journeyFrameKey(req) {
  var values = {};
  Object.keys(req).forEach(function (key) {
    if (key !== "id" && key !== "layer" && key !== "p") values[key] = req[key];
  });
  return JSON.stringify(values);
}

function styleJourneyRows(map, req) {
  var current = req.pick ? map.current : map.selected;
  var destination = req.pick ? map.selected : map.destination === undefined ? req.d : map.destination;
  var previous = map.previous === undefined ? destination - 1 : map.previous;
  var bold = 0, dim = 0, previousMask = 0;
  for (var i = 0; i < map.rows.length; i++) {
    var stop = map.start + i;
    if (stop === current || stop === destination || stop === previous ||
        (req.pick && stop === (map.origin || 0))) bold |= 1 << i;
    if (stop === previous && stop !== current) previousMask |= 1 << i;
    if (stop < current || (stop === previous && stop !== current)) dim |= 1 << i;
  }
  map.bold = bold;
  map.dim = dim;
  map.previousMask = previousMask || undefined;
  delete map.origin;
  delete map.destination;
  delete map.previous;
}

function journeyFramePackets(req, fix) {
  var key = journeyFrameKey(req);
  var base = {};
  Object.keys(req).forEach(function (name) {
    if (name !== "id" && name !== "layer") base[name] = req[name];
  });
  var packets = [];
  var layer = 0;
  var shuttle = base.a === "HCC" || base.a === "FCC";
  var frame = shuttle ? require("./shuttleJourney").frame(base, fix, journeyFrameTime) :
    base.a !== "BA" && base.a !== "CT" ? require("./busJourney").frame(base, fix, journeyFrameTime) : null;
  if (!frame && base.a !== "BA" && base.a !== "CT") throw new Error("Tracking unavailable");
  for (;;) {
    if (layer) base.layer = layer;
    else delete base.layer;
    var journeys = require("./transitJourney");
    var map = frame ? frame(layer) : base.a === "BA" ? journeys.getBartJourney(base, fix, journeyFrameTime) :
      journeys.getJourney(base, fix, journeyFrameTime);
    if (req.pick) {
      map.title = "Destination";
      map.footer = req.pick === -1 ? "Select: set · Back: skip" : "Select: set · Back: cancel";

    }
    if (map.rows) styleJourneyRows(map, req);
    packets.push(map);
    if (!map.tile || !map.next) break;
    layer = map.next;
  }
  journeyFrame = { key: key, packets: packets };
  return packets;
}

function locateJourney(req, cb) {
  if (req.o !== undefined || req.pick > 0) return cb(journeyFix);
  navigator.geolocation.getCurrentPosition(function (pos) {
    journeyFix = {
      lat: pos.coords.latitude, lon: pos.coords.longitude,
      accuracy: pos.coords.accuracy, ts: pos.timestamp || Date.now(),
      heading: pos.coords.heading, speed: pos.coords.speed
    };
    cb(journeyFix);
  }, function () {
    journeyFix = null;
    cb(null);
  }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 6500 });
}

function respondJourney(req, settings, fix) {
  var map;
  try {
    if (!req.layer) {
      journeyFrameTime = Date.now();
      var packets = journeyFramePackets(req, fix);
      map = packets[0];
    } else {
      var key = journeyFrameKey(req);
      var index = Number(req.layer) - 1;
      if (!journeyFrame || journeyFrame.key !== key || !journeyFrame.packets[index]) {
        return respond(req.id, { type: "error", message: "Map frame expired" });
      }
      map = journeyFrame.packets[index];
    }
    if (!map) throw new Error("Tracking unavailable");
  } catch (err) {
    return respond(req.id, { type: "error", message: err.message });
  }
  if (req.layer) {
    delete map.progress;
    delete map.nextCode;
    delete map.nextWhen;
    return respond(req.id, map);
  }
  var nextCode = map.nextCode;
  var nextWhen = map.nextWhen;
  delete map.progress;
  delete map.nextCode;
  delete map.nextWhen;
  respond(req.id, map);
  if (!req.track || !nextCode || map.done || nextWhen > Date.now() + 30 * 60000 || !settings.apiKey || journeyLivePending ||
      Date.now() - journeyLiveAt < 120000) return;
  journeyLivePending = true;
  journeyLiveAt = Date.now();
  transit.getArrivals(req.a, nextCode, settings.apiKey, 10, function () {
    journeyLivePending = false;
  }, settings.agencies);
}

/* -------------------------------------------------- the pinned stop and
                                                        the launcher line */

// The stop the watch asked us to keep on the launcher: {a, c, n, l, ts},
// where `l` is a single route name when one was highlighted before exiting,
// and 0 for "every route at this stop".
//
// The phone's own note of what the watch pinned. The watch does not depend on
// it — it keeps its own record, which is the copy that survives a dead phone —
// but the phone knowing which stop matters keeps that stop's arrivals cached
// in preference to others.
var PIN_KEY = "pin.v1";

function loadPin() {
  try {
    var p = JSON.parse(localStorage.getItem(PIN_KEY) || "null");
    return p && p.a && p.c ? p : null;
  } catch (x) {
    return null;
  }
}

function savePin(p) {
  try {
    if (p) localStorage.setItem(PIN_KEY, JSON.stringify(p));
    else localStorage.removeItem(PIN_KEY);
  } catch (x) {
    // Quota — the watch's own copy is the one that matters anyway.
  }
}

/* ------------------------------------------------------------------ Clay */

Pebble.addEventListener("showConfiguration", function () {
  // Pre-populate the page with saved values.
  var s = loadSettings();
  clay.setSettings("ApiKey", s.apiKey);
  clay.setSettings("AgencySF", s.agencies.indexOf("SF") >= 0);
  clay.setSettings("AgencyBA", s.agencies.indexOf("BA") >= 0);
  clay.setSettings("AgencyCT", s.agencies.indexOf("CT") >= 0);
  clay.setSettings("AgencyHCC", s.agencies.indexOf("HCC") >= 0);
  clay.setSettings("AgencyFCC", s.agencies.indexOf("FCC") >= 0);
  clay.setSettings("AgencyAC", s.agencies.indexOf("AC") >= 0);
  clay.setSettings("AgencyGG", s.agencies.indexOf("GG") >= 0);
  clay.setSettings("AgencySM", s.agencies.indexOf("SM") >= 0);
  clay.setSettings("AgencySB", s.agencies.indexOf("SB") >= 0);
  clay.setSettings("ExtraAgencies", s.agencies.filter(function (code) {
    return TOGGLED_AGENCIES.indexOf(code) < 0;
  }).join(","));
  clay.setSettings("RadiusM", s.radiusM);
  clay.setSettings("RailRadiusX", s.railRadiusX);
  clay.setSettings("MaxStops", s.maxStops);
  clay.setSettings("HideFavKm", s.hideFavKm);

  // Append a remove-toggle per saved favorite before the submit button.
  // Clay serializes this.config at generateUrl() time, so rebuilding it per
  // open keeps the section in sync with the current favorites list.
  var favs = loadFavs();
  var cfg = clayConfig.slice(0, clayConfig.length - 1);
  if (favs.length) {
    var items = [
      { type: "heading", defaultValue: "Favorite stops" },
      {
        type: "text",
        defaultValue:
          "Toggle whether a favorite appears on the watch (unfavoriting " +
          "on the watch does the same thing — nothing is deleted either way)."
      }
    ];
    favs.forEach(function (f) {
      items.push({
        type: "toggle",
        messageKey: "Show_" + f.agency + "_" + f.code,
        label: f.name + " (" + f.agency + ")",
        defaultValue: !f.hide
      });
    });
    items.push({
      type: "text",
      defaultValue:
        "To delete a stop permanently, check its 🗑 toggle below and save " +
        "(you'll be asked to confirm)."
    });
    favs.forEach(function (f) {
      items.push({
        type: "toggle",
        messageKey: "Del_" + f.agency + "_" + f.code,
        label: "🗑 " + f.name + " (" + f.agency + ")",
        defaultValue: false
      });
    });
    cfg.push({ type: "section", items: items });
  }
  cfg.push(clayConfig[clayConfig.length - 1]); // submit
  clay.config = cfg;

  Pebble.openURL(clay.generateUrl());
});

Pebble.addEventListener("webviewclosed", function (e) {
  if (!e || !e.response) return;
  // Second arg false => object keyed by messageKey, values under .value.
  var dict = clay.getSettings(e.response, false);
  var val = function (key, fallback) {
    return dict[key] !== undefined && dict[key].value !== undefined
      ? dict[key].value
      : fallback;
  };

  var agencies = [];
  if (val("AgencySF", true)) agencies.push("SF");
  if (val("AgencyBA", true)) agencies.push("BA");
  if (val("AgencyCT", true)) agencies.push("CT");
  if (val("AgencyHCC", true)) agencies.push("HCC");
  if (val("AgencyFCC", true)) agencies.push("FCC");
  if (val("AgencyAC", true)) agencies.push("AC");
  if (val("AgencyGG", true)) agencies.push("GG");
  if (val("AgencySM", true)) agencies.push("SM");
  if (val("AgencySB", true)) agencies.push("SB");
  String(val("ExtraAgencies", ""))
    .split(",")
    .forEach(function (code) {
      code = code.trim().toUpperCase();
      if (code && agencies.indexOf(code) < 0) agencies.push(code);
    });

  var settings = {
    apiKey: String(val("ApiKey", "")).trim(),
    agencies: agencies,
    knownExtraAgencies: loadSettings().knownExtraAgencies || [],
    agencyDefaultsVersion: AGENCY_DEFAULTS_VERSION,
    radiusM: Number(val("RadiusM", 500)) || 500,
    railRadiusX: Number(val("RailRadiusX", 1)) || 1,
    maxStops: Number(val("MaxStops", 8)) || 8,
    hideFavKm: Number(val("HideFavKm", 19)) || 19
  };
  try { saveSettings(settings); }
  catch (e) {
    if (Pebble.showSimpleNotificationOnPebble) {
      Pebble.showSimpleNotificationOnPebble("Settings not saved", "Phone storage unavailable. Try again.");
    }
    console.log("Settings storage write failed");
    return;
  }
  // Agencies, radius and the hide line all shape the rows list, and the
  // favorite show/hide/delete toggles below rewrite its star flags — every
  // cached row is suspect after a save.
  clearRowsCache();
  console.log("settings saved; agencies=" + settings.agencies.join(","));

  // Deletions first (🗑 toggles, confirmed in the webview), then apply the
  // show/hide toggles to what's left. Hiding keeps the favorite saved.
  var favs = loadFavs();
  var kept = favs.filter(function (f) {
    return !val("Del_" + f.agency + "_" + f.code, false);
  });
  var changed = favs.length - kept.length;
  kept.forEach(function (f) {
    var hide = !val("Show_" + f.agency + "_" + f.code, !f.hide);
    if (hide !== !!f.hide) {
      if (hide) f.hide = 1;
      else delete f.hide;
      changed++;
    }
  });
  if (changed) {
    if (saveFavs(kept)) {
      console.log("favorites changed via settings: " + changed);
    } else notifyFavoriteStorageFailure();
  }

  // Nudge the watch so it can re-run its nearby search.
  Pebble.sendAppMessage({ SettingsChanged: 1 });
});

/* --------------------------------------------------------- watch requests */

function utf8Size(value) {
  var size = 0;
  for (var i = 0; i < value.length; i++) {
    var code = value.charCodeAt(i);
    if (code < 0x80) size++;
    else if (code < 0x800) size += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length &&
        value.charCodeAt(i + 1) >= 0xdc00 && value.charCodeAt(i + 1) <= 0xdfff) {
      size += 4;
      i++;
    } else size += 3;
  }
  return size;
}

function respond(id, body, budget) {
  delete body.id;
  body.id = id;
  var payload = JSON.stringify(body);
  // The rows payload budget is enforced HERE, on the final wire payload.
  // It used to run inside buildRows, before `id` (and `stale:1` on
  // cache-served replies) were appended — the overhead pushed an exactly-
  // budgeted list to 884 B on the wire and the watch crashed "memory full"
  // parsing it (playbook §B, seventh recurrence). The budget is ABSOLUTE:
  // rows are farthest-first from the tail (farthest by the effective/rank
  // distance the list is ordered by — a scaled-in rail station is not shed
  // ahead of a bus stop that ranks below it), non-favorites behind the
  // favorites block, so popping sheds all non-favorites first and then
  // favorites farthest-first as the last resort. Favorites used to be
  // exempt — 13 of them alone made a 1143 B payload that crashed the
  // watch parse (fifteenth recurrence); an oversized payload is strictly
  // worse than a hidden row. Callers can pass a tighter budget: "load
  // more" pages must fit MORE_BUDGET because they are the one response
  // that parses beside a retained full list (thirteenth recurrence).
  if (body.type === "rows" && body.rows && body.rows.length) {
    var cap = budget || ROWS_BUDGET;
    var rows = body.rows;
    while (utf8Size(payload) > cap && rows.length > 1) {
      rows.pop();
      payload = JSON.stringify(body);
    }
  }
  var maxBytes = body.type === "rows" ? (budget || ROWS_BUDGET) : 2600;
  if (utf8Size(payload) > maxBytes) {
    body = { type: "error", message: "Response too large", id: id };
    payload = JSON.stringify(body);
  }
  console.log("resp id=" + id + " type=" + body.type + " " + utf8Size(payload) + "B");
  function sent() {
    if (body.type === "rows") recordPageRows(body.rows || [], budget === MORE_BUDGET);
  }
  Pebble.sendAppMessage(
    { Response: payload },
    sent,
    function () {
      // One retry — AppMessage can transiently fail while the proxy is busy.
      // Record page identities only after the watch acknowledges the response.
      setTimeout(function () {
        Pebble.sendAppMessage({ Response: payload }, sent);
      }, 500);
    }
  );
}

function formatDistM(m) {
  if (m < 1000) return Math.round(m) + " m";
  return (m / 1000).toFixed(1) + " km";
}

// " · IB · 8,14,49" from an agency stop-info entry: the direction (capped at
// 2) and then EVERY route serving the stop.
//
// The line list is deliberately uncapped. It used to be cut to a 14-char
// budget with a trailing "+", which is the one thing a rider cannot act on —
// "something else also stops here, good luck" is worse than a longer string,
// and the watch already ellipsizes a subtitle that overruns its row. What the
// list must not do is overrun the PAYLOAD: respond() sheds whole rows to stay
// inside ROWS_BUDGET, so an unbounded subtitle would silently drop stops off
// the end of the list. LINES_CHAR_BUDGET therefore still exists as a payload
// backstop, set far above any real stop (measured worst case in the Bay Area
// is ~30 chars, at Market & 5th) rather than as a display cap.
var LINES_CHAR_BUDGET = 60;
var LIVE_ROW_HORIZON_MS = 70 * 60000;
function dirLinesSuffix(info) {
  if (!info) return "";
  var s = "";
  if (info.dirs.length) s += " · " + info.dirs.slice(0, 2).join("/");
  if (info.lines.length) {
    var lines = "";
    for (var i = 0; i < info.lines.length; i++) {
      var next = lines ? lines + "," + info.lines[i] : info.lines[i];
      if (next.length > LINES_CHAR_BUDGET) break; // payload backstop only
      lines = next;
    }
    s += " · " + lines;
  }
  return s;
}

function linesSuffix(info) {
  if (!info || !info.lines.length) return "";
  var lines = "";
  for (var i = 0; i < info.lines.length; i++) {
    var next = lines ? lines + "," + info.lines[i] : info.lines[i];
    if (next.length > LINES_CHAR_BUDGET) break;
    lines = next;
  }
  return lines ? " · " + lines : "";
}

function noArrivalSubtitle(agency, dist, info) {
  // Put route identities directly after the status so a fitted watch subtitle
  // reaches them before optional distance text.
  return agency + " · no arrivals" + linesSuffix(info) +
    (dist !== undefined ? " · " + formatDistM(dist) : "");
}

function hasLiveWithin(info, now) {
  if (!info || !info.liveTimes) return false;
  for (var i = 0; i < info.liveTimes.length; i++) {
    if (info.liveTimes[i] >= now - 60000 &&
        info.liveTimes[i] <= now + LIVE_ROW_HORIZON_MS) return true;
  }
  return false;
}

function noLiveKnown(agency, code, info, map) {
  if (!transit.stopInfoKnown(agency, code, map)) return false;
  if ((agency === "HCC" || agency === "FCC") && (!info || info.liveKnown !== true)) return false;
  if (info && info.liveKnown === false) return false;
  // Persisted pre-liveTimes maps cannot say whether an observed vehicle is
  // still inside the window. Keep them visually unknown until refreshed.
  if (info && !Array.isArray(info.liveTimes)) return false;
  return !hasLiveWithin(info, Date.now());
}

function combineInfo(a, b) {
  if (!a) return b;
  if (!b) return a;
  var out = { dirs: [], lines: [], liveTimes: [], liveKnown: true };
  [a, b].forEach(function (source) {
    if (source.liveKnown === false || !Array.isArray(source.liveTimes)) out.liveKnown = false;
    (source.dirs || []).forEach(function (v) {
      if (out.dirs.indexOf(v) < 0) out.dirs.push(v);
    });
    (source.lines || []).forEach(function (v) {
      if (out.lines.indexOf(v) < 0) out.lines.push(v);
    });
    (source.liveTimes || []).forEach(function (v) { out.liveTimes.push(v); });
  });
  return out;
}

/* ------------------------------------------------------ direction tokens */

// A stop code is direction-specific far more often than its name admits, and
// the two 511 agencies that matter here disagree about where they say so:
//
//   Caltrain  spells it into the NAME — "Bayshore Caltrain Station Northbound"
//   BART      doesn't say at all — three ids share "12th Street / Oakland
//             City Center"; only the live DirectionRef distinguishes them
//   Muni      likewise: the two sides of a street share one name
//
// Live DirectionRef vocabulary, sampled 2026-07-14: BA and CT report "N"/"S",
// SF reports "IB"/"OB" (plus a little "N"/"S"). Folding Caltrain's spelled-out
// "…bound" onto those same tokens gives one vocabulary for every agency.
var BOUND_RE = /\s+(North|South|East|West)bound\b/i;
var BOUND_TOKEN = { NORTH: "N", SOUTH: "S", EAST: "E", WEST: "W" };

// Every Caltrain stop is "<place> Caltrain Station <bound>". The row already
// carries "CT · " in its subtitle, so those two words are pure width — they
// cost half a row and say nothing.
var AGENCY_FILLER_RE = /\s+Caltrain Station\b/i;

// The title's token is a SINGLE letter — N, S, E, W, I (inbound), O
// (outbound) — because on the title it is not there to be read as a word: it
// is there to tell two otherwise identical rows apart at a glance, and the
// row has ~17 renderable chars to spend on the stop's actual name. The
// subtitle spells the same direction out in full ("· IB ·", dirLinesSuffix),
// where there is room for it.
//
// "" when the code is NOT direction-specific — two DirectionRefs at one code
// means both directions board there and no token would tell them apart.
function dirToken(info) {
  if (!info || info.dirs.length !== 1) return "";
  return String(info.dirs[0]).charAt(0).toUpperCase();
}

// Set off from the name so a lone letter doesn't read as part of it
// ("Bayshore · N", not "Bayshore N", which invites reading a street name).
// The middot matches the subtitle's separator; an em dash rendered correctly
// on hardware but read heavier than the row wanted.
var TOKEN_SEP = " · ";

// List-row stop names: the row fits ~17 chars of Gothic-Bold 18 before the
// watch ellipsizes, and a dumb character cap ("Mansell St & San") spends
// that width on street-type words instead of the distinguishing cross
// street. Compress instead of cutting: always shorten street-type words
// ("Powell Street" → "Powell St"); if the name still exceeds LIST_NAME_MAX,
// drop the types where they end an intersection segment ("San Bruno Ave &
// Mansell St" → "San Bruno & Mansell"); only then hard-cut. Phone-side
// only — the watch renders the string verbatim, and a watch-side expansion
// dictionary would cost bytecode = heap (playbook §B).
// Char cap on a row's display name. It approximates what actually FITS the
// row (~24 chars of Gothic-Bold 18 in 188 px) rather than being an arbitrary
// bound, and that matters: compressStopName only abbreviates and drops street
// types once the name EXCEEDS this, so a cap set far above the real width
// would stop compressing and let the watch ellipsize instead — turning
// "San Bruno & Wayland" into the strictly worse "San Bruno Ave & Wayl…".
// Raised 20 -> 24 on 2026-07-14: the direction token spends 3 of these, and
// letters are what make a stop recognizable.
var LIST_NAME_MAX = 24;
var STREET_TYPES = [
  ["Street", "St"], ["Avenue", "Ave"], ["Boulevard", "Blvd"],
  ["Road", "Rd"], ["Drive", "Dr"], ["Court", "Ct"], ["Place", "Pl"],
  ["Terrace", "Ter"], ["Lane", "Ln"], ["Highway", "Hwy"],
  ["Square", "Sq"], ["Circle", "Cir"], ["Parkway", "Pkwy"],
  ["Station", "Sta"]
];
var ABBREV_RES = STREET_TYPES.map(function (t) {
  return [new RegExp("\\b" + t[0] + "\\b", "gi"), t[1]];
});
// Trailing street type of one intersection segment. The required leading
// space keeps a Saint-style street name intact ("St Marys Ave" loses only
// the "Ave"), and anchoring to the segment end keeps interior words
// ("St Francis Blvd" keeps "St Francis").
var TYPE_SUFFIX_RE = new RegExp(
  " (" + STREET_TYPES.map(function (t) { return t[1]; }).join("|") + ")$"
);
// Word-boundary hard cut with dangling-stub protection: drop a trailing
// STUB of a word ("12th St / Oakland Ci" -> "… Oakland"), but never a real
// fragment. A longer fragment is still doing the work of telling two stops
// apart: "San Bruno Ave & Wayland St" and "San Bruno Ave & Thornton Ave" cut
// to "San Bruno & Wayla" and "San Bruno & Thorn", whereas rounding both back
// to a word boundary collapses them BOTH to "San Bruno" — one useless label
// on two different stops, 70 m apart.
function hardCutWords(str, max) {
  if (str.length <= max) return str;
  var cut = str.slice(0, Math.max(0, max));
  var sp = cut.lastIndexOf(" ");
  if (sp > 0 && cut.length - sp - 1 <= 2) cut = cut.slice(0, sp);
  return cut.replace(/[ &,/]+$/, "");
}

// Intersections are joined with "&" by most agencies but some (County
// Connection observed 2026-08-06) spell it out as "and" instead — recognize
// both so the segment-aware cut below still applies to those names, instead
// of falling through to the plain hard cut and needing to touch both sides.
var INTERSECTION_RE = /\s+(&|and)\s+/i;

function compressStopName(name, max) {
  max = max || LIST_NAME_MAX;
  var out = String(name);
  ABBREV_RES.forEach(function (r) { out = out.replace(r[0], r[1]); });
  if (out.length <= max) return out;

  var m = INTERSECTION_RE.exec(out);
  if (m) {
    var sep = m[0];
    var first = out.slice(0, m.index).replace(TYPE_SUFFIX_RE, "");
    var last = out.slice(m.index + sep.length).replace(TYPE_SUFFIX_RE, "");
    out = first + sep + last;
    if (out.length > max) {
      // The cross street is what actually tells two stops on the same main
      // street apart ("Danville Blvd and El Cerro" vs "Danville Blvd and
      // Hartz"), so it gets first claim on the budget: shrink the near-side
      // street to whatever's left instead of char-slicing the whole string
      // left-to-right, which used to chop the cross street off entirely
      // (a hard cut at `max` landed inside "and", leaving a 1-char stub that
      // the dangling-stub rule then dropped along with everything after it).
      var room = max - sep.length;
      var lastBudget = Math.min(last.length, Math.max(4, Math.ceil(room * 0.6)));
      last = hardCutWords(last, lastBudget);
      first = hardCutWords(first, Math.max(0, room - last.length));
      out = (first + sep + last).replace(/[ &,/]+$/, "");
    }
    return out;
  }

  return hardCutWords(out, max);
}

// The display name for a stop: the compressed name, then " — " and the
// single-letter direction. This is the ONE place a stop's label is composed —
// the watch list, the favorite records the phone stores, and the Clay settings
// page all show whatever comes out of here, which is why the token has to be
// part of the name and not only the subtitle: the settings page shows no
// subtitle at all, and two "Bayshore Caltrain St" toggles are unusable.
//
// The token gets its own reserved width instead of competing for the name's:
// it is the difference between two real, distinct places, so it must survive
// the cut that a long name would otherwise force on it.
function stopLabel(rawName, info) {
  var name = String(rawName);
  var token = "";
  var m = BOUND_RE.exec(name); // Caltrain says it in the name…
  if (m) {
    token = BOUND_TOKEN[m[1].toUpperCase()];
    name = name.slice(0, m.index) + name.slice(m.index + m[0].length);
  }
  name = name.replace(AGENCY_FILLER_RE, "");
  if (!token) token = dirToken(info); // …everyone else, in the live feed
  var budget = token
    ? LIST_NAME_MAX - token.length - TOKEN_SEP.length
    : LIST_NAME_MAX;
  var out = compressStopName(name, budget);
  return token ? out + TOKEN_SEP + token : out;
}

// Build the display-ready rows list the watch renders verbatim: favorites
// (nearest first, dimmed when serviceless) followed by nearby non-favorite
// stops.
//
// "Nearest" in both blocks means nearest by EFFECTIVE distance — real
// distance ÷ railRadiusX for a rail stop (transit511's stopScale, which
// decides that per stop: whole agencies for BART/Caltrain/ferry, plus
// anything at a Muni Metro subway station; the provider hands back `eff`
// beside `dist` so rail knowledge stays behind the provider boundary). A far
// station therefore interleaves with the bus stops it's worth as much as
// instead of sitting at the bottom. Rows always DISPLAY the real distance.
//
// Favorites farther than settings.hideFavKm — × railRadiusX for a rail
// favorite, the same reach the nearby search now gives it
// (getFavoriteStatus flags them far:1) — are left out entirely: no payload
// bytes, no arrival-check API calls (they reappear when you get closer, and
// stay editable on the settings page) — but they are NOT suppressed from the
// nearby block, or a station starred from a deep "load more" page would have
// no row at all. Names carry the direction token (stopLabel) and subtitles the
// serving lines (dirLinesSuffix, which spells the direction out again), both
// from the cached agency-wide stop-info map.
// All formatting lives here because watch code costs watch heap (playbook §B).
function buildRows(req, lat, lon, settings, fixAgeMin) {
  transit.findNearbyStops(lat, lon, settings, function (err, stops) {
    if (err) return respond(req.id, { type: "error", message: err.message });
    // Hidden favorites cost nothing: no status lookups, no payload, no spot
    // in the favorites block. Their stop can still show up as an ordinary
    // unstarred nearby row when physically close (only the favorites we
    // actually emit are suppressed from the nearby block, and a hidden one
    // never gets that far) — starring it there unhides it.
    var allFavs = loadFavs(); // the records themselves — see the repair below
    var originalFavs = JSON.stringify(allFavs);
    var favs = allFavs.filter(function (f) { return !f.hide; });
    var hideM = (Number(settings.hideFavKm) || 19) * 1000;
    var bothShuttles = settings.agencies.indexOf("HCC") >= 0 &&
      settings.agencies.indexOf("FCC") >= 0;

    var assemble = function (favStatus, infoByAgency) {
      if (originalFavs !== JSON.stringify(loadFavs()) ||
          JSON.stringify(settings) !== JSON.stringify(loadSettings())) {
        return respond(req.id, { type: "error", message: "Settings changed; refresh stops" });
      }
      var infoFor = function (agency, code) {
        return infoByAgency[agency] && infoByAgency[agency][code];
      };
      var status = {}; // "AGENCY:code" -> {dist, name, hasArr}
      (favStatus || []).forEach(function (f) {
        status[f.agency + ":" + f.code] = f;
      });

      // Favorite records heal here rather than needing to be re-starred:
      //
      //   code — a BART favorite may point at a stop code that no longer
      //          exists: a PLATFORM id (901801), or a bare STATION id from the
      //          brief spell when stations were undirected (901809). Both now
      //          live under a station-direction code. getFavoriteStatus returns
      //          the station as `canonBase`; the DIRECTION is only knowable
      //          from live data, so it is resolved here, off the stop-info map,
      //          which keys the retired platform ids for exactly this purpose.
      //          Left alone the record resolves to nothing and its arrivals
      //          come back empty forever.
      //   name — what the settings page shows, and it was whatever compressed
      //          string the watch happened to send at the time. Records
      //          written before stopLabel existed read "Bayshore Caltrain St"
      //          twice over, with nothing to tell the two platforms apart.
      var favsRepaired = false;
      var emitted = {}; // agency:code already in the favorites block

      var favRows = [];
      favs.forEach(function (f) {
        var hillsdale = listStopKey(f.agency, f.code) === "GCC:4208876";
        var shared = bothShuttles && hillsdale;
        var rowAgency = f.agency;
        if (hillsdale && settings.agencies.indexOf("HCC") >= 0) rowAgency = "HCC";
        else if (hillsdale && settings.agencies.indexOf("FCC") >= 0) rowAgency = "FCC";
        var st = status[f.agency + ":" + f.code];
        var dist = st && st.dist >= 0 ? st.dist : undefined;
        // Beyond the hide line — per-stop: a rail favorite reaches
        // hideFavKm × railRadiusX (getFavoriteStatus computes the flag).
        if (st && st.far) return;
        if (st && st.canonCode && String(f.code) !== String(st.canonCode)) {
          f.code = String(st.canonCode);
          favsRepaired = true;
        }
        if (st && st.canonBase) {
          // Which way was this stop? The retired platform's own live entry
          // says so. A platform serving both directions (Bay Fair, Coliseum)
          // takes the first — those two records were indistinguishable
          // duplicates anyway, which is what started all this; dedupeFavs
          // merges them. Nothing running at all (deep night) falls back to N.
          var old = infoFor(f.agency, f.code);
          var dir = (old && old.dirs.length && old.dirs[0]) || "N";
          f.code = st.canonBase + "-" + dir; // shared object — allFavs sees it
          favsRepaired = true;
        }
        // Two records can land on one stop the moment a migration merges them
        // (both Balboa Park platforms -> the station). Emit the row once; the
        // redundant record is dropped from storage by dedupeFavs below.
        var favKey = listStopKey(f.agency, f.code);
        if (emitted[favKey]) return;
        emitted[favKey] = 1;
        // hasArr is a boolean from the stop-info map (false = checked, nothing
        // arriving; undefined = not checked, e.g. beyond the hide line — leave
        // those undimmed). It used to be 0/1, hence the earlier `=== 0`.
        var info = infoFor(rowAgency, f.code);
        var noArr = noLiveKnown(rowAgency, f.code, info,
          infoByAgency[rowAgency]);
        if (shared) {
          info = combineInfo(infoFor("HCC", f.code), infoFor("FCC", f.code));
          noArr = noLiveKnown("HCC", f.code, infoFor("HCC", f.code), infoByAgency.HCC) &&
            noLiveKnown("FCC", f.code, infoFor("FCC", f.code), infoByAgency.FCC);
        }
        var label = st && st.name ? stopLabel(st.name, info) : String(f.name);
        if (st && st.name && f.name !== label) {
          f.name = label;
          favsRepaired = true;
        }
        var row = {
          a: rowAgency, c: f.code,
          n: label,
          s: noArr
            ? noArrivalSubtitle(shared ? "GCC" : rowAgency, dist, info)
            : (shared ? "GCC" : rowAgency) +
              (dist !== undefined ? " · " + formatDistM(dist) : "") + dirLinesSuffix(info),
          f: 1,
          // Rank (not display) distance: getFavoriteStatus divides a rail
          // stop by railRadiusX, so a starred station sorts among the
          // stops it's worth as much as. Unknown distance sorts last.
          _d: st && st.eff >= 0 ? st.eff : 1e9
        };
        if (shared) row.d = "GCC";
        if (noArr) row.m = 1;
        favRows.push(row);
      });
      favRows.sort(function (x, y) { return x._d - y._d; });
      // Nearest favorites only (dist-unknown ones sort last and cap out
      // first) — see FAV_ROWS_MAX: an uncapped favorites block has filled
      // the whole payload budget and crashed the watch.
      if (favRows.length > FAV_ROWS_MAX) favRows.length = FAV_ROWS_MAX;
      emitted = {};
      favRows.forEach(function (row) { emitted[listStopKey(row.a, row.c)] = 1; });

      // Suppress from the nearby block exactly the favorites that made the
      // favorites block — `emitted`, keyed by the codes as they now stand
      // (the loop above may have migrated them). Rebuilding this set from
      // `favs` here would look up `status` under the NEW code and miss, since
      // getFavoriteStatus keyed it by the old one.
      //
      // A favorite past the hide line (far:1) is not in `emitted`, and that is
      // the point: dropping it from the favorites block AND filtering it out
      // here made it vanish from the list ENTIRELY, starred and unstarred
      // alike, so a station starred from a deep "load more" page could never
      // be reached again from the watch. Those fall through as ordinary rows.
      var rows = favRows.map(function (r) { delete r._d; r.b = 1; return r; });
      // A favorite that fell through to the nearby block — past the hide line,
      // or capped out of the favorites block by FAV_ROWS_MAX once the list
      // grows past 10 — is still a favorite and must still wear its ★, or it
      // is indistinguishable from the ordinary stops around it exactly when
      // there are too many favorites to hold in your head. Keyed by the codes
      // as they now stand, like `emitted` (the loop above may have migrated
      // them). Hidden favorites stay unstarred on purpose: hiding is a
      // deliberate "don't treat this as a favorite", and starring it there is
      // how you bring it back.
      var favKeys = {};
      favs.forEach(function (f) { favKeys[listStopKey(f.agency, f.code)] = 1; });
      stops.forEach(function (s) {
        var shared = s.displayAgency === "GCC";
        if (emitted[listStopKey(s.agency, s.code)]) return;
        // Same serviceless signal as favorites: agency map loaded but the
        // stop is absent = checked, nothing arriving (map missing entirely =
        // unchecked, leave undimmed).
        var info = infoFor(s.agency, s.code);
        var noArr = noLiveKnown(s.agency, s.code, info, infoByAgency[s.agency]);
        if (shared) {
          info = combineInfo(info, infoFor("FCC", s.code));
          noArr = noLiveKnown("HCC", s.code, infoFor("HCC", s.code), infoByAgency.HCC) &&
            noLiveKnown("FCC", s.code, infoFor("FCC", s.code), infoByAgency.FCC);
        }
        var displayAgency = s.displayAgency || s.agency;
        var row = {
          a: s.agency, c: s.code,
          n: stopLabel(s.name, info),
            s: noArr
              ? noArrivalSubtitle(displayAgency, s.dist, info)
              : displayAgency + (s.dist !== undefined ? " · " + formatDistM(s.dist) : "") +
                dirLinesSuffix(info)
        };
        if (s.displayAgency === "GCC") row.d = displayAgency;
        if (noArr) row.m = 1;
        if (favKeys[listStopKey(s.agency, s.code)]) {
          row.f = 1;
        }
        rows.push(row);
      });

      // Codes and names healed above; drop any records the code migration just
      // merged onto one stop, and persist. The rows cache is written from this
      // same build, so it and the favorites list stay in step.
      if (favsRepaired) saveFavs(dedupeFavs(allFavs));

      // The watch renders 14 rows at most — anything past that is bytes
      // the budget shed would spend compute on and the stale cache would
      // hold for nothing.
      if (rows.length > WATCH_LIST_CAP) rows.length = WATCH_LIST_CAP;

      // Response-order trace (★ = favorite) — reads as the on-watch order.
      console.log("rows order: " + rows.map(function (r) {
        return (r.f ? "*" : "") + ((r.s.split(" · ")[1]) || "?");
      }).join(", "));

      var body = { type: "rows", rows: rows };
      // Age of the fix these distances were measured from, in minutes, and
      // only when it is not the live one. The watch footers it rather than
      // passing off a remembered position as where you are standing.
      if (fixAgeMin) body.fix = fixAgeMin;
      // Budgeting to ROWS_BUDGET happens in respond(), on the final serialized
      // payload. Persist the list first for instant stale-while-revalidate
      // replies (the cache may hold a row or two more than fits one reply;
      // stale serves re-shed in respond). Only the normal page-0 list is
      // cached ("load more" pages go through buildMoreRows).
      saveRowsCache(rows, fixAgeMin);
      respond(req.id, body);
    };

    // Fetch the stop-info map for every agency that will appear in the rows
    // (cache-hit free within 10 min; getFavoriteStatus warmed the favorites'
    // agencies already).
    var withInfo = function (favStatus) {
      var agSet = {};
      stops.forEach(function (s) {
        agSet[s.agency] = 1;
        if (s.displayAgency === "GCC") agSet.FCC = 1;
      });
      (favStatus || []).forEach(function (f) {
        if (f.dist >= 0 && !f.far) {
          agSet[f.agency] = 1;
          if (listStopKey(f.agency, f.code) === "GCC:4208876") {
            if (settings.agencies.indexOf("HCC") >= 0) agSet.HCC = 1;
            if (settings.agencies.indexOf("FCC") >= 0) agSet.FCC = 1;
          }
        }
      });
      var infoByAgency = {};
      var list = Object.keys(agSet);
      var remaining = list.length;
      if (!remaining) return assemble(favStatus, infoByAgency);
      // Fire all agencies' stop-info calls concurrently. Sequential was the
      // main field latency — N agency-wide StopMonitoring round-trips back to
      // back before any rows could be sent. Each is cached 10 min
      // (transit511.js), so warm agencies return at once and the whole
      // fan-out costs about one round-trip instead of N.
      list.forEach(function (ag) {
        transit.getStopInfo(ag, settings.apiKey, function (e, map) {
          if (!e) infoByAgency[ag] = map;
          if (--remaining === 0) assemble(favStatus, infoByAgency);
        });
      });
    };

    if (!favs.length) return withInfo([]);
    transit.getFavoriteStatus(favs, lat, lon, settings, hideM, function (fErr, favStatus) {
      withInfo(fErr ? [] : favStatus);
    });
  });
}

// Return the next non-favorite nearby page beyond req.off.
function buildMoreRows(req, lat, lon, settings, fixAgeMin) {
  var seen = loadPageSeen();
  var favorites = loadFavs().filter(function (f) {
    return !f.hide && !seen[listStopKey(f.agency, f.code)];
  });
  var nearby = function (favStatus) {
    transit.findNearbyStops(lat, lon, settings, function (err, stops) {
      if (err) return respond(req.id, { type: "error", message: err.message });
      var favKeys = {};
      loadFavs().filter(function (f) { return !f.hide; })
        .forEach(function (f) { favKeys[listStopKey(f.agency, f.code)] = 1; });
      var present = {};
      stops.forEach(function (s) { present[listStopKey(s.agency, s.code)] = 1; });
      (favStatus || []).forEach(function (f) {
        if (f.dist < 0 || f.canonBase) return;
        var code = f.canonCode || f.code;
        var key = listStopKey(f.agency, code);
        if (present[key] || seen[key]) return;
        var stop = { agency: f.agency, code: code, name: f.name, dist: f.dist, eff: f.eff };
        if (key === "GCC:4208876") {
          var hcc = settings.agencies.indexOf("HCC") >= 0;
          var fcc = settings.agencies.indexOf("FCC") >= 0;
          if (hcc) stop.agency = "HCC";
          else if (fcc) stop.agency = "FCC";
          if (hcc && fcc) stop.displayAgency = "GCC";
        }
        present[key] = 1;
        stops.push(stop);
      });
      var hasFavorite = function (s) {
        return !!favKeys[listStopKey(s.agency, s.code)];
      };
      stops = stops.filter(function (s) {
        return !seen[listStopKey(s.agency, s.code)];
      });
      stops.sort(function (a, b) {
        return Number(hasFavorite(b)) - Number(hasFavorite(a)) || a.eff - b.eff;
      });
      stops = stops.slice(0, MORE_PAGE);

      var agSet = {};
      stops.forEach(function (s) {
        agSet[s.agency] = 1;
        if (s.displayAgency === "GCC") agSet.FCC = 1;
      });
      var infoByAgency = {};
      var list = Object.keys(agSet);
      var remaining = list.length;

      var finish = function () {
        var infoFor = function (a, c) {
          return infoByAgency[a] && infoByAgency[a][c];
        };
        var rows = [];
        stops.forEach(function (s) {
          // Same serviceless dimming as buildRows: in-map = something coming.
          var info = infoFor(s.agency, s.code);
          var noArr = noLiveKnown(s.agency, s.code, info, infoByAgency[s.agency]);
          if (s.displayAgency === "GCC") {
            info = combineInfo(info, infoFor("FCC", s.code));
            noArr = noLiveKnown("HCC", s.code, infoFor("HCC", s.code), infoByAgency.HCC) &&
              noLiveKnown("FCC", s.code, infoFor("FCC", s.code), infoByAgency.FCC);
          }
          var displayAgency = s.displayAgency || s.agency;
          var row = {
            a: s.agency, c: s.code,
            n: stopLabel(s.name, info),
            s: noArr
              ? noArrivalSubtitle(displayAgency, s.dist, info)
              : displayAgency + (s.dist !== undefined ? " · " + formatDistM(s.dist) : "") +
                dirLinesSuffix(info)
          };
          if (s.displayAgency === "GCC") row.d = displayAgency;
          if (noArr) row.m = 1;
          // A starred stop that reaches you on a load-more page — one past the
          // hide line, so it never made the favorites block — is still a
          // favorite, and must still wear its star. It stays part of THIS list
          // for pagination: `off` counts what the phone has handed over, and the
          // watch advances its cursor by the rows it receives, so a star here
          // costs the accounting nothing (main.js fetchMore).
          if (hasFavorite(s)) row.f = 1;
          rows.push(row);
        });
        var body = { type: "rows", rows: rows };
        if (req.moreNext) body.more = 1;
        if (fixAgeMin) body.fix = fixAgeMin;
        // Budgeted to MORE_BUDGET in respond() (sheds in place, so log after).
        respond(req.id, body, MORE_BUDGET);
        console.log("more rows: " + rows.length + " beyond off " + req.off);
      };

      if (!remaining) return finish();
      list.forEach(function (ag) {
        transit.getStopInfo(ag, settings.apiKey, function (e, map) {
          if (!e) infoByAgency[ag] = map;
          if (--remaining === 0) finish();
        });
      });
    });
  };
  if (!favorites.length) return nearby([]);
  transit.getFavoriteStatus(favorites, lat, lon, settings, 0, function (err, status) {
    nearby(err ? [] : status);
  });
}

var AGENCY_LABELS = {
  SF: "SF Muni", BA: "BART", CT: "Caltrain", HCC: "HCC shuttle",
  FCC: "FCC shuttle", AC: "AC Transit", GG: "Golden Gate Transit",
  SM: "SamTrans", SB: "SF Bay Ferry"
};

function agencyOptions(settings) {
  var codes = TOGGLED_AGENCIES.slice();
  (settings.knownExtraAgencies || []).concat(settings.agencies).forEach(function (code) {
    if (codes.indexOf(code) < 0) codes.push(code);
  });
  return codes.map(function (code) {
    return [code, AGENCY_LABELS[code] || code, settings.agencies.indexOf(code) >= 0 ? 1 : 0];
  });
}

function handleRequest(req) {
  var settings = loadSettings();
  if (!req.layer) holidays.refresh(Date.now(), clearRowsCache);
  if (req.cmd === "map") {
    if ((req.track || req.pick) && req.l === "251" && (req.a === "HCC" || req.a === "FCC" || req.a === "GCC")) {
      req.a = "SM";
      req.c = "341949";
    }
    if ((req.track || req.pick) && req.c && ((req.a === "CT" && req.t) || (req.a === "BA" && req.l) ||
        (req.pattern >= 0 && /^(SF|SM|AC|GG)$/.test(req.a)) ||
        ((req.a === "HCC" || req.a === "FCC") && req.l && req.l !== "251"))) {
      if (req.layer) return respondJourney(req, settings, journeyFix);
      if (req.pick && !req.track) return respondJourney(req, settings, null);
      return locateJourney(req, function (fix) { respondJourney(req, settings, fix); });
    }
    function mapReply() {
      var maps = require("./transitMap");
      maps.getMap(req, settings.apiKey, function (err, map) {
        if (!err && req.c && !map.tile && ((req.a === "CT" && req.t) || (req.a === "BA" && req.l) || map.pattern >= 0)) map.trackable = 1;
        respond(req.id, err ? { type: "error", message: err.message } : map);
        if (!err) maps.preload(req, map);
      });
    }
    if (!req.c && !req.m && (req.a === "BA" || req.a === "CT") &&
        !req.layer && (req.p === undefined || req.p === 0)) {
      var fix = loadFix();
      if (fix && Date.now() - fix.ts <= 120000) {
        req.lat = fix.lat;
        req.lon = fix.lon;
        return mapReply();
      }
      return locate(function (lat, lon, age) {
        if (lat !== null && age <= 15) {
          req.lat = lat;
          req.lon = lon;
        }
        mapReply();
      });
    }
    return mapReply();
  }
  if (req.cmd === "agencies") {
    if (req.a !== undefined) {
      var options = agencyOptions(settings);
      if (!options.some(function (option) { return option[0] === req.a; }) ||
          (req.w !== 0 && req.w !== 1)) {
        return respond(req.id, { type: "error", message: "Invalid agency" });
      }
      settings.knownExtraAgencies = options.map(function (option) { return option[0]; })
        .filter(function (code) { return TOGGLED_AGENCIES.indexOf(code) < 0; });
      settings.agencies = settings.agencies.filter(function (code) { return code !== req.a; });
      if (req.w) settings.agencies.push(req.a);
      saveSettings(settings);
      clearRowsCache();
    }
    return respond(req.id, { type: "agencies", agencies: agencyOptions(settings) });
  }
  var needs511 = settings.agencies.some(function (agency) {
    return agency !== "HCC" && agency !== "FCC";
  });
  if (needs511 && !settings.apiKey) {
    return respond(req.id, {
      type: "error",
      message: "Set API key in app settings"
    });
  }

  if (req.cmd === "nearby") {
    // "Load more stops" (req.off = how many non-favorite stops the watch
    // already shows): paginate farther stops from a wider search and let the
    // watch append them. Empty pages keep widening until the service-area
    // limit, so sparse regions do not falsely end pagination. Never touches
    // the stale cache.
    if (req.more || req.off) {
      var wide = {};
      for (var wk in settings) wide[wk] = settings[wk];
      var page = Math.max(0, Number(req.page) || 0);
      var baseRadius = Math.max(Number(settings.radiusM) || 0, MORE_RADIUS_M);
      wide.radiusM = Math.min(baseRadius * Math.pow(2, page), MORE_RADIUS_MAX_M);
      // Reach past the default candidate ceiling far enough for one more page.
      var off = Number(req.off) || 0;
      var seenCount = Object.keys(loadPageSeen()).length;
      wide.maxStops = seenCount + MORE_PAGE + 2;
      wide.hardCeiling = wide.maxStops;
      req.off = off;
      req.moreNext = wide.radiusM < MORE_RADIUS_MAX_M;
      locate(function (lat, lon, ageMin) {
        if (lat === null) {
          return respond(req.id, { type: "error", message: "No phone location" });
        }
        buildMoreRows(req, lat, lon, wide, ageMin);
      });
      return;
    }
    // Instant cached reply, served as FINAL — no stale:1, so the watch
    // never schedules the revalidation follow-up that crashed it (see the
    // rows cache comment above).
    if (!req.fresh) {
      var cached = loadRowsCache();
      if (cached) {
        console.log("req nearby: served cached (" + cached.rows.length + " rows)");
        var cachedBody = { type: "rows", rows: cached.rows };
        if (cached.fix) cachedBody.fix = cached.fix;
        return respond(req.id, cachedBody);
      }
    }
    if (req.mig) importLegacyFavs(req.mig);
    console.log("req nearby: locating...");
    locate(function (lat, lon, ageMin) {
      if (lat === null) {
        return respond(req.id, { type: "error", message: "No phone location" });
      }
      buildRows(req, lat, lon, settings, ageMin);
    });
  } else if (req.cmd === "arrivals") {
    transit.getArrivals(req.agency, req.stop, settings.apiKey, req.lim || 6, function (err, arrivals, asof) {
      if (err) return respond(req.id, { type: "error", message: err.message });
      respond(req.id, {
        type: "arrivals",
        stop: req.stop,
        // When these were fetched. The watch turns each `min` back into an
        // absolute time against this stamp, so a list served from cache or
        // from disk after a network failure still counts down truthfully
        // instead of restarting from the moment it happened to arrive.
        asof: asof || Date.now(),
        arrivals: arrivals
      });
    }, settings.agencies);
  } else if (req.cmd === "pin") {
    // The watch is leaving. Either it is pinning the stop on screen, or a
    // plain Back off the list said to stop showing anything at all.
    //
    // The watch waits for this reply before calling watch.exit(), because
    // exiting tears pkjs down and an unanswered reload never reaches the
    // firmware. Reply even on the clear path so it is never left hanging.
    if (req.clear) {
      savePin(null);
      return respond(req.id, { type: "pin", pinned: 0 });
    }
    var pin = {
      a: String(req.a), c: String(req.c), n: String(req.n || req.c),
      l: req.l ? String(req.l) : 0, ts: Date.now()
    };
    savePin(pin);
    respond(req.id, { type: "pin", pinned: 1 });
  } else if (req.cmd === "fav") {
    // The watch's Select sets VISIBILITY, never deletes: unfavoriting hides
    // the saved record (star it again — even via its unstarred nearby row —
    // and it comes back). Deletion is settings-page only (trash toggles +
    // confirmation).
    //
    // req.w is the state the watch is asking FOR (1 favorite, 0 unfavorite),
    // applied idempotently. It used to be a blind flip of whatever we had
    // stored, which meant a watch showing a stale `f` flag would unstar the
    // stop the user was trying to star. Older watch builds send no `w`; fall
    // back to the flip for them.
    var favs = loadFavs();
    var key = listStopKey(req.a, req.c);
    var fav = null;
    for (var i = 0; i < favs.length; i++) {
      if (listStopKey(favs[i].agency, favs[i].code) === key) { fav = favs[i]; break; }
    }
    var nowFav = req.w === undefined
      ? (fav && !fav.hide ? 0 : 1) // legacy watch: flip
      : (req.w ? 1 : 0);
    if (!fav) {
      // Unfavoriting something we've never stored is already true — don't
      // create a record just to mark it hidden.
      if (nowFav) {
        favs.unshift({
          agency: String(req.a), code: String(req.c), name: String(req.n || req.c)
        });
      }
    } else {
      favs.forEach(function (f) {
        if (listStopKey(f.agency, f.code) !== key) return;
        if (nowFav) delete f.hide;
        else f.hide = 1;
      });
    }
    if (!saveFavs(favs)) {
      return respond(req.id, {
        type: "error",
        message: "Favorites not saved; phone storage is full"
      });
    }
    clearRowsCache(); // the cached rows carry the old star flags
    respond(req.id, { type: "fav", fav: nowFav });
  } else {
    respond(req.id, { type: "error", message: "unknown cmd " + req.cmd });
  }
}

/* ---------------------------------------------------------------- wiring */

// The stop cache is versioned on the SHAPE of a stop code, and that shape has
// changed twice (transit511 STOP_CACHE_PREFIX) — stranding a v1 and a v2 list
// per agency. They are by far the biggest thing this app stores (Muni alone is
// 3,000-odd stops), and saveStopCache swallows a quota failure with nothing but
// a log line, so leaving dead generations behind risks silently losing the
// cache we actually use and re-downloading every stop list on every request.
// Cheap to sweep, once per launch.
var DEAD_STOP_CACHE_PREFIXES = ["stops511.v1.", "stops511.v2."];
function dropStaleStopCaches() {
  var agencies = loadSettings().agencies.concat(TOGGLED_AGENCIES);
  agencies.forEach(function (ag) {
    DEAD_STOP_CACHE_PREFIXES.forEach(function (prefix) {
      try {
        localStorage.removeItem(prefix + ag);
      } catch (e) { /* nothing to do */ }
    });
  });
}

Pebble.addEventListener("ready", function () {
  console.log("Transit Minute PKJS ready");
  dropStaleStopCaches();
  // The watch usually boots before this JS is listening, so its first
  // nearby request can vanish and time out. SettingsChanged doubles as a
  // "phone is ready" ping — the watch responds by re-running its nearby
  // search (protocol.onSettingsChanged).
  Pebble.sendAppMessage({ SettingsChanged: 1 });
});

Pebble.addEventListener("appmessage", function (e) {
  var raw = e.payload && e.payload.Request;
  if (raw === undefined) return;

  var req;
  try {
    req = JSON.parse(raw);
  } catch (err) {
    console.log("bad request JSON from watch");
    return;
  }
  handleRequest(req);
});
