#!/usr/bin/env python3
"""Summarize XS instrumentation samples and startup errors in a Pebble log."""

import argparse
import re
import sys
from pathlib import Path


INSTRUMENTS = re.compile(r"\binstruments:\s*([0-9, ]+)", re.IGNORECASE)
FIELDS = {
    "app_free": (6, "native app bytes free"),
    "chunk_used": (7, "chunk used"),
    "chunk_available": (8, "chunk available"),
    "slot_used": (9, "slot used"),
    "slot_available": (10, "slot available"),
    "stack_used": (11, "stack used"),
    "stack_available": (12, "stack available"),
    "chunk_free": ((8, 7), "chunk headroom"),
    "slot_free": ((10, 9), "slot headroom"),
    "stack_free": ((12, 11), "stack headroom"),
}
ERROR_PATTERNS = (
    ("app_message_open", re.compile(r"app_message_open failed", re.IGNORECASE)),
    ("archive_mapping", re.compile(r"fxMapArchive failed(?: \(in ArchivePebbleResource\))?", re.IGNORECASE)),
    ("slot_allocation", re.compile(r"Slot allocation: failed in fixed size heap", re.IGNORECASE)),
    ("xs_memory_abort", re.compile(r"(?:fxAbort memory full|Alloy: Fatal Error / memory full)", re.IGNORECASE)),
    ("module_load_exception", re.compile(r"Exception loading main", re.IGNORECASE)),
)


def read_lines(path):
    if str(path) == "-":
        return sys.stdin
    return Path(path).open("r", encoding="utf-8", errors="replace")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log", help="pebble logs capture file, or - for stdin")
    args = parser.parse_args()

    sample_count = 0
    malformed = 0
    stats = {key: {"min": None, "max": None, "min_line": None, "max_line": None}
             for key in FIELDS}
    errors = {}

    with read_lines(args.log) as lines:
        for line_number, line in enumerate(lines, 1):
            for category, pattern in ERROR_PATTERNS:
                if pattern.search(line):
                    errors.setdefault(category, (line_number, line.strip()))

            match = INSTRUMENTS.search(line)
            if not match:
                continue
            values = [part.strip() for part in match.group(1).strip().split(",")]
            if len(values) != 19:
                malformed += 1
                continue
            try:
                values = [int(value) for value in values]
            except ValueError:
                malformed += 1
                continue
            sample_count += 1
            for key, (index, _) in FIELDS.items():
                value = values[index[0]] - values[index[1]] if isinstance(index, tuple) else values[index]
                item = stats[key]
                if item["min"] is None or value < item["min"]:
                    item["min"] = value
                    item["min_line"] = line_number
                if item["max"] is None or value > item["max"]:
                    item["max"] = value
                    item["max_line"] = line_number

    print(f"Instrumentation samples: {sample_count}")
    if malformed:
        print(f"Malformed instrumentation lines skipped: {malformed}")
    if sample_count:
        print("Observed sample ranges (bytes; line numbers refer to input):")
        for key, (_, label) in FIELDS.items():
            item = stats[key]
            print(f"  {label}: min {item['min']:,} (line {item['min_line']}), "
                  f"max {item['max']:,} (line {item['max_line']})")
    else:
        print("No valid 19-column instruments samples found.")

    print("Startup/runtime error markers:")
    if errors:
        for category, (line_number, line) in errors.items():
            print(f"  {category}: line {line_number}: {line}")
    else:
        print("  none of the documented markers found")
    print("These are observed samples and log markers, not allocation high-water "
          "marks or a safety verdict.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
