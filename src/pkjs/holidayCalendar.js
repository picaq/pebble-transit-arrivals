var sources = {
  CT: "https://www.caltrain.com/schedules/holiday-service-schedules",
  SM: "https://www.samtrans.com/rider-info/holiday-service",
  HCC: "https://commute.org/route/hillsdale-caltrain-commuter/",
  FCC: "https://commute.org/route/foster-city-commuter/"
};
var months = "january february march april may june july august september october november december".split(" ");
var storageKey = "holidayCalendar.v1";
var hour = 3600000;
var cache;
var running = false;
var nextCheck = 0;

function read() {
  if (cache) return cache;
  try {
    cache = JSON.parse(localStorage.getItem(storageKey));
  } catch (e) {}
  if (!cache || typeof cache !== "object" || Array.isArray(cache)) cache = {};
  Object.keys(sources).forEach(function (agency) {
    var entry = cache[agency];
    if (!entry || !entry.dates || typeof entry.dates !== "object" ||
        Array.isArray(entry.dates)) delete cache[agency];
  });
  return cache;
}

function lookup(agency, key) {
  var entry = read()[agency];
  return entry && entry.dates && entry.dates[key];
}

function plain(html) {
  return html.replace(/<[^>]*>/g, " ").replace(/&nbsp;|&#160;/gi, " ").replace(/\s+/g, " ").trim();
}

function dateKey(year, month, day, holiday) {
  var date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return;
  if (/martin luther king|\bmlk\b/i.test(holiday) &&
      (month !== 1 || date.getDay() !== 1 || day < 15 || day > 21)) return;
  if (/presidents/i.test(holiday) &&
      (month !== 2 || date.getDay() !== 1 || day < 15 || day > 21)) return;
  if (/memorial day/i.test(holiday) && (month !== 5 || date.getDay() !== 1 || day < 25)) return;
  if (/labor day/i.test(holiday) && (month !== 9 || date.getDay() !== 1 || day > 7)) return;
  if (/^thanksgiving day/i.test(holiday) &&
      (month !== 11 || date.getDay() !== 4 || day < 22 || day > 28)) return;
  return String(year * 10000 + month * 100 + day);
}

function tables(agency, html, dates) {
  var sections = html.split(/(20\d\d)\s+Holiday Service\b/i);
  for (var i = 1; i < sections.length; i += 2) {
    var table = /<table\b[^>]*holiday-service-schedule[^>]*>([\s\S]*?)<\/table>/i.exec(sections[i + 1]);
    if (!table) continue;
    var rows = table[1].match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];
    rows.forEach(function (row) {
      var cells = row.match(/<td\b[^>]*>[\s\S]*?<\/td>/gi);
      if (!cells || cells.length < 3) return;
      var date = /^([a-z]+) (\d{1,2})$/i.exec(plain(cells[1]));
      if (!date) return;
      var month = months.indexOf(date[1].toLowerCase()) + 1;
      var key = dateKey(Number(sections[i]), month, Number(date[2]), plain(cells[0]));
      if (!key) return;
      var type = plain(cells[2]).toLowerCase().replace(/\*+$/, "").trim();
      if (type === "no service") dates[key] = "closed";
      else if (agency === "CT") {
        if (type === "modified schedule") dates[key] = "special";
        if (type === "weekend schedule") dates[key] = "weekend";
        if (type === "weekday schedule") dates[key] = "weekday";
      } else {
        if (type === "sunday schedule") dates[key] = "sunday";
        if (type === "saturday schedule") dates[key] = "saturday";
        if (type === "weekday schedule" || type === "regular, non-school day schedule") dates[key] = "weekday";
      }
    });
  }
}

function shuttleAlerts(html, dates) {
  var alerts = html.match(/<div\b[^>]*alert-notification[^>]*>[\s\S]*?<\/div>/gi) || [];
  alerts.forEach(function (alert) {
    plain(alert).split(/[.!?;]/).forEach(function (sentence) {
      var closed = /\bno shuttle service\b|\bshuttles will not (?:run|operate)\b/i.test(sentence);
      var regular = /\bshuttles will (?:run|operate) regular schedules?\b/i.test(sentence);
      if (closed === regular) return;
      var re = /\b(\d{1,2})\/(\d{1,2})\/(20\d\d)\b|\b([a-z]+) (\d{1,2}),? (20\d\d)\b/gi, match;
      while ((match = re.exec(sentence))) {
        var key = match[3] ? dateKey(+match[3], +match[1], +match[2], sentence) :
          dateKey(+match[6], months.indexOf(match[4].toLowerCase()) + 1, +match[5], sentence);
        if (key) dates[key] = closed ? "closed" : "weekday";
      }
    });
  });
}

function parse(agency, html) {
  var dates = {};
  html = html.replace(/<!--[\s\S]*?-->/g, "");
  if (agency === "CT" || agency === "SM") {
    tables(agency, html, dates);
    if (!Object.keys(dates).length) return null;
  } else {
    if (!/peninsulashuttles\.com\/map/i.test(html)) return null;
    shuttleAlerts(html, dates);
  }
  return dates;
}

function download(agency, done) {
  var xhr = new XMLHttpRequest(), finished = false;
  function finish(dates) {
    if (finished) return;
    finished = true;
    done(dates);
  }
  try {
    xhr.open("GET", sources[agency], true);
    xhr.timeout = 10000;
    xhr.onload = function () {
      var dates;
      if (xhr.status === 200) {
        try { dates = parse(agency, xhr.responseText); } catch (e) {}
      }
      finish(dates);
    };
    xhr.onerror = xhr.ontimeout = xhr.onabort = function () { finish(); };
    xhr.send();
  } catch (e) { finish(); }
}

function refresh(now, changed) {
  if (running || now < nextCheck) return;
  nextCheck = now + hour;
  var state = read();
  var agencies = Object.keys(sources).filter(function (agency) {
    var entry = state[agency];
    return !entry || !(entry.retry > now && entry.retry <= now + 24 * hour);
  });
  if (!agencies.length) return;
  running = true;
  function next() {
    var agency = agencies.shift();
    if (!agency) { running = false; return; }
    download(agency, function (updates) {
      var entry = state[agency] || {};
      var dates = entry.dates || {};
      var dirty = false;
      if (updates) {
        var year = new Date(now).getFullYear();
        Object.keys(updates).forEach(function (key) {
          if (+key < (year - 1) * 10000 || +key >= (year + 2) * 10000) return;
          if (dates[key] !== updates[key]) dirty = true;
          dates[key] = updates[key];
        });
        Object.keys(dates).forEach(function (key) {
          if (+key < (year - 1) * 10000) delete dates[key];
        });
      }
      state[agency] = { retry: now + (updates ? 24 : 1) * hour, dates: dates };
      try { localStorage.setItem(storageKey, JSON.stringify(state)); }
      catch (e) { console.log("Calendar storage unavailable"); }
      if (dirty) changed();
      console.log("Calendar " + agency + ": " + (updates ? Object.keys(updates).length + " dates" : "refresh failed"));
      next();
    });
  }
  next();
}

module.exports = { lookup: lookup, refresh: refresh };
