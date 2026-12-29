var mapTile = require("./mapTile");
var maps = require("./transitMapData");
var schedule = require("./transitSchedule");
var transit511 = require("./transit511");
var PAGE_SIZE = 10;
var GRID_SIZE = 64;

function shortName(name) {
  return String(name || "Stop")
    .replace(/ Caltrain (?:Station )?(?:Northbound|Southbound)$/i, "")
    .replace(/\bStreet\b/gi, "St").replace(/\bAvenue\b/gi, "Ave")
    .replace(/\bBoulevard\b/gi, "Blvd").replace(/\bStation\b/gi, "Sta")
    .replace(/\s*\((?:AM|PM) Only\)$/i, "").slice(0, 25);
}

function shuttleRuns(agency) {
  var stops = schedule.data.commute[agency].stops;
  var runs = [];
  var origin = stops[0];
  if (agency === "HCC") {
    for (var i = 0; i + 1 < origin[4].length; i += 2) {
      var start = origin[4][i], end = origin[4][i + 1];
      var calls = [{ stop: origin, minute: start }, { stop: origin, minute: end }];
      stops.slice(1).forEach(function (stop) {
        stop[4].forEach(function (minute) {
          if (minute > start && minute < end) calls.push({ stop: stop, minute: minute });
        });
      });
      runs.push({ line: "HCC", period: start < 720 ? "AM" : "PM", calls: calls });
    }
  } else {
    var groups = {};
    stops.forEach(function (stop) {
      stop[4].forEach(function (minute, index) {
        var line = stop[6] && stop[6][index] || agency;
        var period = minute < 720 ? "AM" : "PM";
        var key = line + ":" + period;
        var run = groups[key] || (groups[key] = { line: line, period: period, calls: [] });
        run.calls.push({ stop: stop, minute: minute });
      });
    });
    Object.keys(groups).forEach(function (key) { runs.push(groups[key]); });
  }
  runs.forEach(function (run) {
    run.calls.sort(function (a, b) { return a.minute - b.minute; });
  });
  return runs;
}

function routePage(title, agency, names, index, offset, footer) {
  var start = offset === undefined ? Math.max(0, index - 1) : Math.max(0, Number(offset) || 0);
  start = Math.min(start, Math.max(0, names.length - 1));
  return {
    type: "map", a: agency, title: title.slice(0, 25),
    start: start, total: names.length, selected: index,
    rows: names.slice(start, start + PAGE_SIZE).map(shortName),
    footer: String(footer || "Route pattern").slice(0, 27)
  };
}

function normalize(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function directionKey(value) {
  var key = normalize(value);
  return { n: "north", nb: "north", northbound: "north", s: "south", sb: "south",
    southbound: "south", e: "east", eb: "east", eastbound: "east", w: "west",
    wb: "west", westbound: "west", ib: "inbound", ob: "outbound" }[key] || key;
}

function matchingArrival(agency, req, code) {
  var cache = transit511.cachedArrivals(agency, code);
  var best = null;
  var diff = Infinity;
  (cache ? cache.list : []).forEach(function (arrival) {
    if (arrival.line !== req.l || (req.dest && arrival.dest !== req.dest)) return;
    var distance = Math.abs(arrival.when - Number(req.at || 0));
    if (distance < diff) { diff = distance; best = arrival; }
  });
  return best && diff < 120000 ? best : null;
}

function matchingDirection(agency, req, code) {
  if (agency === "BA") {
    var suffix = /-([NS])$/.exec(req.c);
    if (suffix) return directionKey(suffix[1]);
  }
  var arrival = matchingArrival(agency, req, code);
  return arrival ? directionKey(arrival.dir) : "";
}

function routeKey(agency, line) {
  var key = normalize(line);
  if (agency === "BA" && (key === "beige" || key === "gray")) return "grey";
  if (agency === "CT" && key === "limited") return "ltd";
  return key;
}

function staticRoute(agency, code, req) {
  var data = maps[agency];
  if (!data) return null;
  if (agency === "BA") code = code.replace(/-[NS]$/, "");
  var direction = matchingDirection(agency, req, agency === "BA" ? req.c : code);
  var dest = normalize(req.dest);
  var exact = agency === "CT" && req.t ? data.trains[String(req.t)] : undefined;
  var best = null;
  var bestScore = -Infinity;
  var possibleDirections = {};
  data.patterns.forEach(function (pattern, i) {
    if (routeKey(agency, pattern[0]) !== routeKey(agency, req.l) && i !== exact) return;
    var codes = pattern[4].split(",");
    var index = codes.indexOf(code);
    if (index < 0) return;
    var patternDir = directionKey(pattern[1]);
    if (direction && patternDir && direction !== patternDir && i !== exact) return;
    possibleDirections[patternDir] = 1;
    var head = normalize(pattern[2]);
    var match = dest && (head === dest || (dest.length >= 4 && head.indexOf(dest) === 0) || (head.length >= 4 && dest.indexOf(head) === 0));
    var score = (i === exact ? 1000000 : 0) + (match ? 10000 : 0) + Math.log(1 + pattern[3]);
    if (score > bestScore) { bestScore = score; best = { pattern: pattern, codes: codes, index: index, exact: i === exact }; }
  });
  if (!best || (!direction && !best.exact && bestScore < 10000 &&
      Object.keys(possibleDirections).length > 1)) return null;
  var names = best.codes.map(function (id) { return data.names[id] || id; });
  var title = req.l + (best.pattern[1] ? " · " + best.pattern[1] : "");
  if (best.exact) title = req.t + " · " + best.pattern[0];
  var page = routePage(title, agency, names, best.index, req.o, best.pattern[2]);
  if (best.pattern[5]) page.pattern = data.patterns.indexOf(best.pattern);
  return page;
}

function shuttleRoute(agency, req) {
  var codes = schedule.commuteStopGroup(agency, req.c);
  var when = new Date(Number(req.scheduledAt || req.at) || Date.now());
  var minute = when.getHours() * 60 + when.getMinutes();
  var best = null, bestIndex = 0, bestDiff = Infinity;
  shuttleRuns(agency).forEach(function (run) {
    if (agency === "FCC" && /^[AB][0-9]+$/.test(req.l) && run.line !== req.l) return;
    run.calls.forEach(function (call, index) {
      if (codes.indexOf(String(call.stop[0])) < 0) return;
      var diff = Math.abs(minute - call.minute);
      if (diff < bestDiff || (diff === bestDiff && index === 0)) {
        best = run; bestIndex = index; bestDiff = diff;
      }
    });
  });
  if (!best) return null;
  return routePage(agency + (best.line === agency ? "" : " " + best.line) + " " + best.period,
    agency, best.calls.map(function (call) { return call.stop[1]; }), bestIndex, req.o, "Scheduled run");
}

function rasterPaths(paths) {
  var points = [];
  paths.forEach(function (path) { points = points.concat(path); });
  if (!points.length) return "";
  var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  var aspect = Math.cos(points[0][0] * Math.PI / 180);
  points.forEach(function (p) {
    minX = Math.min(minX, p[1] * aspect); maxX = Math.max(maxX, p[1] * aspect);
    minY = Math.min(minY, p[0]); maxY = Math.max(maxY, p[0]);
  });
  var scale = (GRID_SIZE - 5) / Math.max(maxX - minX, maxY - minY, 0.00001);
  var xpad = (GRID_SIZE - (maxX - minX) * scale) / 2;
  var ypad = (GRID_SIZE - (maxY - minY) * scale) / 2;
  var pixels = new Uint8Array(GRID_SIZE * GRID_SIZE);
  function mark(x, y) {
    if (x >= 0 && x < GRID_SIZE && y >= 0 && y < GRID_SIZE) pixels[y * GRID_SIZE + x] = 1;
  }
  paths.forEach(function (path) {
    var previous = null;
    path.forEach(function (p) {
      var x = Math.round((p[1] * aspect - minX) * scale + xpad);
      var y = Math.round((maxY - p[0]) * scale + ypad);
      mark(x, y);
      if (previous) {
        var dx = x - previous[0], dy = y - previous[1];
        var steps = Math.max(Math.abs(dx), Math.abs(dy), 1);
        for (var i = 0; i < steps; i++) mark(Math.round(previous[0] + dx * i / steps), Math.round(previous[1] + dy * i / steps));
      }
      previous = [x, y];
    });
  });
  var result = "";
  for (var i = 0; i < pixels.length; i += 4) {
    result += ((pixels[i] << 3) | (pixels[i+1] << 2) | (pixels[i+2] << 1) | pixels[i+3]).toString(16);
  }
  return result;
}

function railMap(req) {
  var bart = req.a === "BA";
  var hour = new Date().getHours();
  var evening = hour >= 21 || hour < 4;
  var pages = bart ? require("./bartMapData")[evening ? 1 : 0] : require("./caltrainMapData");
  var station = String(req.m || "").replace(/-[NS]$/, "");
  var focus = station || require("./railMapLocation").findNearestStation(req.a, req.lat, req.lon);
  var zoom = bart ? pages.findIndex(function (tile) { return tile[0] === "San Francisco"; }) : 1;
  var bestDistance = Infinity;
  for (var i = 1; i < pages.length; i++) {
    var marker = pages[i][2][focus];
    if (!marker) continue;
    if (station) { zoom = i; break; }
    var dx = marker[0] - 96, dy = marker[1] - 80;
    var distance = dx * dx + dy * dy;
    if (distance < bestDistance) { zoom = i; bestDistance = distance; }
  }
  var page = req.p === undefined ? zoom : Math.max(0, Math.min(pages.length - 1, Math.floor(Number(req.p) || 0)));
  var tile = pages[page];
  var planes = tile[1];
  var color = Math.max(1, Math.min(planes.length, Number(req.layer) || 1));
  while (color < planes.length && !planes[color - 1]) color++;
  var next = color + 1;
  while (next <= planes.length && !planes[next - 1]) next++;
  return {
    type: "map", a: req.a, title: page || !bart ? tile[0] : "BART · " + (evening ? "Evening" : "Daytime"),
    tile: 1, plane: planes[color - 1], color: color, next: next <= planes.length ? next : 0,
    page: page, pages: pages.length, zoom: zoom,
    marker: tile[2][station] || null,
    footer: page ? "Up/Down · Back out" : "Sel: zoom"
  };
}

function getMap(req, apiKey, cb) {
  var agency = String(req.a || "");
  if (!req.c) {
    if (agency === "BA" || agency === "CT") return cb(null, railMap(req));
    if (req.m && (agency === "SF" || agency === "SM" || agency === "AC")) {
      var data = maps[agency];
      var pattern = data.patterns[req.pattern];
      if (!pattern || !pattern[5]) return cb(new Error("Line map unavailable"));
      return cb(null, mapTile.line(req, pattern, data.names, req.selected));
    }
    if (maps[agency]) return cb(null, mapTile.network(req, agency + " network", maps[agency].raster));
    if (schedule.data.commute[agency]) {
      var paths = shuttleRuns(agency).map(function (run) {
        return run.calls.map(function (call) { return [call.stop[2], call.stop[3]]; });
      });
      return cb(null, mapTile.network(req, agency + " network", rasterPaths(paths)));
    }
    return transit511.fetchMapStops(agency, apiKey, function (err, stops) {
      if (err) return cb(err);
      var grid = rasterPaths(stops.map(function (s) { return [[s[2], s[3]]]; }));
      cb(null, mapTile.network(req, agency + " stop locations", grid));
    });
  }
  if ((agency === "HCC" || agency === "FCC") && req.l === "251") {
    agency = "SM";
    req.c = "341949";
  } else if (agency === "HCC" || agency === "FCC") {
    if (/^[AB][0-9]+$|^FCC$/i.test(req.l)) agency = "FCC";
    else if (/^HCC$/i.test(req.l)) agency = "HCC";
    var shuttle = shuttleRoute(agency, req);
    return shuttle ? cb(null, shuttle) : cb(new Error("No scheduled route pattern"));
  }
  var local = staticRoute(agency, String(req.c), req);
  if (local) return cb(null, local);
  var arrival = matchingArrival(agency, req, req.c);
  var apiLine = arrival && arrival.rawLine || req.l;
  if (agency === "BA" && /-[NS]$/.test(req.c) && !/-[NS]$/.test(apiLine)) apiLine += req.c.slice(-2);
  transit511.fetchMapPatterns(agency, apiLine, apiKey, function (err, patterns, aliases) {
    if (err) return cb(err);
    var wanted = String(req.c).replace(/-[NS]$/, "");
    var direction = matchingDirection(agency, req, req.c);
    var best = null, score = -Infinity;
    (patterns.journeyPatterns || []).forEach(function (pattern) {
      var sequence = pattern.PointsInSequence || {};
      var points = (sequence.StopPointInJourneyPattern || []).concat(sequence.TimingPointInJourneyPattern || []);
      points.sort(function (a,b) { return Number(a.Order) - Number(b.Order); });
      var index = points.findIndex(function (point) {
        var code = String(point.ScheduledStopPointRef);
        return code === wanted || (aliases && aliases[code] === wanted);
      });
      if (index < 0 || (direction && directionKey(pattern.DirectionRef) !== direction)) return;
      var dest = String((pattern.DestinationDisplayView || {}).FrontText || (pattern.DestinationDisplayView || {}).FontText || pattern.Name || "");
      var rank = (normalize(dest).indexOf(normalize(req.dest)) === 0 ? 10000 : 0) + Number(pattern.TripCount || 0);
      if (rank > score) { score = rank; best = { points: points, index: index, direction: pattern.DirectionRef, dest: dest }; }
    });
    if (!best) return cb(new Error("No matching route pattern"));
    cb(null, routePage(req.l + " · " + best.direction, agency, best.points.map(function (p) { return p.Name || p.ScheduledStopPointRef; }), best.index, req.o, best.dest));
  });
}

var preloadTimer;
function preload(req, map) {
  if (preloadTimer) clearTimeout(preloadTimer);
  if (!maps[map.a] || map.a === "BA" || map.a === "CT" || map.next) return;
  var pages;
  if (!map.tile) {
    if (map.pattern === undefined) return;
    pages = [0];
  } else if (!map.page) {
    pages = [map.zoom];
  } else {
    var last = map.pages - 1;
    if (req.pattern !== undefined) {
      pages = [];
      if (map.page < last) pages.push(map.page + 1);
      if (map.page > 1) pages.push(map.page - 1);
      if (!pages.length) return;
    } else {
      pages = [map.page === last ? 1 : map.page + 1, map.page === 1 ? last : map.page - 1];
    }
  }
  var target = {
    a: map.a, m: req.m || req.c,
    pattern: map.tile ? req.pattern : map.pattern,
    selected: map.tile ? req.selected : map.selected
  };
  function prepare() {
    target.p = pages.shift();
    try {
      getMap(target, "", function () {});
    } catch (error) {
      console.log("Map preload failed: " + error.message);
    }
    if (pages.length) preloadTimer = setTimeout(prepare, 0);
  }
  preloadTimer = setTimeout(prepare, 0);
}

module.exports = { getMap: getMap, preload: preload };
