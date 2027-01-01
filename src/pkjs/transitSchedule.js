var data = require("./transitScheduleData");
var caltrainTrains = require("./transitCaltrainTrains");
var holidays = require("./holidayCalendar");
var SCHEDULE_LOOKAHEAD_MS = 135 * 60000;

function dateKey(date) {
  var month = date.getMonth() + 1;
  var day = date.getDate();
  return String(date.getFullYear()) +
    (month < 10 ? "0" : "") + month +
    (day < 10 ? "0" : "") + day;
}

function midnight(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function serviceType(agency, date) {
  var key = dateKey(date);
  var exception = holidays.lookup(agency, key) || data.serviceExceptions[agency][key];
  if (exception) return exception;
  var day = date.getDay();
  if (day !== 0 && day !== 6) return "weekday";
  if (agency === "CT") return "weekend";
  if (agency === "SM") return day === 0 ? "sunday" : "saturday";
  return "closed";
}

function eventTime(serviceDate, minute) {
  var date = midnight(serviceDate);
  date.setMinutes(minute);
  return date.getTime();
}

function inRange(key, start, end) {
  return key >= start && key <= end;
}

function samtransServiceTimes(code, now) {
  var feed = data.samtrans251;
  var stop = feed.stops[String(code)];
  if (!stop) return [];
  var date = new Date(now);
  var key = dateKey(date);
  if (!inRange(key, feed.feedStart, feed.feedEnd)) return [];
  var kind = serviceType("SM", date);
  if (kind === "closed") return [];
  var times = kind === "sunday" ? stop[5] :
    (kind === "saturday" ? stop[4] : stop[3]);
  return times.map(function (minute) {
    return {
      line: "251",
      dest: "Foster City - Hillsdale",
      when: eventTime(date, minute),
      s: 1
    };
  });
}

function caltrainTrainNumber(tripId) {
  if (tripId === undefined || tripId === null) return null;
  var number = caltrainTrains.tripNumbers[String(tripId)];
  return number === undefined ? null : number;
}

function caltrainTrainNumberAtStopTime(code, service, minute) {
  var stop = caltrainTrains.stopTimes[String(code)];
  var pairs = stop && stop[service];
  if (!pairs) return null;
  for (var i = 0; i < pairs.length; i += 2) {
    if (pairs[i] === minute) return caltrainTrainNumber(pairs[i + 1]);
  }
  return null;
}

function caltrainTrainNumberAtTime(code, when) {
  var ms = typeof when === "number" ? when : Date.parse(when);
  if (!isFinite(ms)) return null;
  var date = new Date(ms);
  var minute = date.getHours() * 60 + date.getMinutes();
  if (inRange(dateKey(date), data.feedStart, data.feedEnd)) {
    var kind = serviceType("CT", date);
    var number = caltrainTrainNumberAtStopTime(code, kind, minute);
    if (number) return number;
  }

  // GTFS times after 24:00 belong to the previous service date.
  var previous = new Date(date);
  previous.setDate(previous.getDate() - 1);
  if (!inRange(dateKey(previous), data.feedStart, data.feedEnd)) return null;
  return caltrainTrainNumberAtStopTime(
    code, serviceType("CT", previous), minute + 24 * 60
  );
}

function caltrainScheduledTime(code, trainNo, nearWhen) {
  var stop = caltrainTrains.stopTimes[String(code)];
  if (!stop || !trainNo) return null;
  var best = null;
  var bestDiff = Infinity;
  for (var offset = -1; offset <= 1; offset++) {
    var date = new Date(nearWhen);
    date.setDate(date.getDate() + offset);
    if (!inRange(dateKey(date), data.feedStart, data.feedEnd)) continue;
    var pairs = stop[serviceType("CT", date)] || [];
    for (var i = 0; i < pairs.length; i += 2) {
      if (caltrainTrainNumber(pairs[i + 1]) !== trainNo) continue;
      var when = eventTime(date, pairs[i]);
      var diff = Math.abs(when - nearWhen);
      if (diff < bestDiff) { best = when; bestDiff = diff; }
    }
  }
  return bestDiff < 12 * 60 * 60000 ? best : null;
}

function scheduledClockTime(when) {
  var date = new Date(when);
  var hour = date.getHours();
  var minute = date.getMinutes();
  return (hour % 12 || 12) + ":" + (minute < 10 ? "0" : "") + minute;
}

function commuteStopGroup(agency, code) {
  var route = data.commute[agency];
  var groups = route && route.stopGroups || {};
  code = String(code);
  for (var primary in groups) {
    var codes = groups[primary];
    if (String(primary) === code || codes.indexOf(code) >= 0) {
      return codes.map(String);
    }
  }
  return [code];
}

function commuteDisplayStops(agency) {
  var route = data.commute[agency];
  if (!route) return [];
  var out = [];
  var seen = {};
  route.stops.forEach(function (raw) {
    var codes = commuteStopGroup(agency, raw[0]);
    var primary = codes[0];
    if (seen[primary]) return;
    seen[primary] = 1;
    var first = raw;
    var places = [];
    for (var i = 0; i < codes.length; i++) {
      for (var j = 0; j < route.stops.length; j++) {
        var candidate = route.stops[j];
        if (String(candidate[0]) !== codes[i]) continue;
        if (codes[i] === primary) first = candidate;
        places.push({ code: codes[i], lat: candidate[2], lon: candidate[3] });
        break;
      }
    }
    out.push({
      code: primary,
      name: String(first[1]).replace(/ \((?:AM|PM) Only\)$/, ""),
      codes: codes,
      places: places
    });
  });
  return out;
}

function commuteServiceTimes(agency, stop, now) {
  if (serviceType(agency, new Date(now)) === "closed") return [];
  var out = [];
  for (var j = 0; j < stop[4].length; j++) {
    out.push({
      line: stop[6] && stop[6][j] || agency,
      dest: stop[5],
      when: eventTime(new Date(now), stop[4][j]),
      s: 1
    });
  }
  return out;
}

function getStopServiceTimes(agency, code, now) {
  var route = data.commute[agency];
  if (!route) return [];
  for (var i = 0; i < route.stops.length; i++) {
    if (String(route.stops[i][0]) === String(code)) {
      return commuteServiceTimes(agency, route.stops[i], now);
    }
  }
  return [];
}

function getServiceTimes(agency, code, now) {
  if (agency === "SM") return samtransServiceTimes(code, now);
  var route = data.commute[agency];
  if (!route) return [];
  var codes = commuteStopGroup(agency, code);
  var out = [];
  for (var i = 0; i < codes.length; i++) {
    for (var j = 0; j < route.stops.length; j++) {
      var stop = route.stops[j];
      if (String(stop[0]) === codes[i]) {
        out = out.concat(commuteServiceTimes(agency, stop, now));
        break;
      }
    }
  }
  out.sort(function (a, b) {
    if (a.when !== b.when) return a.when - b.when;
    return a.line < b.line ? -1 : (a.line > b.line ? 1 : 0);
  });
  return uniqueCalls(out);
}

function uniqueCalls(out) {
  var unique = [];
  for (var n = 0; n < out.length; n++) {
    if (!n || out[n].when !== out[n - 1].when ||
        out[n].line !== out[n - 1].line || out[n].dest !== out[n - 1].dest) {
      unique.push(out[n]);
    }
  }
  return unique;
}

function commuteArrivals(agency, code, now, limit) {
  var times = upcomingServiceTimes(getServiceTimes, agency, code, now);
  var out = [];
  for (var i = 0; i < times.length && out.length < limit; i++) {
    if (times[i].when >= now - 60000) out.push(times[i]);
  }
  return out;
}

function getStopArrivals(agency, code, now, limit) {
  var times = upcomingServiceTimes(getStopServiceTimes, agency, code, now);
  var out = [];
  for (var i = 0; i < times.length && out.length < limit; i++) {
    if (times[i].when >= now - 60000) out.push(times[i]);
  }
  return out;
}

function upcomingServiceTimes(load, agency, code, now) {
  var yesterday = new Date(now), tomorrow = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  tomorrow.setDate(tomorrow.getDate() + 1);
  var times = load(agency, code, yesterday.getTime()).concat(load(agency, code, now));
  times = times.concat(load(agency, code, tomorrow.getTime()).filter(function (call) {
    return call.when <= now + SCHEDULE_LOOKAHEAD_MS;
  }));
  times.sort(function (a, b) {
    return a.when - b.when || (a.line < b.line ? -1 : a.line > b.line ? 1 : 0);
  });
  return uniqueCalls(times);
}

function caltrainArrivals(code, now, limit) {
  var stop = data.ct[String(code)];
  if (!stop) return [];
  var dates = [new Date(now), new Date(now), new Date(now)];
  dates[0].setDate(dates[0].getDate() - 1);
  dates[2].setDate(dates[2].getDate() + 1);
  var out = [];
  for (var d = 0; d < dates.length; d++) {
    var serviceDate = dates[d];
    var serviceKey = dateKey(serviceDate);
    if (!inRange(serviceKey, data.feedStart, data.feedEnd)) continue;
    var day = serviceType("CT", serviceDate);
    if (day === "closed") continue;
    for (var p = 0; p < stop[3].length; p++) {
      var pattern = stop[3][p];
      var times = day === "special" ? pattern[4] :
        (day === "weekend" ? pattern[3] : pattern[2]);
      for (var t = 0; t < times.length; t++) {
        var when = eventTime(serviceDate, times[t]);
        if (when < now - 60000 || (d === 2 && when > now + SCHEDULE_LOOKAHEAD_MS)) continue;
        var kind = day === "special" ? "special" :
          (day === "weekend" ? "weekend" : "weekday");
        var trainNo = caltrainTrainNumberAtStopTime(code, kind, times[t]);
        var arrival = { line: pattern[0], dest: pattern[1], when: when, s: 1 };
        if (trainNo) {
          arrival.t = trainNo;
          arrival.h = scheduledClockTime(when);
        }
        out.push(arrival);
      }
    }
  }
  out.sort(function (a, b) { return a.when - b.when; });
  return out.slice(0, limit);
}

function getArrivals(agency, code, now, limit) {
  limit = Math.max(1, Math.min(10, limit || 6));
  if (agency === "CT") return caltrainArrivals(code, now, limit);
  if (agency === "SM") {
    var sm = upcomingServiceTimes(getServiceTimes, agency, code, now);
    return sm.filter(function (arrival) { return arrival.when >= now - 60000; })
      .slice(0, limit);
  }
  return commuteArrivals(agency, code, now, limit);
}

function supplementArrivals(arrivals, scheduled, limit, agency) {
  var result = arrivals.slice();
  var counts = {};
  arrivals.forEach(function (arrival) {
    counts[arrival.line] = (counts[arrival.line] || 0) + 1;
  });
  var hasLive = arrivals.some(function (arrival) { return !arrival.s; });
  var matched = {};
  arrivals.forEach(function (arrival) {
    var best = -1;
    var bestDiff = Infinity;
    scheduled.forEach(function (candidate, i) {
      if (matched[i]) return;
      if (arrival.t && candidate.t) {
        if (arrival.t !== candidate.t) return;
      } else if (arrival.line !== candidate.line) return;
      var diff = Math.abs((arrival.scheduledWhen || arrival.q || arrival.when) - candidate.when);
      if (diff < bestDiff) { best = i; bestDiff = diff; }
    });
    if (best >= 0 && ((arrival.t && arrival.t === scheduled[best].t) ||
        bestDiff <= 5 * 60000)) matched[best] = true;
  });
  for (var i = 0; i < scheduled.length && result.length < limit; i++) {
    var candidate = scheduled[i];
    if (matched[i] || (agency !== "CT" && hasLive && (counts[candidate.line] || 0) >= 3)) continue;
    result.push(candidate);
    counts[candidate.line] = (counts[candidate.line] || 0) + 1;
  }
  result.sort(function (a, b) { return a.when - b.when; });
  return result;
}

function hasArrivalsWithin(agency, code, now, horizonMs) {
  var arrivals = getArrivals(agency, code, now, 1);
  return !!(arrivals.length && arrivals[0].when <= now +
    (horizonMs === undefined ? SCHEDULE_LOOKAHEAD_MS : horizonMs));
}

function hasScheduleFallback(agency, code) {
  if (agency === "CT") return !!data.ct[String(code)];
  if (agency === "SM") return !!data.samtrans251.stops[String(code)];
  var route = data.commute[agency];
  if (!route) return false;
  var codes = commuteStopGroup(agency, code);
  return route.stops.some(function (stop) {
    return codes.indexOf(String(stop[0])) >= 0;
  });
}

function hasScheduleCoverage(agency, now) {
  var feed = agency === "CT" ? data : agency === "SM" ? data.samtrans251 : null;
  if (!feed) return !!data.commute[agency];
  return inRange(dateKey(new Date(now)), feed.feedStart, feed.feedEnd) &&
    inRange(dateKey(new Date(now + SCHEDULE_LOOKAHEAD_MS)), feed.feedStart, feed.feedEnd);
}

function fallbackStopCodes(agency) {
  if (agency === "CT") return Object.keys(data.ct);
  if (agency === "SM") return Object.keys(data.samtrans251.stops);
  return [];
}

function nearestScheduledTime(agency, code, when, maxDiffMs) {
  var times = getServiceTimes(agency, code, when);
  var best = null;
  var bestDiff = Infinity;
  for (var i = 0; i < times.length; i++) {
    var diff = Math.abs(times[i].when - when);
    if (diff < bestDiff) {
      best = times[i].when;
      bestDiff = diff;
    }
  }
  return bestDiff <= (maxDiffMs === undefined ? 20 * 60000 : maxDiffMs)
    ? best : null;
}

function commuteStops(agency) {
  var route = data.commute[agency];
  if (!route) return [];
  return route.stops.map(function (stop) {
    return [stop[0], stop[1], stop[2], stop[3]];
  });
}

function commuteStopInfo(agency, cb) {
  var route = data.commute[agency];
  var map = {};
  var now = Date.now();
  if (route) {
    commuteDisplayStops(agency).forEach(function (stop) {
      if (hasArrivalsWithin(agency, stop.code, now)) {
        stop.codes.forEach(function (code) {
          map[code] = { dirs: [], lines: [] };
        });
      }
    });
  }
  cb(null, map);
}

module.exports = {
  data: data,
  serviceType: serviceType,
  getArrivals: getArrivals,
  supplementArrivals: supplementArrivals,
  getServiceTimes: getServiceTimes,
  getStopArrivals: getStopArrivals,
  hasArrivalsWithin: hasArrivalsWithin,
  hasScheduleFallback: hasScheduleFallback,
  hasScheduleCoverage: hasScheduleCoverage,
  fallbackStopCodes: fallbackStopCodes,
  nearestScheduledTime: nearestScheduledTime,
  scheduleLookaheadMs: SCHEDULE_LOOKAHEAD_MS,
  caltrainTrainNumber: caltrainTrainNumber,
  caltrainTrainNumberAtTime: caltrainTrainNumberAtTime,
  caltrainScheduledTime: caltrainScheduledTime,
  scheduledClockTime: scheduledClockTime,
  commuteStops: commuteStops,
  commuteDisplayStops: commuteDisplayStops,
  commuteStopGroup: commuteStopGroup,
  commuteStopInfo: commuteStopInfo
};
