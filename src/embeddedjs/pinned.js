/*
 * pinned.js — the one thing this watch app stores on the watch.
 *
 * Everything else lives on the phone on purpose: watch storage costs watch
 * heap and watch code costs watch heap, and this module's compiled bytecode
 * loads into the same 32 KB XS arena as the runtime heap (playbook §B). It
 * earns its bytes by covering the one case the phone cannot: a dead phone
 * battery, or Bluetooth off, where pkjs is not merely slow but absent. In
 * that state the phone's own caches are unreachable, so a stop pinned before
 * the phone died has to be readable from here or from nowhere.
 *
 * What makes it worth so little code: arrival times are ABSOLUTE. We store
 * each due time as an epoch millisecond and main.js's existing tickArrivals()
 * derives the displayed minute from (whenMs - now) on every clock tick. The
 * countdown therefore needs no network, no phone, and no refresh — only
 * arithmetic that already exists.
 *
 * Read exactly once, at boot, when the arena is emptiest and a parse is at
 * its cheapest. Written exactly once, on the pin gesture. NEVER from draw().
 */

const KEY = "pin.v1";
// Six is what the arrivals screen can show without scrolling plus a little
// slack for ones that age out while the watch is in a drawer. Every entry is
// a string pair plus a number, so the whole blob stays near 300 B — an order
// of magnitude under the rows payload that main.js documents as needing
// 1.2–1.6 KB of free chunk to parse.
const MAX_ARRIVALS = 6;

// Short keys and positional arrays rather than named fields, for the same
// reason the wire format uses them: this string is parsed on a 32 KB arena.
//   { s: [agency, code, name, fav], t: fetchedAtMs, l: pinnedLine|0,
//     a: [[line, dest, whenMs, colorCode, trainNumber, scheduledWhenMs, scheduleOnly, scheduledClock], …] }
export function savePin(stop, arrivals, arrivalsAt, line) {
  const a = [];
  for (let i = 0; i < arrivals.length && a.length < MAX_ARRIVALS; i++) {
    const x = arrivals[i];
    if (x.k || x.t || x.q !== undefined || x.s || x.h || x.u) {
      const row = [x.line, x.dest, x.whenMs, x.k || 0, x.t || 0, x.q || 0, x.s ? 1 : 0, x.h || 0];
      if (x.u) row.push(x.u);
      a.push(row);
    } else {
      a.push([x.line, x.dest, x.whenMs]);
    }
  }
  try {
    localStorage.setItem(KEY, JSON.stringify({
      // fav rides along so a reopened screen shows the right Select hint
      // instead of offering to favorite a stop that already is one.
      s: [stop.agency, stop.code, stop.name, stop.fav ? 1 : 0],
      t: arrivalsAt,
      l: line || 0,
      a: a
    }));
  } catch (e) {
    // Nothing to do and nothing worth failing the exit over: without this
    // record the app simply opens on the nearby list next time, which is
    // where it opened before this feature existed.
  }
}

// Returns { stop, arrivals, arrivalsAt, line } shaped exactly as main.js's
// state expects, or null. Arrivals already past are NOT filtered here —
// tickArrivals() splices them on the first tick using the same threshold it
// applies to live data, so there is no second rule to keep in step.
export function loadPin() {
  let p;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    p = JSON.parse(raw);
  } catch (e) {
    return null; // corrupt or half-written: treat as no pin
  }
  if (!p || !p.s || !p.a) return null;
  const arrivals = [];
  for (const x of p.a) {
    const a = { line: x[0], dest: x[1], whenMs: x[2], min: 0 };
    if (x[3]) a.k = x[3];
    if (x[4]) a.t = x[4];
    if (x[5]) a.q = x[5];
    if (x[6]) a.s = 1;
    if (x[7]) a.h = x[7];
    if (x[8]) a.u = x[8];
    arrivals.push(a);
  }
  return {
    stop: { agency: p.s[0], code: p.s[1], name: p.s[2], fav: !!p.s[3] },
    arrivals: arrivals,
    arrivalsAt: p.t || 0,
    line: p.l || 0
  };
}

export function clearPin() {
  try {
    localStorage.removeItem(KEY);
  } catch (e) {
    // A failed removal just means the next boot opens on a stop you left.
  }
}

/* --------------------------------------------------- the last stop list */

// The rows only ever existed on the phone, so with Bluetooth off the list came
// back EMPTY — the app remembered the stop you pinned and nothing else, which
// made "works when the phone is dead" true of one screen and false of the one
// you land on. The phone's own remembered-location fallback cannot help here:
// it lives on the phone, and with the link down the phone is not reachable at
// all. It rescues GPS being off, not the link being down.
//
// So the watch keeps its own copy. Distances and subtitles are frozen at the
// moment they were computed, which is exactly why the age is shown rather than
// hidden — this is the list as it was, not the list as it is.
const ROWS_KEY = "rows.v1";
// Deliberately below the phone's 14-row page. Every row is two strings, and
// this whole blob is stringified and parsed on a 32 KB arena that a rows
// response already needs 1.2–1.6 KB of free chunk to parse. Eight rows is
// more than a screenful and keeps the blob near 700 B. Raise it only against
// the §F instrumentation on hardware.
const ROWS_MAX = 8;

// Positional arrays, same reasoning as the pinned record: this string is
// parsed on the tiny arena.
//   { t: savedAtMs, r: [[agency, code, name, sub, fav, dim], …] }
export function saveRows(rows) {
  const r = [];
  for (let i = 0; i < rows.length && r.length < ROWS_MAX; i++) {
    const x = rows[i];
    r.push([x.agency, x.code, x.name, x.sub, x.fav ? 1 : 0, x.dim ? 1 : 0, x.block ? 1 : 0, x.displayAgency || 0]);
  }
  if (!r.length) return;
  try {
    localStorage.setItem(ROWS_KEY, JSON.stringify({ t: Date.now(), r: r }));
  } catch (e) {
    // Nothing to do: the app simply opens on an empty list next time, which is
    // where it was before this existed.
  }
}

// Returns { rows, ageMin } shaped as setRowsFromResponse leaves them, or null.
export function loadRows() {
  let p;
  try {
    const raw = localStorage.getItem(ROWS_KEY);
    if (!raw) return null;
    p = JSON.parse(raw);
  } catch (e) {
    return null;
  }
  if (!p || !p.r || !p.r.length) return null;
  // Rebuilt in the PHONE'S WIRE SHAPE, not the display shape, so the restored
  // list goes through setRowsFromResponse() exactly as a live response does —
  // which is what keeps the pagination cursor, the retention trim and the
  // fitted-text lifecycle in one place instead of two that can drift.
  const rows = [];
  for (const x of p.r) {
    const r = { a: x[0], c: x[1], n: x[2], s: x[3] };
    if (x[4]) r.f = 1;
    if (x[5]) r.m = 1;
    if (x[6]) r.b = 1;
    if (x[7]) r.d = x[7];
    rows.push(r);
  }
  return {
    rows: rows,
    ageMin: Math.max(0, Math.round((Date.now() - (p.t || 0)) / 60000))
  };
}
