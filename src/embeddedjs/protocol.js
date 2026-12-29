/*
 * protocol.js — watch side of the watch<->phone request/response protocol.
 *
 * All network traffic (511 API calls) happens on the PHONE in src/pkjs/.
 * The watch only ever sends a small JSON request and receives a small JSON
 * response over AppMessage. This keeps watch RAM usage tiny and keeps the
 * API key off the watch entirely.
 *
 * Wire format (see also src/pkjs/index.js — the two must stay in sync):
 *   watch -> phone : { Request:  "<json string>" }
 *   phone -> watch : { Response: "<json string>" }
 *
 * Request JSON:
 *   { id, cmd: "nearby",   mig?, fresh?, more?, off?, page? }
 *                          // the PHONE owns favorites and takes the location
 *                          // fix itself; mig is a one-time migration payload
 *                          // (the watch's legacy favorites.v1 JSON string),
 *                          // sent until a rows response succeeds, then
 *                          // deleted. fresh=1 bypasses the phone's instant
 *                          // stale reply (the revalidation follow-up).
 *   { id, cmd: "map", a, c?, l?, dest?, t?, at?, scheduledAt?, o?, k? }
 *   { id, cmd: "agencies", a?, w? }  // read settings or set one agency to 0/1
 *   { id, cmd: "arrivals", agency, stop, lim? }  // lim = how many arrivals to
 *                          // return (watch "load more"; phone caps it)
 *   { id, cmd: "fav",      a, c, n, w }  // set favorite (agency/code/name);
 *                          // w=1 favorite, w=0 unfavorite. The state asked
 *                          // FOR, not a flip — the phone applies it
 *                          // idempotently so a stale `f` flag on the watch
 *                          // cannot silently unstar a stop.
 *   { id, cmd: "pin",      a, c, n, l? }  or  { id, cmd: "pin", clear: 1 }
 *                          // Tell the phone which stop the watch has pinned,
 *                          // so it keeps that stop's arrivals cached in
 *                          // preference to others. l = a single route name
 *                          // when one was highlighted, absent for every route
 *                          // at the stop; clear:1 forgets it. Fire and forget
 *                          // — the watch keeps its own record and does not
 *                          // depend on the answer.
 * Response JSON:
 *   { id, type: "rows",     rows: [{ a, c, n, s, f?, m?, b?, d? }], stale?, fix? }
 *                           // One pre-merged, pre-sorted, display-ready list:
 *                           // favorites (nearest first) then nearby stops.
 *                           // a=agency, c=code, n=name (truncated),
 *                           // s=subtitle string ("SF · 320 m · no arrivals"),
 *                           // f=1 favorite, m=1 dimmed. The watch only fits
 *                           // text to the screen — all formatting/merging
 *                           // happens on the phone to keep watch code (and
 *                           // therefore watch heap — playbook §B) small.
 *                           // stale=1 marks the instant cached list — the
 *                           // watch shows it, then sends one fresh:1 request.
 *                           // fix=N means these distances were measured from
 *                           // a REMEMBERED location fix N minutes old (GPS
 *                           // was off or refused); absent for a live fix.
 *   { id, type: "map", a, title, grid? or rows?, start?, total?, selected?, footer? }
 *   { id, type: "agencies", agencies: [[code, name, enabled], ...] }
 *   { id, type: "arrivals", arrivals: [{ line, dest, min, k?, s?, t?, q?, h? }], asof }
 *                           // asof = epoch ms these predictions were FETCHED,
 *                           // which is not when they arrive: a phone-side
 *                           // cache hit, or a fallback served after a network
 *                           // failure, hands back an older stamp. The watch
 *                           // anchors every whenMs to it (prepareArrivals),
 *                           // so a stale list keeps counting down toward the
 *                           // real due time instead of restarting the clock.
 *                           // k = optional display-color code for lines with
 *                           // a canonical color (BART's color-named lines
 *                           // keep their full name and send k="g".."b");
 *                           // the watch maps it to its palette
 *                           // (LINE_COLOR_CODES, main.js). s=1 marks a
 *                           // schedule-based minute for gray rendering;
 *                           // t is a Caltrain train number; h is its scheduled stop clock time; q is the epoch
 *                           // millisecond for a schedule minute more than
 *                           // two minutes from the live estimate.
 *   { id, type: "fav",      fav: 1|0 } // state after the toggle
 *   { id, type: "pin",      pinned: 1|0 } // 0 = nothing left to count down
 *   { id, type: "error",    message }
 *
 * Keep payloads SMALL (< ~1 KB). The phone side truncates names and caps
 * list lengths for this reason. If you ever need bigger payloads, add a
 * chunking layer (seq/total fields) rather than raising the caps.
 *
 * Requests are SERIALIZED: exactly one on the wire at a time; the rest wait
 * in the queue (see flushQueue). Concurrent cycles pin live memory and have
 * crashed the watch (playbook §B, twelfth recurrence).
 */

import Message from "pebble/message";
import Timer from "timer";

let nextId = 1;
let writable = false;
let inFlight = false;        // a request has been written and awaits its response
const pending = new Map();   // id -> { resolve, reject, timer, sent }
const queue = [];            // {id, payload} awaiting the channel AND their turn

const REQUEST_TIMEOUT_MS = 15000;

// Hard ceiling on simultaneous in-flight requests. Every pending request
// pins real memory (handlers, timer, queued payload, and eventually a ~1 KB
// response being parsed) until its round trip ends — stacking them crashed
// the watch with "memory full" when a refresh button was hammered. Callers
// should keep their own in-flight guards (see fetchArrivals in main.js);
// this cap is the backstop that makes the mistake survivable.
const MAX_PENDING = 6;

const message = new Message({
  input: 3072,
  output: 1024,
  keys: ["Request", "Response", "SettingsChanged"],
  onReadable() {
    const msg = this.read();
    const raw = msg.get("Response");
    if (raw !== undefined) {
      handleResponse(raw);
    }
    const settingsChanged = msg.get("SettingsChanged");
    if (settingsChanged !== undefined && protocol.onSettingsChanged) {
      protocol.onSettingsChanged();
    }
  },
  onWritable() {
    writable = true;
    flushQueue();
  },
  onSuspend() {
    writable = false;
  }
});

function handleResponse(raw) {
  // Last-moment release hook: give main.js one synchronous callback BEFORE
  // the parse spike (a rows parse needs >1.6 KB of chunk and must land
  // beside released data — playbook §B, ninth recurrence). Requests are
  // serialized, so main.js knows exactly which cycle this response answers
  // without parsing it. Nothing can draw between this call and the promise
  // handler (jobs run before the event loop turns), so the framebuffer
  // keeps showing whatever the hook releases. The raw (unparsed) string is
  // passed so the hook can cheaply peek at the response *type* — the arrivals
  // screen keeps its rows on an error/timeout (offline countdown) and only
  // releases them for a real data response about to be parsed (see main.js).
  if (protocol.onBeforeParse) protocol.onBeforeParse(raw);
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    return; // bad JSON from the phone (watch console.log never surfaces anyway)
  }
  const entry = pending.get(data.id);
  if (!entry) {
    // Unsolicited or late response — its timeout already released the
    // channel (see below); nothing to do.
    return;
  }
  pending.delete(data.id);
  if (entry.timer) Timer.clear(entry.timer);
  if (entry.sent) inFlight = false; // this cycle is done — the wire is free
  if (data.type === "error") {
    entry.reject(new Error(data.message || "unknown error"));
  } else {
    entry.resolve(data);
  }
  flushQueue(); // send the next queued request, if any
}

// STRICTLY ONE request on the wire at a time (playbook §B, twelfth
// recurrence): each in-flight cycle pins live memory — promise handlers,
// timeout timer, payload, then the response string and its parse — and
// different request types (nearby/arrivals/fav) have separate caller-side
// guards, so a fast user could still overlap three cycles inside the boot
// second and abort the VM. Serializing here converts that pileup into a few
// hundred ms of queueing latency. Do not "optimize" this back to concurrent
// writes.
function flushQueue() {
  while (writable && !inFlight && queue.length) {
    const next = queue.shift();
    const entry = pending.get(next.id);
    if (!entry) continue; // timed out while queued — don't waste the wire
    try {
      message.write(new Map([["Request", next.payload]]));
      entry.sent = true;
      inFlight = true;
    } catch (e) {
      // Channel got busy again; put it back and wait for next onWritable.
      queue.unshift(next);
      break;
    }
  }
}

function request(body) {
  if (pending.size >= MAX_PENDING) {
    return Promise.reject(new Error("busy"));
  }
  return new Promise((resolve, reject) => {
    const id = nextId++;
    body.id = id;
    const payload = JSON.stringify(body);

    const timer = Timer.set(() => {
      const entry = pending.get(id);
      pending.delete(id);
      // If it was on the wire, the wire is free again (a late response is
      // ignored by handleResponse); if it was still queued, flushQueue
      // drops it when its turn comes.
      if (entry && entry.sent) inFlight = false;
      reject(new Error("timed out"));
      flushQueue();
    }, REQUEST_TIMEOUT_MS);

    pending.set(id, { resolve, reject, timer, sent: false });
    queue.push({ id: id, payload: payload });
    flushQueue();
  });
}

// "Fire and forget" is a lie unless somebody handles the rejection. Both pin
// requests are sent for the phone's benefit only — the watch's own record is
// the authoritative copy — so no caller wants the answer, and every caller
// therefore dropped the promise on the floor. That is fine while the phone
// answers, and fatal when it does not: a pin sent with the link down rejects
// ("timed out" after REQUEST_TIMEOUT_MS, or "busy" immediately at
// MAX_PENDING), and an unhandled rejection is an uncaught error in XS.
//
// Handled at the source rather than at each call site: the contract these two
// functions advertise IS fire-and-forget, so the transport owes the caller a
// call that cannot throw at them later. They return nothing, which makes that
// contract impossible to misread. Anything whose answer matters keeps
// returning its promise and keeps catching (nearbyStops, arrivals, setFav).
function swallow(p) {
  p.catch(() => {});
}

export const protocol = {
  /** Optional hook: set to a function to be told when phone settings changed. */
  onSettingsChanged: null,

  /**
   * Optional hook: called synchronously just before a response is parsed,
   * so the caller can release retained display data ahead of the parse
   * spike (see handleResponse). Receives the raw (unparsed) response string
   * so the caller can peek at the response type without paying for a full
   * parse — used to release the arrivals list only for real data and keep it
   * on an error/timeout for the offline countdown.
   */
  onBeforeParse: null,

  /**
   * Ask the phone for the display-ready stop list (favorites + nearby). The
   * phone owns favorites and takes the location fix itself. (The one-time
   * legacy-favorites migration payload was removed 2026-07-12 — it completed
   * on the only device this app runs on; the phone's `mig` import handler
   * remains.) Resolves to { rows: [...] }.
   */
  nearbyStops(fresh) {
    const body = { cmd: "nearby" };
    if (fresh) body.fresh = 1;   // bypass the phone's instant stale reply
    return request(body);
  },

  transitMap(body) {
    return request(body);
  },

  agencies(code, want) {
    const body = { cmd: "agencies" };
    if (code !== undefined) { body.a = code; body.w = want; }
    return request(body);
  },

  moreStops(off, page) {
    return request({ cmd: "nearby", more: 1, off: off, page: page });
  },

  /**
   * Ask the phone for live arrivals at one stop. limit raises how many the
   * phone returns (watch "load more"). Resolves to { arrivals: [...] }.
   */
  arrivals(agency, stopCode, limit) {
    const body = { cmd: "arrivals", agency, stop: stopCode };
    if (limit) body.lim = limit;
    return request(body);
  },

  /**
   * Set a stop's favorite state on the phone. `want` is the state we are
   * asking FOR (1 favorite, 0 unfavorite), not a flip: the phone applies it
   * idempotently. A blind toggle trusted the watch's `f` flag, and a stale
   * flag (the phone's rows cache used to serve pre-favorite rows for 3 min
   * after a star) turned the user's "star it again" into a silent unstar.
   * Resolves to { fav: 1|0 } (state after the write).
   */
  setFav(agency, code, name, want) {
    return request({ cmd: "fav", a: agency, c: code, n: name, w: want });
  },

  /**
   * Tell the phone which stop is pinned. `line` narrows it to one route;
   * falsy means every route at the stop.
   *
   * Fire and forget: the watch keeps its own record (pinned.js), which is the
   * copy that survives the phone being unreachable, so nothing waits on this.
   * Returns NOTHING, and the rejection is swallowed here rather than left to
   * the caller — see the note above `swallow`.
   */
  setPin(agency, code, name, line) {
    const body = { cmd: "pin", a: agency, c: code, n: name };
    if (line) body.l = line;
    swallow(request(body));
  },

  /** Tell the phone to forget the pinned stop. Fire and forget, as setPin. */
  clearPin() {
    swallow(request({ cmd: "pin", clear: 1 }));
  }
};

export default protocol;
