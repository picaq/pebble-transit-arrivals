var KEY = "journey.arrived.v1";
var DWELL_MS = 7 * 60000;

function arrivalTime(req, identity, now) {
  try {
    var record = JSON.parse(localStorage.getItem(KEY) || "null");
    if (record && record.identity === identity && record.session === req.session && record.at > 0 && record.at <= now) return record.at;
  } catch (_) {}
  return 0;
}

function update(req, now, destinationArrived, gpsUsable, outsideRoute, identity) {
  if (!req.track || req.pick || req.d === undefined || !identity) return { done: false };
  var arrivedAt = arrivalTime(req, identity, now);
  if (!arrivedAt && destinationArrived && gpsUsable) {
    arrivedAt = now;
    try { localStorage.setItem(KEY, JSON.stringify({ identity: identity, at: arrivedAt, session: req.session })); } catch (_) {}
  }
  return { done: !!(arrivedAt && now - arrivedAt >= DWELL_MS && gpsUsable && outsideRoute) };
}

module.exports = { update: update, arrivalTime: arrivalTime };
