// Phone-side timetable lookup over compact, generated 511 GTFS records.
// Data modules are required lazily, so a request for one stop never parses
// every agency's feed. See scripts/generate-bundled-stop-schedules.py.

var dataByAgency = {};
var DATA_MODULES = {
  SF: "./transitBundledScheduleDataSF",
  AC: "./transitBundledScheduleDataAC",
  GG: "./transitBundledScheduleDataGG",
  SB: "./transitBundledScheduleDataSB",
  SM: "./transitBundledScheduleDataSM"
};

function feed(agency) {
  if (!DATA_MODULES[agency]) return null;
  if (dataByAgency[agency]) return dataByAgency[agency];
  // Literal require calls are intentional: the phone bundler must be able to
  // include every supported data module without evaluating the other feeds.
  switch (agency) {
    case "SF": dataByAgency.SF = require("./transitBundledScheduleDataSF"); break;
    case "AC": dataByAgency.AC = require("./transitBundledScheduleDataAC"); break;
    case "GG": dataByAgency.GG = require("./transitBundledScheduleDataGG"); break;
    case "SB": dataByAgency.SB = require("./transitBundledScheduleDataSB"); break;
    case "SM": dataByAgency.SM = require("./transitBundledScheduleDataSM"); break;
  }
  return dataByAgency[agency] || null;
}

function dateKey(date) {
  var month = date.getMonth() + 1;
  var day = date.getDate();
  return String(date.getFullYear()) + (month < 10 ? "0" : "") + month +
    (day < 10 ? "0" : "") + day;
}

function inFeed(data, date) {
  var key = dateKey(date);
  return key >= data.start && key <= data.end;
}

function active(calendar, date) {
  var key = dateKey(date);
  var exception = calendar[3][key];
  if (exception !== undefined) return exception === 1;
  if (key < calendar[1] || key > calendar[2]) return false;
  // GTFS calendar weekday bit order: Monday through Sunday.
  var day = (date.getDay() + 6) % 7;
  return (calendar[0] & (1 << day)) !== 0;
}

function eventTime(serviceDate, minute) {
  // GTFS service times are elapsed from local noon minus 12 elapsed hours.
  // Civil midnight + setMinutes drifts by an hour across DST transitions.
  var noon = new Date(serviceDate.getFullYear(), serviceDate.getMonth(), serviceDate.getDate(), 12);
  return noon.getTime() - 12 * 60 * 60 * 1000 + minute * 60 * 1000;
}

function sortAndTrim(out, limit) {
  out.sort(function (a, b) {
    return a.when - b.when || (a.line < b.line ? -1 : a.line > b.line ? 1 :
      (a.dest < b.dest ? -1 : a.dest > b.dest ? 1 : 0));
  });
  var write = 0;
  for (var read = 0; read < out.length; read++) {
    var item = out[read];
    var previous = write ? out[write - 1] : null;
    if (previous && previous.when === item.when && previous.line === item.line &&
        previous.dest === item.dest) continue;
    out[write++] = item;
    if (write === limit) break;
  }
  out.length = write;
}

function decodeTimes(text) {
  var out = [];
  var start = 0;
  for (var i = 0; i <= text.length; i++) {
    if (i === text.length || text.charAt(i) === ".") {
      var value = parseInt(text.slice(start, i), 36);
      out.push(out.length ? out[out.length - 1] + value : value);
      start = i + 1;
    }
  }
  return out;
}

function scheduleFor(agency, stopCode, now, limit, line, headsign) {
  var data = feed(agency);
  if (!data) return [];
  var stopRecord = data.stops[String(stopCode)];
  if (!stopRecord) return [];
  var groups = stopRecord[1];
  // Arrivals callers may need extra candidates to match live trips before
  // choosing unmatched scheduled calls for quiet routes.
  limit = Math.max(1, Math.min(20, limit || 6));
  var start = new Date(now);
  start.setHours(0, 0, 0, 0);
  // Include prior service dates only while their latest encoded call could
  // still be upcoming. Use the same service-time conversion so the bound
  // remains correct on spring-forward and fall-back dates.
  for (var back = 0; back < 400; back++) {
    var previous = new Date(start);
    previous.setDate(previous.getDate() - 1);
    if (eventTime(previous, stopRecord[0]) < now - 60000) break;
    start = previous;
  }
  var stopDate = new Date(data.end.slice(0, 4), Number(data.end.slice(4, 6)) - 1,
    Number(data.end.slice(6, 8)));
  var out = [];
  var serviceDate = new Date(start);
  // Continue only until the next unprocessed service date cannot precede the
  // current limit-th call. Prior service dates cover the largest GTFS time
  // encoded for this stop, including feeds that exceed 48:00.
  // Search through the feed's actual coverage, with 400 days as a safety cap.
  for (var offset = 0; offset < 400 && serviceDate <= stopDate; offset++) {
    if (inFeed(data, serviceDate)) {
      var activeCalendars = {};
      for (var i = 0; i < groups.length; i++) {
        var group = groups[i];
        var label = data.labels[group[0]];
        if (line && label[0] !== line) continue;
        if (headsign && label[1] !== headsign) continue;
        var calendarIndexes = group[1];
        var serviceActive = false;
        for (var c = 0; c < calendarIndexes.length; c++) {
          var calendarIndex = calendarIndexes[c];
          if (activeCalendars[calendarIndex] === undefined) {
            activeCalendars[calendarIndex] = active(data.cal[calendarIndex], serviceDate) ? 1 : 0;
          }
          if (activeCalendars[calendarIndex]) { serviceActive = true; break; }
        }
        if (!serviceActive) continue;
        // Decode one selected stop's compact time vectors lazily and retain
        // them with the already-lazy agency module for subsequent refreshes.
        if (typeof group[2] === "string") group[2] = decodeTimes(group[2]);
        for (var j = 0; j < group[2].length; j++) {
          var when = eventTime(serviceDate, group[2][j]);
          if (when < now - 60000) continue;
          out.push({ line: label[0], dest: label[1], when: when, s: 1 });
        }
      }
    }
    sortAndTrim(out, limit);
    var nextServiceDate = new Date(serviceDate);
    nextServiceDate.setDate(nextServiceDate.getDate() + 1);
    if (out.length >= limit && out[limit - 1].when < eventTime(nextServiceDate, 0)) break;
    serviceDate = nextServiceDate;
  }
  return out;
}

function getArrivals(agency, stopCode, now, limit, line, headsign) {
  return scheduleFor(agency, stopCode, now || Date.now(), limit, line, headsign);
}

// Shape matches transit511.getStopInfo's map entry and is computed against the
// actual service date, including added/removed calendar exceptions.
function getStopInfo(agency, stopCode, date) {
  var data = feed(agency);
  var stopRecord = data && data.stops[String(stopCode)];
  if (!stopRecord) return null;
  var groups = stopRecord[1];
  date = date || new Date();
  var lines = [];
  var seen = {};
  for (var i = 0; i < groups.length; i++) {
    var group = groups[i];
    var label = data.labels[group[0]];
    if (!seen[label[0]]) { seen[label[0]] = 1; lines.push(label[0]); }
  }
  return { dirs: [], lines: lines, scheduleOnly: 1 };
}

function hasStop(agency, stopCode) {
  var data = feed(agency);
  return !!(data && data.stops[String(stopCode)]);
}

function hasCoverage(agency, stopCode, now, lookaheadMs) {
  var data = feed(agency);
  if (!data || !data.stops[String(stopCode)]) return false;
  now = now || Date.now();
  var current = new Date(now);
  var lookahead = new Date(now + (lookaheadMs === undefined ? 135 * 60000 : lookaheadMs));
  if (inFeed(data, current) && inFeed(data, lookahead)) return true;
  var prior = new Date(now);
  prior.setDate(prior.getDate() - 1);
  if (!inFeed(data, prior)) return false;
  var next = scheduleFor(agency, stopCode, now, 1);
  return !!(next.length && next[0].when <= now +
    (lookaheadMs === undefined ? 135 * 60000 : lookaheadMs));
}

function knownLines(agency, stopCode) {
  var info = getStopInfo(agency, stopCode);
  return info ? info.lines : [];
}

function coverage(agency) {
  var data = feed(agency);
  return data ? { start: data.start, end: data.end } : null;
}

module.exports = {
  getArrivals: getArrivals,
  getStopInfo: getStopInfo,
  getServiceInfo: getStopInfo,
  supportsAgency: function (agency) { return !!DATA_MODULES[agency]; },
  hasStop: hasStop,
  hasCoverage: hasCoverage,
  knownLines: knownLines,
  coverage: coverage
};
