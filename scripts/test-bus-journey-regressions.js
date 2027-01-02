var assert = require("assert");
var journey = require("../src/pkjs/busJourney");
var data = require("../src/pkjs/transitMapData");
var unpack = require("../src/pkjs/mapTile").unpack;

function fixAt(stop, ts) {
  return { lat: -stop[1] / 100000, lon: stop[0] / 79000, accuracy: 8, ts: ts };
}

function pointBetween(from, to, meters) {
  var gap = Math.sqrt(Math.pow(to[0] - from[0], 2) + Math.pow(to[1] - from[1], 2)) * 1.11;
  var fraction = meters / gap;
  return [from[0] + (to[0] - from[0]) * fraction, from[1] + (to[1] - from[1]) * fraction];
}

function frame(req, fix, now) {
  return journey.frame(req, fix, now)(0);
}

function testReversed28RCallsAndLateArrival() {
  var stops = unpack(data.SF.patterns[103][6]);
  var req = { a: "SF", pattern: 103, l: "28R", c: "13826", track: 1, d: 1, alert: 0 };
  var now = 1000000;
  var result = frame(req, fixAt(stops[0], now), now);
  req.lastGps = result.lastGps;

  now += 60000;
  result = frame(req, { lat: 37.7849662987, lon: -122.4652533193, accuracy: 8, ts: now }, now);

  assert.strictEqual(result.lastGps, 1);
  assert.strictEqual(result.alert, 2);
  assert.ok(result.footer.indexOf("At ") === 0);
}

function testNearby19StopsKeepDestinationArrival() {
  var stops = unpack(data.SF.patterns[56][6]);
  var req = { a: "SF", pattern: 56, l: "19", c: "14356", track: 1, d: 31, alert: 0 };
  var nextStopDistance = Math.sqrt(Math.pow(stops[32][0] - stops[31][0], 2) + Math.pow(stops[32][1] - stops[31][1], 2)) * 1.11;
  assert.ok(nextStopDistance <= 85);
  var now = 1500000;
  var result = frame(req, fixAt(stops[30], now), now);
  req.lastGps = result.lastGps;

  now += 60000;
  result = frame(req, fixAt(stops[31], now), now);

  assert.strictEqual(result.lastGps, 31);
  assert.strictEqual(result.alert, 2);
  assert.ok(result.footer.indexOf("At ") === 0);
}

function test251DestinationDefaultsAndBounds() {
  var pattern = data.SM.patterns[35];
  var codes = pattern[4].split(",");
  var stops = unpack(pattern[6]);
  var origin = codes.indexOf("341949");
  var destination = codes.indexOf("341944");
  var from = stops[origin], to = stops[destination];
  var now = 2000000;
  var req = { a: "SM", pattern: 35, l: "251", c: "341949", track: 1, pick: -1 };
  var result = frame(req, fixAt(pointBetween(from, to, 75), now), now);

  assert.strictEqual(result.selected, destination);
  req.lastGps = result.lastGps;
  req.pick = 1;
  now += 1000;
  result = frame(req, fixAt(pointBetween(from, to, 75), now), now);
  assert.strictEqual(result.selected, destination);

  req = { a: "SM", pattern: 35, l: "251", c: "341949", track: 1, pick: -1 };
  result = frame(req, fixAt(pointBetween(from, to, 130), now + 1000), now + 1000);
  assert.strictEqual(result.selected, destination);

  req = { a: "SM", pattern: 35, l: "251", c: "341949", pick: -1 };
  result = frame(req, null, now + 1000);
  assert.strictEqual(result.selected, destination);

  req = { a: "SM", pattern: 35, l: "251", c: "341949", track: 1, pick: -1 };
  result = frame(req, fixAt(stops[origin], now + 2000), now + 2000);
  assert.strictEqual(result.selected, destination);
}

function testReached19StopPickerDefaultsForward() {
  var pattern = data.SF.patterns[56];
  var codes = pattern[4].split(",");
  var stops = unpack(pattern[6]);
  var origin = codes.indexOf("13452");
  var reached = codes.indexOf("14356");
  var upcoming = codes.indexOf("14355");
  var req = { a: "SF", pattern: 56, l: "19", c: "13452", track: 1 };
  var now = 4000000;
  var result = frame(req, fixAt(stops[origin], now), now);
  req.lastGps = result.lastGps;

  now += 60000;
  result = frame(req, fixAt(stops[reached], now), now);
  assert.strictEqual(result.lastGps, reached);

  req = { a: "SF", pattern: 56, l: "19", c: "13452", track: 1, pick: -1, lastGps: result.lastGps };
  result = frame(req, null, now + 1000);
  assert.strictEqual(result.selected, upcoming);

  req = { a: "SF", pattern: 56, l: "19", c: "13452", track: 1, pick: -1, lastGps: result.lastGps };
  result = frame(req, fixAt(pointBetween(stops[reached], stops[upcoming], 50), now + 2000), now + 2000);
  assert.strictEqual(result.selected, upcoming);
}

function testLaterGpsStopConfirmsDestinationButScheduleDoesNot() {
  var pattern = data.SF.patterns[56];
  var codes = pattern[4].split(",");
  var stops = unpack(pattern[6]);
  var destination = codes.indexOf("14356");
  var later = destination + 1;
  var records = {};
  global.localStorage = {
    getItem: function (key) { return records[key] || null; },
    setItem: function (key, value) { records[key] = value; }
  };
  var req = { a: "SF", pattern: 56, l: "19", c: "13452", track: 1, d: destination };
  var now = 5000000;

  frame(req, null, now);
  assert.strictEqual(records["journey.arrived.v1"], undefined,
    "schedule-only progress must not establish destination arrival");

  var result = frame(req, fixAt(stops[later], now + 60000), now + 60000);
  assert.ok(result.lastGps >= later, "the fix should confirm a stop after the destination");
  assert.ok(records["journey.arrived.v1"],
    "an accepted on-route fix at a later stop should establish destination arrival");
}

testReversed28RCallsAndLateArrival();
testNearby19StopsKeepDestinationArrival();
test251DestinationDefaultsAndBounds();
testReached19StopPickerDefaultsForward();
testLaterGpsStopConfirmsDestinationButScheduleDoesNot();
process.stdout.write("Bus journey regressions passed.\n");
