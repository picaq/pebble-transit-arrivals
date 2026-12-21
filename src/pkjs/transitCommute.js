var schedules = require("./transitSchedule");

var RTPI_BASE = "https://peninsulashuttles.com/api/rtpi?path=";
var RTPI_CACHE_PREFIX = "rtpi.stops.v1.";
var RTPI_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
var RTPI_TIMEOUT_MS = 4000;
var rtpiMaps = {};
var rtpiPending = {};

function getJSON(url, cb) {
  var xhr = new XMLHttpRequest();
  xhr.open("GET", url, true);
  xhr.timeout = RTPI_TIMEOUT_MS;
  xhr.onload = function () {
    if (xhr.status < 200 || xhr.status >= 300) {
      return cb(new Error("RTPI HTTP " + xhr.status));
    }
    try {
      cb(null, JSON.parse(xhr.responseText.replace(/^\uFEFF/, "")));
    } catch (e) {
      cb(new Error("Bad JSON from RTPI"));
    }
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
  var results = [];
  agencies.forEach(function (agency) {
    schedules.commuteStops(agency).forEach(function (stop) {
      var d = distanceM(lat, lon, stop[2], stop[3]);
      if (d <= settings.radiusM) {
        results.push({
          agency: agency,
          code: stop[0],
          name: stop[1],
          dist: Math.round(d),
          eff: Math.round(d)
        });
      }
    });
  });
  results.sort(function (a, b) { return a.eff - b.eff; });
  cb(null, results);
}

function getArrivals(agency, stopCode, apiKey, limit, cb) {
  limit = Math.max(1, Math.min(10, limit || 6));
  var now = Date.now();
  var route = schedules.data.commute[agency];
  var fallback = function () {
    cb(null, schedules.getArrivals(agency, stopCode, now, limit), now);
  };
  var query = function (rtpiStop) {
    if (!rtpiStop) return fallback();
    var path = "stops/" + rtpiStop + "/arrivals?routeId=" + route.routeId;
    getJSON(pathURL(path), function (err, body) {
      if (err) return fallback();
      var rows = rowsFrom(body);
      var arrivals = [];
      for (var i = 0; i < rows.length && arrivals.length < limit; i++) {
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
        var route = row.route || {};
        var destination = row.destinationName || row.destination || row.headsign ||
          row.destinationStopName || agency;
        if (Array.isArray(destination)) destination = destination[0];
        if (destination && typeof destination === "object") {
          destination = destination.name || destination.label ||
            destination.stopName || agency;
        }
        if (!destination) destination = agency;
        arrivals.push({
          line: String(row.routeShortName || route.shortName || row.shortName ||
            row.line || row.routeName || agency).slice(0, 10),
          dest: String(destination).slice(0, 24),
          when: when,
          s: scheduled ? 1 : 0
        });
      }
      if (!arrivals.length) return fallback();
      arrivals.sort(function (a, b) { return a.when - b.when; });
      cb(null, arrivals, now);
    });
  };
  var known = route.knownRtpiStopIds || {};
  if (known[String(stopCode)]) return query(known[String(stopCode)]);
  getRtpiMap(agency, function (mapErr, map) {
    query(map && map[String(stopCode)]);
  });
}

function getFavoriteStatus(favs, lat, lon, settings, maxCheckM, cb) {
  var stopsByAgency = {};
  var now = Date.now();
  ["HCC", "FCC"].forEach(function (agency) {
    stopsByAgency[agency] = schedules.commuteStops(agency);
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
      if (stop[0] === String(fav.code)) {
        var d = Math.round(distanceM(lat, lon, stop[2], stop[3]));
        entry.dist = d;
        entry.eff = d;
        entry.name = stop[1];
        if (d > maxCheckM) entry.far = 1;
        entry.hasArr = schedules.getArrivals(fav.agency, fav.code, now, 1).length > 0;
        break;
      }
    }
    return entry;
  });
  cb(null, entries);
}

function getStopInfo(agency, apiKey, cb) {
  schedules.commuteStopInfo(agency, cb);
}

module.exports = {
  findNearbyStops: findNearbyStops,
  getArrivals: getArrivals,
  getFavoriteStatus: getFavoriteStatus,
  getStopInfo: getStopInfo
};
