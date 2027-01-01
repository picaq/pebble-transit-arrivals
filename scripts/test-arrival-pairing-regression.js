#!/usr/bin/env node
"use strict";

var assert = require("assert");
var schedules = require("../src/pkjs/transitSchedule");

var aimed = Date.parse("2026-12-21T18:58:59Z");
var firstScheduled = Date.parse("2026-12-21T18:58:00Z");
var secondScheduled = Date.parse("2026-12-21T19:18:00Z");
var live = {
  line: "19",
  dest: "Beach St & Polk St",
  when: Date.parse("2026-12-21T18:50:30Z"),
  scheduledWhen: aimed
};
var actual = schedules.supplementArrivals([live], [
  { line: "19", dest: "Beach Street", when: firstScheduled, s: 1 },
  { line: "19", dest: "Beach Street", when: secondScheduled, s: 1 }
], 6, "SF");
assert.strictEqual(actual.length, 2, "the aimed vehicle is paired; the later vehicle stays scheduled");
assert.strictEqual(actual[0].dest, "Beach Street", "the alias uses the shorter terminal label");
assert.strictEqual(actual[0].q, aimed, "the exact aimed timestamp survives GTFS minute flooring");
assert.strictEqual(actual[1].when, secondScheduled, "a genuinely missing departure remains visible");

var scheduledVisit = schedules.supplementArrivals([{
  line: "19", dest: "Beach St & Polk St", when: firstScheduled,
  scheduledWhen: aimed, s: 1
}], [{ line: "19", dest: "Beach Street", when: firstScheduled, s: 1 }], 6, "SF");
assert.strictEqual(scheduledVisit.length, 1, "a schedule-only API visit does not duplicate its static call");

var ambiguous = schedules.supplementArrivals([{
  line: "19", dest: "", when: firstScheduled, scheduledWhen: aimed
}], [
  { line: "19", dest: "Beach Street", when: firstScheduled, s: 1 },
  { line: "19", dest: "Castro Street", when: firstScheduled, s: 1 }
], 6, "SF");
assert.strictEqual(ambiguous.length, 3, "same-minute opposite-direction candidates stay separate when direction is unknown");
assert.strictEqual(ambiguous[0].q, undefined, "ambiguous calls do not acquire a schedule comparison");

console.log("Arrival pairing regression checks passed.");
