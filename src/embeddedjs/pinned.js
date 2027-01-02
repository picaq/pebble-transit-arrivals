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

export function readRecord(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}

export function writeRecord(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
}

// Short keys and positional arrays rather than named fields, for the same
// reason the wire format uses them: this string is parsed on a 32 KB arena.
//   { s: [agency, code, name, fav], t: fetchedAtMs, l: pinnedLine|0, d?: destination,
//     a: [[line, displayDest, whenMs, colorCode, trainNumber, scheduledWhenMs,
//          scheduleOnly, scheduledClock, selectedRoute], …], x?: route identity,
//     r?: full GTFS headsign for route-map lookup }
export function savePin(stop, arrivals, arrivalsAt, line, dest, selected) {
  const a = [];
  let selectedRouteSaved = false;
  for (let i = 0; i < arrivals.length && a.length < MAX_ARRIVALS; i++) {
    const x = arrivals[i];
    const selectedRoute = selected && (selected.t ? x.t === selected.t :
      x.line === line && (!dest || x.dest === dest));
    if (selectedRoute) selectedRouteSaved = true;
    const row = [x.line, x.dest, x.whenMs, x.k || 0, x.t || 0, x.q || 0,
      x.s ? 1 : 0, x.h || 0, x.u || 0, selectedRoute ? 1 : 0];
    while (row.length > 3 && !row[row.length - 1]) row.pop();
    a.push(row);
  }
  if (selected && !selectedRouteSaved) {
    const row = [selected.line, selected.dest, selected.whenMs, selected.k || 0,
      selected.t || 0, selected.q || 0, selected.s ? 1 : 0, selected.h || 0,
      selected.u || 0, 1];
    while (row.length > 3 && !row[row.length - 1]) row.pop();
    if (a.length < MAX_ARRIVALS) a.push(row);
    else a[a.length - 1] = row;
    for (let i = a.length - 1; i > 0 && a[i][2] < a[i - 1][2]; i--) {
      const earlier = a[i - 1];
      a[i - 1] = a[i];
      a[i] = earlier;
    }
  }
  const canonicalDest = dest && selected && selected.x ? selected.x : undefined;
  return writeRecord(KEY, { s: [stop.agency, stop.code, stop.name, stop.fav ? 1 : 0],
    t: arrivalsAt, l: line || 0, d: dest || undefined, x: canonicalDest,
    r: selected && selected.r || undefined, a: a });
}

// Returns { stop, arrivals, arrivalsAt, line, dest } shaped exactly as main.js's
// state expects, or null. Arrivals already past are NOT filtered here —
// tickArrivals() splices them on the first tick using the same threshold it
// applies to live data, so there is no second rule to keep in step.
export function loadPin() {
  const p = readRecord(KEY);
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
    if (x[9]) a.p = 1;
    if (x[9] && p.x) a.x = p.x;
    if (x[9] && p.r) a.r = p.r;
    arrivals.push(a);
  }
  return {
    stop: { agency: p.s[0], code: p.s[1], name: p.s[2], fav: !!p.s[3] },
    arrivals: arrivals,
    arrivalsAt: p.t || 0,
    line: p.l || 0,
    dest: p.d,
    canonicalDest: p.x,
    rawDest: p.r
  };
}

export function clearRecord(key) {
  try {
    localStorage.removeItem(key);
    return true;
  } catch (e) {
    return false;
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
// So the watch keeps its own copy. Distances and route text are frozen at the
// moment they were computed; live waits use an absolute ETA and keep ticking
// from the existing minute clock even when the phone is unavailable.
const ROWS_KEY = "rows.v1";
// Deliberately below the phone's 14-row page. Every row is two strings, and
// this whole blob is stringified and parsed on a 32 KB arena that a rows
// response already needs 1.2–1.6 KB of free chunk to parse. Eight rows is
// more than a screenful and keeps the blob near 800 B with one optional ETA
// second per live row. Raise it only against
// the §F instrumentation on hardware.
const ROWS_MAX = 8;

// Positional arrays, same reasoning as the pinned record: this string is
// parsed on the tiny arena.
//   { t: savedAtMs, r: [[agency, code, name, sub, fav, dim, favBlock, displayAgency, liveEtaSeconds], …] }
export function saveRows(rows) {
  const r = [];
  for (let i = 0; i < rows.length && r.length < ROWS_MAX; i++) {
    const x = rows[i];
    const row = [x.a, x.c, x.n, x.s, x.f ? 1 : 0, x.m ? 1 : 0, x.b ? 1 : 0, x.d || 0];
    if (x.w) row.push(x.w);
    r.push(row);
  }
  if (!r.length) return;
  writeRecord(ROWS_KEY, { t: Date.now(), r: r });
}

// Returns { rows, ageMin } shaped as setRowsFromResponse leaves them, or null.
export function loadRows() {
  const p = readRecord(ROWS_KEY);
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
    if (x[8]) r.w = x[8];
    else if (typeof r.s === "string") r.s = r.s.replace(/ · (?:\d+ min|Now)$/, "");
    rows.push(r);
  }
  return {
    rows: rows,
    ageMin: Math.max(0, Math.round((Date.now() - (p.t || 0)) / 60000))
  };
}
