var schedules = require("./transitSchedule");
var liveSeen = {};
var stopScale = require("./transit511").stopScale;

var RTPI_ORIGIN = "https://peninsulashuttles.com";
var RTPI_BASE = RTPI_ORIGIN + "/api/rtpi?path=";
var RTPI_CACHE_PREFIX = "rtpi.stops.v1.";
var RTPI_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
var RTPI_TIMEOUT_MS = 4000;
var COMMUTE_SEARCH_RADIUS_M = 50000;
var rtpiMaps = {};
var rtpiPending = {};

function getJSON(url, cb) {
  var xhr = new XMLHttpRequest();
  xhr.open("GET", url, true);
  try {
    xhr.setRequestHeader("Origin", RTPI_ORIGIN);
  } catch (e) {
    return cb(new Error("RTPI origin header unavailable"));
  }
  xhr.timeout = RTPI_TIMEOUT_MS;
  xhr.onload = function () {
    if (xhr.status < 200 || xhr.status >= 300) {
      return cb(new Error("RTPI HTTP " + xhr.status));
    }
    var body;
    try {
      body = JSON.parse(xhr.responseText.replace(/^\uFEFF/, ""));
    } catch (e) {
      return cb(new Error("Bad JSON from RTPI"));
    }
    cb(null, body);
  };
  xhr.onerror = function () { cb(new Error("RTPI network error")); };
  xhr.ontimeout = function () { cb(new Error("RTPI timeout")); };
  xhr.send();
}

function pathURL(path) {
  return RTPI_BASE + encodeURIComponent(path);
}

function rowsFrom(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.data)) return data.data;
  if (data && Array.isArray(data.stops)) return data.stops;
  if (data && Array.isArray(data.results)) return data.results;
  return [];
}

function value(a, b, c) {
  return a !== undefined ? a : (b !== undefined ? b : c);
}

function normalizeName(name) {
  return String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function distanceM(aLat, aLon, bLat, bLon) {
  var lat = (bLat - aLat) * Math.PI / 180;
  var lon = (bLon - aLon) * Math.PI / 180;
  var x = lon * Math.cos((aLat + bLat) * Math.PI / 360);
  return 6371000 * Math.sqrt(lat * lat + x * x);
}

function parseRTPIStops(agency, body) {
  var staticStops = schedules.commuteStops(agency);
  var mapped = {};
  var rows = rowsFrom(body);
  for (var i = 0; i < rows.length; i++) {
    var raw = rows[i];
    var stop = raw && raw.stop ? raw.stop : raw;
    if (!stop) continue;
    var id = value(stop.id, stop.stopId, raw.stopId);
    if (id === undefined || id === null) continue;
    var name = value(stop.name, stop.stopName, raw.stopName);
    var lat = parseFloat(value(stop.lat, stop.latitude, raw.lat));
    var lon = parseFloat(value(stop.lon, value(stop.lng, stop.longitude), raw.lon));
    var match = null;
    var normalized = normalizeName(name);
    if (normalized) {
      for (var j = 0; j < staticStops.length; j++) {
        if (normalizeName(staticStops[j][1]) === normalized) {
          match = staticStops[j];
          break;
        }
      }
    }
    if (!match && isFinite(lat) && isFinite(lon)) {
      var best = 301;
      for (var k = 0; k < staticStops.length; k++) {
        var candidate = staticStops[k];
        var d = distanceM(lat, lon, candidate[2], candidate[3]);
        if (d < best) {
          best = d;
          match = candidate;
        }
      }
      if (best > 300) match = null;
    }
    if (match) mapped[match[0]] = String(id);
  }
  var known = schedules.data.commute[agency].knownRtpiStopIds || {};
  for (var code in known) {
    if (!mapped[code]) mapped[code] = String(known[code]);
  }
  return mapped;
}

function saveRtpiMap(agency, map) {
  try {
    localStorage.setItem(RTPI_CACHE_PREFIX + agency,
      JSON.stringify({ ts: Date.now(), map: map }));
  } catch (e) {
    console.log("RTPI: stop map save failed for " + agency + ": " + e.message);
  }
}

function loadRtpiMap(agency) {
  try {
    var raw = localStorage.getItem(RTPI_CACHE_PREFIX + agency);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function downloadRtpiMap(agency, cb) {
  if (rtpiPending[agency]) {
    (rtpiPending[agency].waiters || (rtpiPending[agency].waiters = [])).push(cb);
    return;
  }
  rtpiPending[agency] = { waiters: [] };
  var routeId = schedules.data.commute[agency].routeId;
  getJSON(pathURL("routes/" + routeId + "/stops"), function (err, body) {
    var map = parseRTPIStops(agency, body || []);
    if (!err && !Object.keys(map).length) err = new Error("No RTPI stops returned");
    if (!err) {
      rtpiMaps[agency] = map;
      saveRtpiMap(agency, map);
    }
    var pending = rtpiPending[agency];
    delete rtpiPending[agency];
    cb(err, map);
    (pending.waiters || []).forEach(function (waiter) { waiter(err, map); });
  });
}

function getRtpiMap(agency, cb) {
  if (rtpiMaps[agency]) return cb(null, rtpiMaps[agency]);
  var cached = loadRtpiMap(agency);
  if (cached && cached.map) {
    rtpiMaps[agency] = cached.map;
    if (Date.now() - cached.ts > RTPI_CACHE_TTL_MS) {
      downloadRtpiMap(agency, function () {});
    }
    return cb(null, cached.map);
  }
  downloadRtpiMap(agency, cb);
}

function findNearbyStops(lat, lon, settings, cb) {
  var agencies = settings.agencies.filter(function (agency) {
    return agency === "HCC" || agency === "FCC";
  });
  var radiusM = Math.max(Number(settings.radiusM) || 0,
    COMMUTE_SEARCH_RADIUS_M);
  var results = [];
  agencies.forEach(function (agency) {
    schedules.commuteDisplayStops(agency).forEach(function (stop) {
      var d = Infinity;
      var eff = Infinity;
      stop.places.forEach(function (place) {
        var distance = distanceM(lat, lon, place.lat, place.lon);
        d = Math.min(d, distance);
        eff = Math.min(eff, distance / stopScale(agency, place.lat, place.lon, settings, stop.name));
      });
      if (eff <= radiusM) {
        results.push({
          agency: agency,
          code: stop.code,
          name: stop.name,
          dist: Math.round(d),
          eff: Math.round(eff)
        });
      }
    });
  });
  results.sort(function (a, b) { return a.eff - b.eff; });
  cb(null, results);
}

function scheduledCall(agency, stopCode, when) {
  var times = schedules.getServiceTimes(agency, stopCode, when);
  var best = null;
  var bestDiff = 20 * 60000;
  for (var i = 0; i < times.length; i++) {
    var diff = Math.abs(times[i].when - when);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = times[i];
    }
  }
  return best;
}

function parseRTPIArrivals(agency, stopCode, now, body) {
  var rows = rowsFrom(body);
  var arrivals = [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i] || {};
    if (row.secondsToArrival === undefined || row.secondsToArrival === null ||
        row.secondsToArrival === "") continue;
    var seconds = Number(row.secondsToArrival);
    if (!isFinite(seconds)) continue;
    var when = now + seconds * 1000;
    if (when < now - 60000) continue;
    var prediction = row.schedulePrediction;
    var scheduled = prediction === true || prediction === 1 ||
      prediction === "1" || String(prediction).toLowerCase() === "true";
    if (scheduled && schedules.serviceType(agency, new Date(when)) === "closed") continue;
    var route = row.route || {};
    if (route.id != null && String(route.id) !== String(schedules.data.commute[agency].routeId)) continue;
    var call = scheduledCall(agency, stopCode, when);
    var destination = row.destinationName || row.destination || row.headsign ||
      row.destinationStopName || (call && call.dest) || agency;
    if (Array.isArray(destination)) destination = destination[0];
    if (destination && typeof destination === "object") {
      destination = destination.name || destination.label ||
        destination.stopName || agency;
    }
    if (!destination) destination = agency;
    var line = row.runLabel || row.runName || row.tripShortName ||
      row.routeShortName || route.shortName || row.shortName || row.line ||
      row.routeName || agency;
    if (agency === "FCC" &&
        /^(fcc|fcc shuttle|6125)$/i.test(String(line).trim())) {
      line = (call && call.line) || "FCC";
    }
    arrivals.push({
      line: String(line).slice(0, 10),
      dest: String(destination).slice(0, 24),
      when: when,
      s: scheduled ? 1 : 0
    });
  }
  return arrivals;
}

function addScheduleComparisons(agency, stopCode, arrivals, now) {
  var scheduled = schedules.getServiceTimes(agency, stopCode, now);
  for (var i = 0; i < arrivals.length; i++) {
    var live = arrivals[i];
    if (live.s) continue;
    var best = null;
    var bestDiff = Infinity;
    for (var j = 0; j < scheduled.length; j++) {
      if (String(scheduled[j].line) !== String(live.line)) continue;
      var diff = Math.abs(scheduled[j].when - live.when);
      if (diff < bestDiff) {
        best = scheduled[j];
        bestDiff = diff;
      }
    }
    if (best && bestDiff > 120000) live.q = best.when;
  }
}

function getAgencyArrivals(agency, stopCode, limit, now, cb, predictionsOnly) {
  var route = schedules.data.commute[agency];
  var codes = predictionsOnly ? [stopCode] : schedules.commuteStopGroup(agency, stopCode);
  var queryOne = function (code, rtpiStop, done) {
    if (!rtpiStop) return done(null, []);
    var path = "stops/" + rtpiStop + "/arrivals?routeId=" + route.routeId;
    getJSON(pathURL(path), function (err, body) {
      if (err) return done(err, []);
      var rows = parseRTPIArrivals(agency, code, Date.now(), body);
      var liveTimes = rows.filter(function (row) { return !row.s; })
        .map(function (row) { return row.when; });
      var live = liveTimes.length;
      liveSeen[agency + ":" + code] = { ts: Date.now(), times: liveTimes };
      console.log(agency + " RTPI: " + live + " live, " + (rows.length - live) + " scheduled");
      done(null, rows);
    });
  };
  var known = route.knownRtpiStopIds || {};
  var mapNeeded = codes.some(function (code) { return !known[code]; });
  var run = function (map) {
    var remaining = codes.length;
    var arrivals = [];
    codes.forEach(function (code) {
      var rtpiStop = known[code] || (map && map[code]);
      queryOne(code, rtpiStop, function (err, list) {
        if (err) console.log(agency + " RTPI arrivals " + code + ": " + err.message);
        if (predictionsOnly) return cb(err, list || []);
        arrivals = arrivals.concat(schedules.supplementArrivals(list || [],
          schedules.getNextScheduledArrivals(agency, code, now, 10, true), limit));
        if (--remaining) return;
        addScheduleComparisons(agency, stopCode, arrivals, now);
        cb(null, arrivals, now);
      });
    });
  };
  if (mapNeeded) {
    getRtpiMap(agency, function (mapErr, map) {
      if (mapErr) console.log(agency + " RTPI stops: " + mapErr.message);
      run(map || {});
    });
  } else {
    run({});
  }
}

function serveArrivals(arrivals, now, limit) {
  arrivals.sort(function (a, b) {
    if (a.when !== b.when) return a.when - b.when;
    return a.line < b.line ? -1 : (a.line > b.line ? 1 : 0);
  });
  var out = [];
  var seen = {};
  for (var i = 0; i < arrivals.length && out.length < limit; i++) {
    var item = arrivals[i];
    var key = item.line + "|" + item.dest + "|" + item.when;
    if (seen[key]) continue;
    seen[key] = 1;
    var arrival = {
      line: item.line,
      dest: item.dest,
      min: Math.max(0, Math.round((item.when - now) / 60000))
    };
    if (arrival.min >= 130) arrival.whenMs = item.when;
    if (item.s) arrival.s = 1;
    if (item.q) arrival.q = item.q;
    out.push(arrival);
  }
  return out;
}

function getArrivals(agency, stopCode, apiKey, limit, cb, enabledAgencies) {
  limit = Math.max(1, Math.min(10, limit || 6));
  var agencies = [agency];
  if (String(stopCode) === "4208876" &&
      (agency === "HCC" || agency === "FCC") &&
      enabledAgencies && enabledAgencies.indexOf("HCC") >= 0 &&
      enabledAgencies.indexOf("FCC") >= 0) {
    agencies = ["HCC", "FCC"];
  }
  var now = Date.now();
  var remaining = agencies.length;
  var arrivals = [];
  agencies.forEach(function (routeAgency) {
    getAgencyArrivals(routeAgency, stopCode, limit, now, function (err, list) {
      if (list) arrivals = arrivals.concat(list);
      if (err) console.log(routeAgency + " arrivals: " + err.message);
      if (--remaining === 0) cb(null, serveArrivals(arrivals, now, limit), now);
    });
  });
}

function getFavoriteStatus(favs, lat, lon, settings, maxCheckM, cb) {
  var stopsByAgency = {};
  var now = Date.now();
  ["HCC", "FCC"].forEach(function (agency) {
    stopsByAgency[agency] = schedules.commuteDisplayStops(agency);
  });
  var entries = favs.map(function (fav) {
    var stops = stopsByAgency[fav.agency] || [];
    var entry = {
      agency: fav.agency,
      code: String(fav.code),
      dist: -1,
      eff: -1,
      name: fav.name
    };
    for (var i = 0; i < stops.length; i++) {
      var stop = stops[i];
      if (stop.codes.indexOf(String(fav.code)) >= 0) {
        var rawDistance = Infinity;
        var effective = Infinity;
        stop.places.forEach(function (place) {
          var distance = distanceM(lat, lon, place.lat, place.lon);
          rawDistance = Math.min(rawDistance, distance);
          effective = Math.min(effective, distance /
            stopScale(fav.agency, place.lat, place.lon, settings, stop.name));
        });
        var d = Math.round(rawDistance);
        entry.dist = d;
        entry.eff = Math.round(effective);
        entry.name = stop.name;
        entry.canonCode = stop.code;
        if (effective > maxCheckM) entry.far = 1;
        entry.hasArr = schedules.hasArrivalsWithin(fav.agency, fav.code, now);
        break;
      }
    }
    return entry;
  });
  cb(null, entries);
}

function getStopInfo(agency, apiKey, cb) {
  schedules.commuteStopInfo(agency, cb, function (code) {
    var observed = liveSeen[agency + ":" + code];
    return observed && Date.now() - observed.ts < 2 * 60000
      ? { known: true, times: observed.times.slice() }
      : { known: false, times: [] };
  });
}

module.exports = {
  journeyPredictions: function (agency, code, cb) {
    getAgencyArrivals(agency, code, 0, Date.now(), cb, true);
  },
  findNearbyStops: findNearbyStops,
  getArrivals: getArrivals,
  getFavoriteStatus: getFavoriteStatus,
  getStopInfo: getStopInfo
};
