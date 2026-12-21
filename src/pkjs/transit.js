var transit511 = require("./transit511");
var transitCommute = require("./transitCommute");

var COMMUTE_AGENCIES = { HCC: 1, FCC: 1 };
var PAGE_CEILING = 14;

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
    results.sort(function (a, b) { return a.eff - b.eff; });
    cb(null, selectStops(results, settings.maxStops, ceiling));
  };
  transit511.findNearbyStops(lat, lon, sourceSettings511, done);
  transitCommute.findNearbyStops(lat, lon, sourceSettingsCommute, done);
}

function getArrivals(agency, stopCode, apiKey, limit, cb) {
  if (COMMUTE_AGENCIES[agency]) {
    return transitCommute.getArrivals(agency, stopCode, apiKey, limit, cb);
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

function getStopInfo(agency, apiKey, cb) {
  if (COMMUTE_AGENCIES[agency]) {
    return transitCommute.getStopInfo(agency, apiKey, cb);
  }
  transit511.getStopInfo(agency, apiKey, cb);
}

module.exports = {
  findNearbyStops: findNearbyStops,
  getArrivals: getArrivals,
  getFavoriteStatus: getFavoriteStatus,
  getStopInfo: getStopInfo
};
