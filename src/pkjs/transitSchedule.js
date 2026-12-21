var data = require("./transitScheduleData");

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

function serviceType(date) {
  var key = dateKey(date);
  if (data.specialServiceDates.indexOf(key) >= 0) return "special";
  if (data.holidayWeekendDates.indexOf(key) >= 0) return "weekend";
  return date.getDay() === 0 || date.getDay() === 6 ? "weekend" : "weekday";
}

function eventTime(serviceDate, minute) {
  var date = midnight(serviceDate);
  date.setMinutes(minute);
  return date.getTime();
}

function inRange(key, start, end) {
  return key >= start && key <= end;
}

function commuteArrivals(agency, code, now, limit) {
  var route = data.commute[agency];
  if (!route) return [];
  var key = dateKey(new Date(now));
  if (new Date(now).getDay() === 0 || new Date(now).getDay() === 6 ||
      route.noServiceDates.indexOf(key) >= 0) return [];
  for (var i = 0; i < route.stops.length; i++) {
    var stop = route.stops[i];
    if (stop[0] !== String(code)) continue;
    var out = [];
    for (var j = 0; j < stop[4].length; j++) {
      var when = eventTime(new Date(now), stop[4][j]);
      if (when >= now - 60000) {
        out.push({ line: agency, dest: stop[5], when: when, s: 1 });
      }
    }
    out.sort(function (a, b) { return a.when - b.when; });
    var unique = [];
    for (var n = 0; n < out.length; n++) {
      if (!n || out[n].when !== out[n - 1].when) unique.push(out[n]);
    }
    return unique.slice(0, limit);
  }
  return [];
}

function caltrainArrivals(code, now, limit) {
  var stop = data.ct[String(code)];
  if (!stop) return [];
  var dates = [new Date(now), new Date(now)];
  dates[0].setDate(dates[0].getDate() - 1);
  dates[1] = new Date(now);
  var out = [];
  for (var d = 0; d < dates.length; d++) {
    var serviceDate = dates[d];
    var serviceKey = dateKey(serviceDate);
    if (!inRange(serviceKey, data.feedStart, data.feedEnd)) continue;
    var day = serviceType(serviceDate);
    for (var p = 0; p < stop[3].length; p++) {
      var pattern = stop[3][p];
      var times = day === "special" ? pattern[4] :
        (day === "weekend" ? pattern[3] : pattern[2]);
      for (var t = 0; t < times.length; t++) {
        var when = eventTime(serviceDate, times[t]);
        if (when < now - 60000) continue;
        out.push({ line: pattern[0], dest: pattern[1], when: when, s: 1 });
      }
    }
  }
  out.sort(function (a, b) { return a.when - b.when; });
  return out.slice(0, limit);
}

function getArrivals(agency, code, now, limit) {
  limit = Math.max(1, Math.min(10, limit || 6));
  if (agency === "CT") return caltrainArrivals(code, now, limit);
  return commuteArrivals(agency, code, now, limit);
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
    route.stops.forEach(function (stop) {
      if (getArrivals(agency, stop[0], now, 1).length) {
        map[stop[0]] = { dirs: [], lines: [] };
      }
    });
  }
  cb(null, map);
}

module.exports = {
  data: data,
  getArrivals: getArrivals,
  commuteStops: commuteStops,
  commuteStopInfo: commuteStopInfo
};
