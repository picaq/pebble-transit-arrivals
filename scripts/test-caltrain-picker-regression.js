var assert = require("assert");
var journey = require("../src/pkjs/transitJourney");
var maps = require("../src/pkjs/transitMapData");
var schedule = require("../src/pkjs/transitSchedule");
var transit511 = require("../src/pkjs/transit511");
var journeyData = require("../src/pkjs/caltrainJourneyData");

function testPickerReturnsFreshGpsProgress() {
  var trainNo = "102";
  var route = maps.CT.patterns[maps.CT.trains[trainNo]];
  var codes = route[4].split(",");
  var station = journeyData.stations[codes[2]];
  var now = 1000000;
  schedule.caltrainScheduledTime = function (code, selectedTrain, nearWhen) {
    return nearWhen;
  };
  transit511.cachedArrivals = function () { return null; };

  var response = journey.getJourney({
    c: codes[0], t: trainNo, scheduledAt: now, track: 1, pick: -1, lastGps: 1
  }, {
    lat: station[0], lon: station[1], accuracy: 8, ts: now
  }, now);

  assert.strictEqual(response.current, 2);
  assert.strictEqual(response.lastGps, 2);
}

testPickerReturnsFreshGpsProgress();
process.stdout.write("Caltrain picker regression passed.\n");
