var transit511 = require("./transit511");
var transitCommute = require("./transitCommute");
var schedules = require("./transitSchedule");

var COMMUTE_AGENCIES = { HCC: 1, FCC: 1 };
var PAGE_CEILING = 14;
var HILLSDALE_CODE = "4208876";

function combineHillsdale(stops, agencies) {
  if (agencies.indexOf("HCC") < 0 || agencies.indexOf("FCC") < 0) return stops;
  var hcc = null;
  var fcc = null;
  var out = [];
  stops.forEach(function (stop) {
    if (String(stop.code) !== HILLSDALE_CODE ||
        (stop.agency !== "HCC" && stop.agency !== "FCC")) {
      out.push(stop);
    } else if (stop.agency === "HCC") {
      hcc = stop;
    } else {
      fcc = stop;
    }
  });
  var shared = hcc || fcc;
  if (shared) {
    shared.agency = "HCC";
    shared.displayAgency = "GCC";
    if (hcc && fcc) {
      shared.dist = Math.min(hcc.dist, fcc.dist);
      shared.eff = Math.min(hcc.eff, fcc.eff);
    }
    out.push(shared);
  }
  return out;
}

function copySettings(settings, agencies, maxStops) {
  var copy = {};
  for (var key in settings) copy[key] = settings[key];
  copy.agencies = agencies;
  copy.maxStops = maxStops;
  return copy;
}

function selectStops(results, maxStops, ceiling) {
  ceiling = ceiling || PAGE_CEILING;
  var floor = Math.max(1, maxStops);
  if (results.length <= floor) return results.slice(0, ceiling);
  var count = floor;
  while (count < ceiling && count < results.length) {
    var current = results[count - 1].eff;
    var next = results[count].eff;
    if (next > current * 1.4 + 50) break;
    count++;
  }
  return results.slice(0, count);
}

function findNearbyStops(lat, lon, settings, cb) {
  var agencies511 = settings.agencies.filter(function (agency) {
    return !COMMUTE_AGENCIES[agency];
  });
  var agenciesCommute = settings.agencies.filter(function (agency) {
    return COMMUTE_AGENCIES[agency];
  });
  var ceiling = settings.hardCeiling || PAGE_CEILING;
  var sourceSettings511 = copySettings(settings, agencies511, ceiling);
  sourceSettings511.hardCeiling = ceiling;
  var sourceSettingsCommute = copySettings(settings, agenciesCommute, ceiling);
  var remaining = 2;
  var results = [];
  var errors = [];
  var done = function (err, stops) {
    if (err) errors.push(err.message);
    if (stops) results = results.concat(stops);
    if (--remaining) return;
    if (!results.length && errors.length) return cb(new Error(errors[0]));
    results = combineHillsdale(results, settings.agencies);
    results.sort(function (a, b) { return a.eff - b.eff; });
    cb(null, selectStops(results, settings.maxStops, ceiling));
  };
  transit511.findNearbyStops(lat, lon, sourceSettings511, done);
  transitCommute.findNearbyStops(lat, lon, sourceSettingsCommute, done);
}

function getArrivals(agency, stopCode, apiKey, limit, cb, agencies) {
  if (COMMUTE_AGENCIES[agency]) {
    if (String(stopCode) !== HILLSDALE_CODE) {
      return transitCommute.getArrivals(agency, stopCode, apiKey, limit, cb, agencies);
    }
    limit = Math.max(1, Math.min(10, limit || 6));
    var now = Date.now();
    var remaining = 2;
    var combined = [];
    var combinedSeen = {};
    var finish = function (list, asof) {
      (list || []).forEach(function (arrival) {
        var due = arrival.whenMs !== undefined
          ? arrival.whenMs : asof + arrival.min * 60000;
        var key = arrival.line + "|" + arrival.dest + "|" + due;
        if (combinedSeen[key]) return;
        combinedSeen[key] = 1;
        var row = {
          line: arrival.line,
          dest: arrival.dest,
          min: Math.max(0, Math.round((due - now) / 60000))
        };
        if (arrival.whenMs !== undefined) row.whenMs = due;
        if (arrival.s) row.s = 1;
        if (arrival.k) row.k = arrival.k;
        if (arrival.t) row.t = arrival.t;
        if (arrival.q !== undefined) row.q = arrival.q;
        combined.push(row);
      });
      if (--remaining) return;
      combined.sort(function (a, b) {
        if (a.min !== b.min) return a.min - b.min;
        return a.line < b.line ? -1 : (a.line > b.line ? 1 : 0);
      });
      var page = combined.slice(0, limit);
      var preferredBus = combined.find(function (arrival) {
        return arrival.line === "251" && !arrival.s;
      }) || combined.find(function (arrival) { return arrival.line === "251"; });
      if (preferredBus && page.indexOf(preferredBus) < 0) {
        var replace = page.findIndex(function (arrival) { return arrival.line === "251"; });
        page[replace >= 0 ? replace : page.length - 1] = preferredBus;
        page.sort(function (a, b) {
          if (a.min !== b.min) return a.min - b.min;
          return a.line < b.line ? -1 : (a.line > b.line ? 1 : 0);
        });
      }
      cb(null, page, now);
    };
    transitCommute.getArrivals(agency, stopCode, apiKey, limit,
      function (err, arrivals, asof) {
        if (err) console.log(agency + " arrivals: " + err.message);
        finish(arrivals, asof || now);
      }, agencies);
    transit511.getArrivals("SM", "341949", apiKey, limit,
      function (err, arrivals, asof) {
        if (err) console.log("Hillsdale 251 arrivals: " + err.message);
        finish((arrivals || []).filter(function (arrival) {
          return arrival.line === "251";
        }), asof || now);
      }, "251");
    return;
  }
  transit511.getArrivals(agency, stopCode, apiKey, limit, cb);
}

function getFavoriteStatus(favs, lat, lon, settings, maxCheckM, cb) {
  var favs511 = favs.filter(function (fav) { return !COMMUTE_AGENCIES[fav.agency]; });
  var favsCommute = favs.filter(function (fav) { return COMMUTE_AGENCIES[fav.agency]; });
  var byKey = {};
  var remaining = 2;
  var done = function (err, entries) {
    (entries || []).forEach(function (entry) {
      byKey[entry.agency + ":" + entry.code] = entry;
    });
    if (--remaining) return;
    cb(null, favs.map(function (fav) {
      return byKey[fav.agency + ":" + fav.code] || {
        agency: fav.agency,
        code: fav.code,
        dist: -1,
        eff: -1,
        name: fav.name
      };
    }));
  };
  transit511.getFavoriteStatus(favs511, lat, lon, settings, maxCheckM, done);
  transitCommute.getFavoriteStatus(favsCommute, lat, lon, settings, maxCheckM, done);
}

function stopInfoKnown(agency, code, map) {
  // A map produced only from schedules after a failed API request is useful
  // for the arrivals screen. Its scheduled entries establish a quiet stop;
  // absent entries remain unknown because the live lookup failed.
  if (!map) return false;
  return !map.scheduleOnly || (schedules.hasScheduleFallback(agency, code) &&
    schedules.hasScheduleCoverage(agency, Date.now(), code));
}

function nextCachedLive(agency, code, now, horizon) {
  return transit511.nextCachedLive(agency, code, now, horizon);
}

function cachedLiveSnapshot(agency, code, now, horizon, line) {
  return transit511.cachedLiveSnapshot(agency, code, now, horizon, line);
}

function stopInfoFor(agency, code, map, sourceAt) {
  var info = map && map[code];
  var known = schedules.hasBundledSchedule(agency)
    ? schedules.getKnownLines(agency, code) : [];
  if (!known.length) {
    if (!sourceAt) return info;
    if (!info) return { dirs: [], lines: [], liveTimes: [], sourceAt: sourceAt };
    var copy = {};
    for (var key in info) copy[key] = info[key];
    copy.sourceAt = sourceAt;
    return copy;
  }
  var lines = info ? info.lines.slice() : [];
  known.forEach(function (line) {
    line = transit511.lineToken(agency, line);
    if (line && lines.indexOf(line) < 0) lines.push(line);
  });
  return { dirs: info ? info.dirs : [], lines: lines, liveTimes: info ? info.liveTimes : [],
    sourceAt: sourceAt };
}

function getStopInfo(agency, apiKey, cb) {
  if (COMMUTE_AGENCIES[agency]) {
    return transitCommute.getStopInfo(agency, apiKey, function (err, map) {
      if (err) return cb(err);
      map[HILLSDALE_CODE] = map[HILLSDALE_CODE] || {
        dirs: [], lines: schedules.getKnownLines(agency, HILLSDALE_CODE),
        liveTimes: [], liveKnown: false
      };
      if (map[HILLSDALE_CODE].lines.indexOf("251") < 0) {
        map[HILLSDALE_CODE].lines.push("251");
      }
      if (!apiKey) return cb(null, map);
      transit511.getStopInfo("SM", apiKey, function (busErr, busMap, sourceAt) {
        var bus = !busErr && busMap && busMap["341949"];
        var entry = map[HILLSDALE_CODE];
        // Hillsdale's shared row combines shuttle predictions with SamTrans
        // 251. Resolve that route against its own snapshot first, even if the
        // agency map currently has no 251 entry.
        var busTimes = bus && bus.live251 ? bus.live251 : [];
        var snapshot = transit511.cachedLiveSnapshot("SM", "341949", Date.now(), 70 * 60000, "251");
        if (snapshot && (!sourceAt || snapshot.ts > sourceAt)) {
          if (snapshot.next) busTimes = [snapshot.next];
          else if (snapshot.fresh && snapshot.complete) busTimes = [];
        }
        entry.liveTimes = (entry.liveTimes || []).concat(busTimes);
        cb(null, map, sourceAt);
      });
    });
  }
  transit511.getStopInfo(agency, apiKey, cb);
}

module.exports = {
  findNearbyStops: findNearbyStops,
  getArrivals: getArrivals,
  getFavoriteStatus: getFavoriteStatus,
  getStopInfo: getStopInfo,
  stopInfoFor: stopInfoFor,
  stopInfoKnown: stopInfoKnown,
  nextCachedLive: nextCachedLive,
  cachedLiveSnapshot: cachedLiveSnapshot
};
