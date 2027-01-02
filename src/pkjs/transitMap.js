var mapTile = require("./mapTile");
var maps = require("./transitMapData");
var schedule = require("./transitSchedule");
var transit511 = require("./transit511");
var bartJourneyData = require("./bartJourneyData");
var displayNames = require("./displayNames");
var PAGE_SIZE = 10;
var GRID_SIZE = 64;

function shortName(name) {
  var raw = String(name || "Stop");
  var aliases = [];
  var noPeriod = raw.replace(/\s*\((?:AM|PM) Only\)$/i, "");
  if (noPeriod !== raw) aliases.push(noPeriod);
  var caltrain = /^(.*) Caltrain (?:Station )?(Northbound|Southbound)$/i.exec(raw);
  if (caltrain) {
    aliases.push(caltrain[1] + " Caltrain " + caltrain[2]);
    aliases.push(caltrain[1] + " " + caltrain[2]);
  }
  return displayNames.fitName(raw, { width: 167, bold: true, maxBytes: 25, aliases: aliases });
}

var shuttleCache = {};
function shuttleRuns(agency) {
  if (shuttleCache[agency]) return shuttleCache[agency];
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
  return shuttleCache[agency] = runs;
}

function routePage(title, agency, names, index, offset, footer, skipped) {
  var start = offset === undefined ? Math.max(0, index - 1) : Math.max(0, Number(offset) || 0);
  start = Math.min(start, Math.max(0, names.length - 1));
  var rows = names.slice(start, start + PAGE_SIZE).map(shortName);
  var skip = 0;
  if (skipped) {
    for (var i = 0; i < rows.length; i++) {
      if (skipped[start + i]) skip |= 1 << i;
    }
  }
  return {
    type: "map", a: agency, title: title.slice(0, 25),
    start: start, total: names.length, selected: index,
    rows: rows, skip: skip || undefined,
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
    if (arrival.line !== req.l ||
        (req.dest && arrival.dest !== req.dest && arrival.rawDest !== req.dest)) return;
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
  var skipped = null;
  if (best.exact && agency === "CT") {
    var fullCodes = require("./transitJourney").visualCodes({
      direction: best.pattern[1], codes: best.codes
    }, best.codes[0]);
    var served = {};
    best.codes.forEach(function (id) { served[id] = 1; });
    names = fullCodes.map(function (id) { return data.names[id] || id; });
    skipped = fullCodes.map(function (id) { return !served[id]; });
    best.index = fullCodes.indexOf(code);
  }
  var title = req.l + (best.pattern[1] ? " · " + best.pattern[1] : "");
  if (best.exact) title = req.t + " · " + best.pattern[0];
  var page = routePage(title, agency, names, best.index, req.o, best.pattern[2], skipped);
  if (best.pattern[5]) page.pattern = data.patterns.indexOf(best.pattern);
  return page;
}

function shuttleTrip(req) {
  var agency = /^[AB][0-9]+$|^FCC$/i.test(req.l) ? "FCC" : /^HCC$/i.test(req.l) ? "HCC" : req.a;
  var codes = schedule.commuteStopGroup(agency, req.c);
  var when = new Date(Number(req.scheduledAt || req.at) || Date.now());
  var minute = when.getHours() * 60 + when.getMinutes();
  var best = null, bestIndex = 0, bestDiff = Infinity;
  var runs = shuttleRuns(agency);
  runs.forEach(function (run) {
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
  return { agency: agency, run: best, index: bestIndex, pattern: runs.indexOf(best),
    title: agency + (best.line === agency ? "" : " " + best.line) + " " + best.period };
}

function shuttleRoute(req) {
  var trip = shuttleTrip(req);
  if (!trip) return null;
  var page = routePage(trip.title, trip.agency,
    trip.run.calls.map(function (call) { return call.stop[1]; }), trip.index, req.o, "Scheduled run");
  page.pattern = trip.pattern;
  return page;
}

function stopPoint(stop) {
  return [stop[3] * 79000, -stop[2] * 100000];
}

function shuttleGeometry(agency, index) {
  var run = shuttleRuns(agency)[index];
  if (!run) return null;
  if (run.geometry) return run.geometry;
  var names = {}, points = [];
  var codes = run.calls.map(function (call) {
    names[call.stop[0]] = call.stop[1];
    points.push(stopPoint(call.stop));
    return call.stop[0];
  }).join(",");
  var match = maps[agency].patterns.find(function (pattern) { return pattern[4] === codes; });
  var title = agency + (run.line === agency ? "" : " " + run.line);
  return run.geometry = { names: names,
    pattern: [title, run.period, "", 1, codes, match ? match[5] : points, points] };
}

var liveGeometry;
var livePatternId = 0;

function liveRoutePage(agency, req, best, apiKey, cb) {
  var names = best.points.map(function (p) { return p.Name || p.ScheduledStopPointRef; });
  var page = routePage(req.l + " · " + best.direction, agency, names, best.index, req.o, best.dest);
  if (agency !== "AC" && agency !== "GG") return cb(null, page);
  transit511.fetchMapStops(agency, apiKey, function (err, stops) {
    if (err || !stops) return cb(null, page);
    var byCode = {}, labels = {}, points = [];
    stops.forEach(function (stop) { byCode[stop[0]] = stop; });
    var codes = best.points.map(function (point, i) {
      var code = String(point.ScheduledStopPointRef);
      var stop = byCode[code];
      if (stop) {
        labels[code] = point.Name || stop[1];
        points.push(stopPoint(stop));
      }
      return code;
    });
    if (points.length === codes.length && points.length > 1) {
      page.pattern = --livePatternId;
      liveGeometry = { agency: agency, id: page.pattern, names: labels,
        pattern: [req.l, best.direction, best.dest, 1, codes.join(","), points, points] };
    }
    cb(null, page);
  });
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

function bartRouteSequence(req, station) {
  var origin = String(req.m || "");
  var directionMatch = /-([NS])$/.exec(origin) || /-([NS])$/i.exec(String(req.l || ""));
  var direction = directionMatch ? directionMatch[1].toUpperCase() : "";
  var line = String(req.l || "").replace(/-[NS]$/i, "").toLowerCase();
  if (!line || !direction) return null;
  var destination = normalize(req.dest);
  var routeIndexes = [];
  bartJourneyData.routes.forEach(function (route, index) {
    if (route[0].toLowerCase() !== line || route[1] !== direction) return;
    if (destination && normalize(route[2]).indexOf(destination) < 0) return;
    routeIndexes.push(index);
  });
  if (!routeIndexes.length && destination) {
    bartJourneyData.routes.forEach(function (route, index) {
      if (route[0].toLowerCase() === line && route[1] === direction) routeIndexes.push(index);
    });
  }
  var wantedTrip = req.v === undefined ? "" : String(req.v);
  var best = null, bestScore = -Infinity;
  for (var i = 0; i < bartJourneyData.trips.length; i++) {
    var trip = bartJourneyData.trips[i];
    if (routeIndexes.indexOf(trip[1]) < 0) continue;
    var codes = bartJourneyData.patterns[trip[3]];
    var stopIndex = codes.indexOf(station);
    if (stopIndex < 0) continue;
    if (wantedTrip && String(trip[0]) === wantedTrip) return { codes: codes, stopIndex: stopIndex };
    var terminal = normalize(maps.BA.names[codes[codes.length - 1]]);
    var matchesTerminal = destination && terminal && (terminal.indexOf(destination) === 0 || destination.indexOf(terminal) === 0);
    var score = (matchesTerminal ? 1000 : 0) + codes.length;
    if (score > bestScore) {
      bestScore = score;
      best = { codes: codes, stopIndex: stopIndex };
    }
  }
  return best;
}

function caltrainSkippedCodes(trainNo, station) {
  var data = maps.CT;
  var patternIndex = data && data.trains && data.trains[String(trainNo)];
  var pattern = patternIndex === undefined ? null : data.patterns[patternIndex];
  if (!pattern) return [];
  var codes = pattern[4].split(",");
  var visual = require("./transitJourney").visualCodes({ direction: pattern[1], codes: codes }, codes[0]);
  var served = {};
  codes.forEach(function (code) { served[code] = 1; });
  return visual.filter(function (code) { return !served[code]; });
}

function railMap(req, journey) {
  var bart = req.a === "BA";
  var hour = new Date(Number(req.scheduledAt || req.at) || Date.now()).getHours();
  var clockPeriod = hour >= 21 || hour < 4 ? 1 : 0;
  var period = bart && (req.mapPeriod === 0 || req.mapPeriod === 1) ? req.mapPeriod : clockPeriod;
  var station = String(req.m || "").replace(/-[NS]$/, "");
  var colorByLine = { red: 2, orange: 3, yellow: 4, green: 5, blue: 6 };
  var requestedColor = Number(req.lineColor) || { r: 2, o: 3, y: 4, g: 5, b: 6 }[req.k] ||
    colorByLine[String(req.l || "").replace(/-[NS]$/i, "").toLowerCase()] || 0;
  var bartPages = bart ? require("./bartMapData") : null;
  if (bart && !journey && requestedColor >= 2 && requestedColor <= 6 && station) {
    function hasTrack(tiles) {
      return tiles.slice(1, 12).some(function (tile) {
        return tile[2][station] && mapTile.nearestTrackPixel(tile[1][requestedColor - 1], tile[2][station], 14);
      });
    }
    if (!hasTrack(bartPages[period]) && hasTrack(bartPages[1 - period])) period = 1 - period;
  }
  var evening = period === 1;
  var pages = bart ? bartPages[period] : require("./caltrainMapData");
  if (bart && !journey && pages.length > 12) pages = pages.slice(0, 12);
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
  var sequence = bart && req.tripCodes ? { codes: req.tripCodes, stopIndex: Number(req.tripIndex) || 0 } :
    bart && req.l ? bartRouteSequence(req, station) : null;
  var lineColor = bart ? requestedColor : Number(req.lineColor) || 0;
  if (!(lineColor >= 2 && lineColor <= 6)) lineColor = 0;
  if (!bart && req.t) {
    var ctIndex = maps.CT.trains[String(req.t)];
    var ctPattern = ctIndex === undefined ? null : maps.CT.patterns[ctIndex];
    if (ctPattern) {
      var ctCodes = require("./transitJourney").visualCodes({
        direction: ctPattern[1], codes: ctPattern[4].split(",")
      }, ctPattern[4].split(",")[0]);
      var ctStopIndex = ctCodes.indexOf(station);
      if (ctStopIndex >= 0) sequence = { codes: ctCodes, stopIndex: ctStopIndex };
      lineColor = 2;
    }
  }
  var overlays = [];
  var focusedDot = null;
  var focusedOverlay = null;
  var position = tile[2][station];
  var labelRect = tile[3] && tile[3][station];
  var focusedLabel = tile[5] && tile[5][station];
  if (!bart && req.t) {
    var skippedCodes = caltrainSkippedCodes(req.t, station);
    var labelMasks = [], dotMasks = [];
    skippedCodes.forEach(function (code) {
      var masks = tile[3] && tile[3][code];
      if (!masks) return;
      if (masks[0]) labelMasks.push(masks[0]);
      if (masks[1]) dotMasks.push(masks[1]);
    });
    var skippedLabels = mapTile.mergePlanes(labelMasks);
    if (skippedLabels) {
      overlays.push({ plane: skippedLabels, color: 0, clear: 1 });
      overlays.push({ plane: skippedLabels, color: 7, priority: true });
    }
    var skippedDots = mapTile.mergePlanes(dotMasks);
    if (skippedDots) overlays.push({ plane: skippedDots, color: 7, priority: true });
  }
  if (bart && lineColor && planes[0]) {
    var dots = mapTile.bartStationDots(planes[0], tile[2], sequence ? sequence.codes : Object.keys(tile[2]),
      tile[3], planes.slice(1, 6), lineColor - 2, station);
    focusedDot = dots.focused;
    if (dots.gray) overlays.push({ plane: dots.gray, color: 7, priority: true });
  }
  if (lineColor && position && labelRect && focusedLabel) {
    var clearLabel = mapTile.clearLabelPlane(labelRect);
    if (clearLabel) overlays.push({ plane: clearLabel, color: 0, clear: 1 });
    focusedOverlay = { plane: focusedLabel, color: 1, priority: 3 };
    overlays.push(focusedOverlay);
  }
  if (lineColor && position && sequence) {
    var hasNext = sequence.stopIndex + 1 < sequence.codes.length;
    var nextIndex = hasNext ? sequence.stopIndex + 1 : sequence.stopIndex - 1;
    var target = nextIndex >= 0 ? (tile[2][sequence.codes[nextIndex]] ||
      (tile[4] && tile[4][sequence.codes[nextIndex]])) : null;
    if (!target) {
      for (var step = 2; step < sequence.codes.length; step++) {
        var candidateIndex = sequence.stopIndex + (sequence.stopIndex + 1 < sequence.codes.length ? step : -step);
        if (candidateIndex < 0 || candidateIndex >= sequence.codes.length) break;
        target = tile[2][sequence.codes[candidateIndex]] ||
          (tile[4] && tile[4][sequence.codes[candidateIndex]]);
        if (target) break;
      }
    }
    if (target) {
      var arrowCenter = null;
      var direction = null;
      var from = req.from && tile[4] && tile[4][String(req.from).replace(/-[NS]$/, "")];
      var to = req.to && tile[4] && tile[4][String(req.to).replace(/-[NS]$/, "")];
      var fraction = Number(req.fraction);
      var trackPlane = lineColor >= 1 && lineColor <= 6 ? planes[lineColor - 1] : null;
      var betweenStops = from && to && isFinite(fraction) && trackPlane;
      var atFocusedDot = focusedDot && (!betweenStops ||
        (fraction <= 0 && String(req.from).replace(/-[NS]$/, "") === station) ||
        (fraction >= 1 && String(req.to).replace(/-[NS]$/, "") === station));
      if (betweenStops && !atFocusedDot) {
        fraction = Math.max(0, Math.min(1, fraction));
        var projected = [Math.round(from[0] + (to[0] - from[0]) * fraction),
          Math.round(from[1] + (to[1] - from[1]) * fraction)];
        arrowCenter = mapTile.nearestTrackPixel(trackPlane, projected, 24);
        direction = [to[0] - from[0], to[1] - from[1]];
      } else {
        arrowCenter = atFocusedDot ? focusedDot.center : mapTile.stationTrackDot(planes[0], trackPlane, position, target, 14);
        if (arrowCenter) direction = hasNext ? [target[0] - arrowCenter[0], target[1] - arrowCenter[1]] :
          [arrowCenter[0] - target[0], arrowCenter[1] - target[1]];
      }
      if (journey && !arrowCenter) {
        arrowCenter = position;
        direction = hasNext ? [target[0] - position[0], target[1] - position[1]] :
          [position[0] - target[0], position[1] - target[1]];
      }
      if (arrowCenter && direction && (direction[0] || direction[1])) {
        if (!hasNext && (!betweenStops || atFocusedDot)) {
          var incoming = mapTile.trackDirection(trackPlane, arrowCenter, [-direction[0], -direction[1]]);
          direction = [-incoming[0], -incoming[1]];
        } else {
          direction = mapTile.trackDirection(trackPlane, arrowCenter, direction);
        }
        var arrowFill = mapTile.directionFillPlane(arrowCenter, direction);
        var arrowPlane = mapTile.directionOutlinePlane(arrowCenter, direction);
        if (bart && tile[0] !== "San Francisco" && focusedOverlay) {
          focusedOverlay.plane = mapTile.avoidArrowOverlap(focusedLabel, labelRect, planes, arrowFill);
        }
        if (!journey && atFocusedDot && arrowPlane && focusedDot.plane) overlays.push({ plane: focusedDot.plane, color: 0, clear: 1 });
        if (!journey && arrowFill) overlays.push({ plane: arrowFill, color: 0, clear: 1 });
        if (arrowPlane) overlays.push({ plane: arrowPlane, color: 5, bright: 1, priority: 2 });
      }
    }
  }
  var layers = [];
  for (var planeIndex = 0; planeIndex < planes.length; planeIndex++) {
    if (planes[planeIndex]) layers.push({ plane: planes[planeIndex], color: planeIndex + 1 });
  }
  layers = mapTile.compositePlanes(layers.concat(overlays));
  var layerIndex = Math.max(1, Number(req.layer) || 1) - 1;
  var current = layers[layerIndex];
  if (!current) return null;
  var next = layerIndex + 1 < layers.length ? layerIndex + 2 : 0;
  return {
    type: "map", a: req.a, title: page || !bart ? tile[0] : "BART · " + (evening ? "Evening" : "Daytime"),
    tile: 1, plane: current.plane, color: current.color, next: next,
    page: page, pages: journey ? pages.length : pages.length, zoom: zoom,
    marker: journey || overlays.some(function (overlay) { return overlay.bright; }) ? null : tile[2][station] || null,
    dim: bart && !!lineColor, selectedColor: bart && lineColor || undefined, bright: current.bright || undefined,
    clear: current.clear || undefined,
    footer: page ? "Up/Down · Back out" : "Sel: zoom"
  };
}

function journeyPage(pages, wanted, station, lineColor, requireTrack) {
  var bestPage = -1, bestScore = -Infinity;
  for (var pageIndex = 1; pageIndex < pages.length; pageIndex++) {
    var tile = pages[pageIndex];
    var positions = tile[2] || {};
    var labels = tile[3] || {};
    var count = wanted.filter(function (code) { return positions[code] && labels[code]; }).length;
    if (count !== wanted.length) continue;
    var current = positions[station];
    if (requireTrack && !mapTile.nearestTrackPixel(tile[1][lineColor - 1], current, 24)) continue;
    var dx = current[0] - 96, dy = current[1] - 80;
    var centered = Math.sqrt(dx * dx + dy * dy);
    var basePage = pageIndex < 12;
    var score = (basePage ? 1000 : 0) - centered;
    if (score > bestScore) { bestPage = pageIndex; bestScore = score; }
  }
  return bestPage;
}

function getRailJourneyMap(req) {
  var pagesByPeriod = require("./bartMapData");
  var hour = new Date().getHours();
  var period = (hour >= 21 || hour < 4) ? 1 : 0;
  var pages = pagesByPeriod[period];
  var codes = (req.codes || []).map(function (code) { return String(code).replace(/-[NS]$/i, ""); });
  if (!codes.length) return null;
  var selected = Math.max(0, Math.min(codes.length - 1, Math.floor(Number(req.selected) || 0)));
  var wanted = codes.slice(Math.max(0, selected - 1), Math.min(codes.length, selected + 2));
  var station = codes[selected];
  var color = Number(req.lineColor) || 0;
  if (!(color >= 2 && color <= 6)) color = 0;
  var bestPage = journeyPage(pages, wanted, station, color, false);
  if (bestPage < 0) return null;
  if (period === 0 && color === 4 && station === "906409" && selected === codes.length - 1) {
    var dayTile = pages[bestPage];
    if (!mapTile.nearestTrackPixel(dayTile[1][color - 1], dayTile[2][station], 24)) {
      var eveningPage = journeyPage(pagesByPeriod[1], wanted, station, color, true);
      if (eveningPage >= 0) { period = 1; bestPage = eveningPage; }
    }
  }
  pages = pagesByPeriod[period];
  var route = req.line || "";
  var mapReq = {
    a: "BA", m: station, l: route, k: req.k,
    p: bestPage, layer: req.layer, tripCodes: codes, tripIndex: selected,
    lineColor: color, from: req.from, to: req.to, fraction: req.fraction,
    mapPeriod: period
  };
  var map = railMap(mapReq, true);
  if (!map) return null;
  map.journey = 1;
  map.identity = req.identity;
  return map;
}

function getMap(req, apiKey, cb) {
  var agency = String(req.a || "");
  if (!req.c) {
    if (agency === "BA" || agency === "CT") return cb(null, railMap(req));
    var data = maps[agency];
    if (req.m && data && agency !== "SB" && (req.l || req.pattern !== undefined)) {
      var geometry;
      if (agency === "HCC" || agency === "FCC") {
        geometry = shuttleGeometry(agency, req.pattern);
      } else if (req.pattern < 0) {
        if (liveGeometry && liveGeometry.agency === agency && liveGeometry.id === req.pattern) geometry = liveGeometry;
      } else {
        geometry = { pattern: data.patterns[req.pattern], names: data.names };
      }
      var pattern = geometry && geometry.pattern;
      if (!pattern || !pattern[5]) return cb(new Error("Line map unavailable"));
      return cb(null, mapTile.line(req, pattern, geometry.names, req.selected));
    }
    if (data) return cb(null, mapTile.network(req, agency + " network", data.raster));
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
    var shuttle = shuttleRoute(req);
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
    liveRoutePage(agency, req, best, apiKey, cb);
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

module.exports = { getMap: getMap, getRailJourneyMap: getRailJourneyMap, preload: preload,
  shuttleTrip: shuttleTrip, shuttleGeometry: shuttleGeometry, shortName: shortName };
