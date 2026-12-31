var assert = require("assert");
var journey = require("../src/pkjs/busJourney");
var data = require("../src/pkjs/transitMapData");
var unpack = require("../src/pkjs/mapTile").unpack;

function fixAt(stop, ts) {
  return { lat: -stop[1] / 100000, lon: stop[0] / 79000, accuracy: 8, ts: ts };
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

function test251DestinationDefaultsAndBounds() {
  var pattern = data.SM.patterns[35];
  var codes = pattern[4].split(",");
  var stops = unpack(pattern[6]);
  var origin = codes.indexOf("341949");
  var destination = codes.indexOf("341944");
  var from = stops[origin], to = stops[destination];
  var gap = Math.sqrt(Math.pow(to[0] - from[0], 2) + Math.pow(to[1] - from[1], 2)) * 1.11;
  var fraction = (gap - 100) / gap;
  var between = [from[0] + (to[0] - from[0]) * fraction, from[1] + (to[1] - from[1]) * fraction];
  var now = 2000000;
  var req = { a: "SM", pattern: 35, l: "251", c: "341949", track: 1, pick: -1 };
  var result = frame(req, fixAt(between, now), now);

  assert.strictEqual(result.selected, destination);
  req.lastGps = result.lastGps;
  req.pick = 1;
  now += 1000;
  result = frame(req, fixAt(between, now), now);
  assert.strictEqual(result.selected, destination);

  req = { a: "SM", pattern: 35, l: "251", c: "341949", pick: -1 };
  result = frame(req, null, now + 1000);
  assert.strictEqual(result.selected, destination);

  req = { a: "SM", pattern: 35, l: "251", c: "341949", track: 1, pick: -1 };
  result = frame(req, fixAt(stops[origin], now + 2000), now + 2000);
  assert.strictEqual(result.selected, destination);
}

testReversed28RCallsAndLateArrival();
test251DestinationDefaultsAndBounds();
process.stdout.write("Bus journey regressions passed.\n");
