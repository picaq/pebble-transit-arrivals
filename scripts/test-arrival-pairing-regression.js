#!/usr/bin/env node
"use strict";

var assert = require("assert");
var schedules = require("../src/pkjs/transitSchedule");
var displayNames = require("../src/pkjs/displayNames");
var fitOptions = { width: 142, bold: false, maxBytes: 24 };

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
assert.strictEqual(actual[0].dest, "Beach St & Polk St", "the fuller verified terminal label is kept when it fits");
assert(displayNames.fitsName(actual[0].dest, fitOptions), "the full alias fits the display and byte caps");
assert.strictEqual(actual[0].q, aimed, "the exact aimed timestamp survives GTFS minute flooring");
assert.strictEqual(actual[1].when, secondScheduled, "a genuinely missing departure remains visible");
assert.strictEqual(actual[1].dest, "Beach St & Polk St", "unmatched schedule rows use the same full destination label");

var longAlias = schedules.supplementArrivals([{
  line: "19", dest: "Market Street & Polk Street and Upper Terrace",
  when: Date.parse("2026-12-21T19:28:00Z"),
  scheduledWhen: Date.parse("2026-12-21T19:38:00Z")
}], [{
  line: "19", dest: "Market Street", when: Date.parse("2026-12-21T19:38:00Z"), s: 1
}], 6, "SF");
assert(displayNames.fitsName(longAlias[0].dest, fitOptions), "a long alias is fitted within both caps");
assert(/Market.*Polk/i.test(longAlias[0].dest), "fit both street names before falling back to a less descriptive alias");
assert.strictEqual(displayNames.fitName("Powell Street", { width: 188, bold: true, maxBytes: 24 }),
  "Powell Street", "a full stop name remains intact when it fits");
assert.strictEqual(displayNames.fitName("A very long unabbreviatable terminal description", {
  width: 142, bold: false, maxBytes: 24, aliases: ["Terminal"]
}), "Terminal", "a complete shorter alias wins when the original cannot fit");

var abbreviatedAlias = schedules.supplementArrivals([{
  line: "19", dest: "Beach Street & Polk Street",
  when: Date.parse("2026-12-21T18:50:30Z"), scheduledWhen: aimed
}], [{ line: "19", dest: "Beach Street", when: firstScheduled, s: 1 }], 6, "SF");
assert.strictEqual(abbreviatedAlias[0].dest, "Beach St & Polk St", "street abbreviations preserve the richer alias before using a shorter name");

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
