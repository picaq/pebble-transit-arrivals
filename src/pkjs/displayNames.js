// Phone-side text fitting using advances from the supplied Renaissance
// Gothic 14 regular / Gothic 18 bold font metrics. The pixel values are the
// count of dashes on each font's glyph record (no artwork is used here).

var REGULAR_WIDTHS = [
  3,3,5,7,7,11,8,3,5,5,7,7,3,5,3,6,6,6,6,6,6,6,6,6,6,6,3,3,6,7,6,5,
  10,7,7,7,7,6,5,7,7,3,4,6,5,9,7,7,7,7,7,7,5,7,7,11,7,7,6,4,6,4,7,6,
  5,6,6,6,6,6,4,6,6,3,3,6,3,9,6,6,6,6,4,6,4,6,7,9,6,7,5,4,3,4,7
];
var BOLD_WIDTHS = [
  4,4,7,9,9,14,10,4,6,6,8,10,4,7,4,8,8,8,8,8,8,8,8,8,8,8,4,4,8,10,8,8,
  12,9,9,9,9,8,8,9,9,4,7,8,8,12,9,9,9,9,9,9,8,9,9,12,9,10,8,5,8,5,8,9,
  6,8,8,8,8,8,6,8,8,4,9,7,4,12,8,8,8,8,6,7,6,8,8,12,8,8,7,6,4,6,7
];

var STREET_TYPES = [
  "Street", "Avenue", "Boulevard", "Road", "Drive", "Court", "Place",
  "Terrace", "Lane", "Highway", "Square", "Circle", "Parkway", "Station"
];
var STREET_ABBREV = {
  street: "St", avenue: "Ave", boulevard: "Blvd", road: "Rd", drive: "Dr",
  court: "Ct", place: "Pl", terrace: "Ter", lane: "Ln", highway: "Hwy",
  square: "Sq", circle: "Cir", parkway: "Pkwy", station: "Sta"
};
var SUFFIX_RE = new RegExp("\\s+(?:" + STREET_TYPES.concat([
  "St", "Ave", "Blvd", "Rd", "Dr", "Ct", "Pl", "Ter", "Ln", "Hwy", "Sq", "Cir", "Pkwy", "Sta"
]).join("|") + ")$", "i");

function byteLength(value) {
  var text = String(value == null ? "" : value);
  var bytes = 0;
  for (var i = 0; i < text.length; i++) {
    var code = text.charCodeAt(i);
    if (code < 0x80) bytes++;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length &&
        text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

function textWidth(value, bold) {
  var text = String(value == null ? "" : value);
  var widths = bold ? BOLD_WIDTHS : REGULAR_WIDTHS;
  var total = 0;
  for (var i = 0; i < text.length; i++) {
    var code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length &&
        text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) i++;
    total += code >= 32 && code <= 126 ? widths[code - 32] :
      (code === 183 ? (bold ? 4 : 3) : (bold ? 9 : 7));
  }
  return total;
}

function fitsName(value, options) {
  options = options || {};
  return (!isFinite(options.width) || textWidth(value, !!options.bold) <= options.width) &&
    (!isFinite(options.maxBytes) || byteLength(value) <= options.maxBytes);
}

function upperLike(original, abbreviated) {
  if (original === original.toUpperCase()) return abbreviated.toUpperCase();
  if (original.charAt(0) === original.charAt(0).toUpperCase()) {
    return abbreviated.charAt(0).toUpperCase() + abbreviated.slice(1).toLowerCase();
  }
  return abbreviated.toLowerCase();
}

function abbreviateStreetTypes(value) {
  return value.replace(/\b(Street|Avenue|Boulevard|Road|Drive|Court|Place|Terrace|Lane|Highway|Square|Circle|Parkway|Station)\b/gi,
    function (word) { return upperLike(word, STREET_ABBREV[word.toLowerCase()]); });
}

function abbreviateQualifiers(value) {
  return value.replace(/\bInternational\b/gi, function (word) { return upperLike(word, "Intl"); })
    .replace(/\bCenter\b/gi, function (word) { return upperLike(word, "Ctr"); })
    .replace(/\bTerminal\b/gi, function (word) { return upperLike(word, "Term"); });
}

function abbreviateCity(value) {
  return value.replace(/\bSan Francisco\b/gi, "SF");
}

function dropIntersectionTypes(value) {
  return value.split(/(\s+(?:&|and)\s+)/i).map(function (part, index) {
    return index % 2 ? (/(?:^|\s)and\s*$/i.test(part) ? " & " : part) : part.replace(SUFFIX_RE, "");
  }).join("").replace(/\s+/g, " ").trim();
}

function fitIntersection(value, options) {
  var match = /\s+(&|and)\s+/i.exec(value);
  if (!match) return "";
  var separator = match[0];
  var left = value.slice(0, match.index).trim();
  var right = value.slice(match.index + separator.length).trim();
  var roomWidth = isFinite(options.width) ? Math.max(0,
    options.width - textWidth(separator, !!options.bold)) : Infinity;
  var roomBytes = isFinite(options.maxBytes) ? Math.max(0,
    options.maxBytes - byteLength(separator)) : Infinity;
  var leftOptions = { width: roomWidth * 0.4, bold: !!options.bold, maxBytes: roomBytes * 0.4 };
  var rightOptions = { width: roomWidth * 0.6, bold: !!options.bold, maxBytes: roomBytes * 0.6 };
  var leftFit = truncate(left, leftOptions);
  var rightFit = truncate(right, rightOptions);
  var result = leftFit + separator + rightFit;
  return fitsName(result, options) ? result : "";
}

function truncate(value, options) {
  var text = String(value).trim();
  if (fitsName(text, options)) return text;
  // Remove whole trailing words first. Only an indivisible long token falls
  // back to code-point-aware clipping, with a small ASCII ellipsis where it fits.
  var words = text.split(/\s+/);
  while (words.length > 1) {
    words.pop();
    var whole = words.join(" ").replace(/[\s&/,.-]+$/, "");
    if (whole && fitsName(whole + "...", options)) return whole + "...";
    if (whole && fitsName(whole, options)) return whole;
  }
  var out = "";
  var ellipsis = "...";
  for (var i = 0; i < text.length;) {
    var code = text.codePointAt ? text.codePointAt(i) : text.charCodeAt(i);
    var chunk = code > 0xffff ? String.fromCharCode(0xd800 + ((code - 0x10000) >> 10),
      0xdc00 + ((code - 0x10000) & 0x3ff)) : text.charAt(i);
    if (!fitsName(out + chunk + ellipsis, options)) break;
    out += chunk;
    i += chunk.length;
  }
  return out ? out + ellipsis : "";
}

function fitName(value, options) {
  options = options || {};
  var primary = String(value == null ? "" : value).trim();
  if (fitsName(primary, options)) return primary;
  var aliases = options.aliases || [];
  if (typeof aliases === "string") aliases = [aliases];
  var sources = [primary];
  for (var i = 0; i < aliases.length; i++) {
    if (aliases[i] != null) sources.push(String(aliases[i]).trim());
  }
  // Preserve the primary identity first: abbreviating street types usually
  // saves bytes without throwing away either street of an intersection.
  var primaryAbbreviated = abbreviateStreetTypes(primary);
  if (primaryAbbreviated !== primary && fitsName(primaryAbbreviated, options)) {
    return primaryAbbreviated;
  }
  var primaryQualified = abbreviateQualifiers(primaryAbbreviated);
  if (primaryQualified !== primaryAbbreviated && fitsName(primaryQualified, options)) {
    return primaryQualified;
  }
  var primaryCity = abbreviateCity(primaryQualified);
  if (primaryCity !== primaryQualified && fitsName(primaryCity, options)) return primaryCity;
  var primaryIntersection = dropIntersectionTypes(primaryAbbreviated);
  if (primaryIntersection !== primaryAbbreviated && fitsName(primaryIntersection, options)) {
    return primaryIntersection;
  }
  var bothSides = fitIntersection(primaryIntersection || primaryAbbreviated, options);
  if (bothSides) return bothSides;
  // Only after preserving both sides of an intersection can an alias replace
  // the richer primary name.
  var best = "";
  var bestLength = -1;
  for (var s = 1; s < sources.length; s++) {
    if (sources[s] && fitsName(sources[s], options) && sources[s].length > bestLength) {
      best = sources[s]; bestLength = sources[s].length;
    }
  }
  if (best) return best;
  var candidates = [primaryAbbreviated, abbreviateQualifiers(primaryAbbreviated)];
  for (var j = 1; j < sources.length; j++) {
    candidates.push(abbreviateStreetTypes(sources[j]));
    candidates.push(abbreviateQualifiers(abbreviateStreetTypes(sources[j])));
  }
  for (var a = 0; a < candidates.length; a++) {
    if (candidates[a] && fitsName(candidates[a], options) && candidates[a].length > bestLength) {
      best = candidates[a]; bestLength = candidates[a].length;
    }
  }
  if (best) return best;
  for (var k = 0; k < candidates.length; k++) {
    var intersection = dropIntersectionTypes(candidates[k]);
    if (intersection && fitsName(intersection, options) && intersection.length > bestLength) {
      best = intersection; bestLength = intersection.length;
    }
  }
  if (best) return best;
  for (var q = 0; q < candidates.length; q++) {
    var splitFit = fitIntersection(dropIntersectionTypes(candidates[q]) || candidates[q], options);
    if (splitFit && splitFit.length > bestLength) { best = splitFit; bestLength = splitFit.length; }
  }
  if (best) return best;
  var fallback = "";
  for (var n = 0; n < candidates.length; n++) {
    var shortened = truncate(candidates[n], options);
    if (shortened.length > fallback.length) fallback = shortened;
  }
  return fallback;
}

module.exports = {
  fitName: fitName,
  fitsName: fitsName,
  textWidth: textWidth,
  byteLength: byteLength
};
