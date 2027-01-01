#!/usr/bin/env python3
"""Report and optionally preserve the built Pebble watch archive.

The archive budget is advisory by default. Use --max-bytes to opt into a
failing threshold, for example when comparing a candidate to a known build.
"""

import argparse
import hashlib
import json
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
DEFAULT_ARCHIVE = ROOT / "build/mods/emery/mc.xsa"
DEFAULT_PACKAGE = ROOT / "build/pebble-transit-arrivals.pbw"
KNOWN_GOOD_BYTES = 40175
ASPIRATIONAL_BYTES = 39000
DEFAULT_HISTORY = ROOT / ".archive-history"


def describe(path):
    if not path.is_file():
        return None
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    return {"path": str(path), "bytes": path.stat().st_size, "sha256": digest}


def inspect_xsa(path):
    data = path.read_bytes()
    if len(data) < 8 or data[4:8] != b"XS_A":
        raise ValueError(f"not an XS archive: {path}")
    declared = int.from_bytes(data[:4], "big")
    if declared != len(data):
        raise ValueError(f"archive length header says {declared}, found {len(data)}")

    sections = {}
    offset = 8
    while offset + 8 <= len(data):
        section_size = int.from_bytes(data[offset:offset + 4], "big")
        tag = data[offset + 4:offset + 8].decode("ascii", "replace")
        if section_size < 8 or offset + section_size > len(data):
            raise ValueError(f"invalid {tag} section at byte {offset}")
        sections[tag] = {
            "section_bytes": section_size,
            "content_bytes": section_size - 8,
        }
        if tag == "SYMB" and section_size >= 10:
            # XS stores the symbol count as a little-endian 16-bit field at
            # the start of the SYMB content, before the symbol-name table.
            sections[tag]["symbol_count"] = int.from_bytes(
                data[offset + 8:offset + 10], "little")
        offset += section_size
    if offset != len(data):
        raise ValueError(f"unparsed trailing archive bytes at {offset}")
    return sections


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, default=DEFAULT_ARCHIVE,
                        help="path to the compiled mc.xsa archive")
    parser.add_argument("--package", type=Path, default=DEFAULT_PACKAGE,
                        help="path to the packaged .pbw")
    parser.add_argument("--max-bytes", type=int,
                        help="optional hard limit for mc.xsa; exits nonzero above it")
    parser.add_argument("--preserve", action="store_true",
                        help="copy available artifacts and a JSON report to .archive-history/")
    args = parser.parse_args()

    archive = describe(args.archive)
    package = describe(args.package)
    if archive is None:
        print(f"archive not found: {args.archive}", file=sys.stderr)
        return 2

    try:
        sections = inspect_xsa(args.archive)
    except ValueError as error:
        print(error, file=sys.stderr)
        return 2
    size = archive["bytes"]
    delta = size - KNOWN_GOOD_BYTES
    report = {
        "created_utc": datetime.now(timezone.utc).isoformat(),
        "archive": archive,
        "xsa_sections": sections,
        "package": package,
        "budgets": {
            "aspirational_bytes": ASPIRATIONAL_BYTES,
            "known_good_bytes": KNOWN_GOOD_BYTES,
            "known_good_delta_bytes": delta,
            "enforced_max_bytes": args.max_bytes,
        },
    }

    print(f"Watch archive (mc.xsa): {size:,} B")
    print(f"Aspirational target:    {ASPIRATIONAL_BYTES:,} B ({size - ASPIRATIONAL_BYTES:+,} B)")
    print(f"Known-good reference:   {KNOWN_GOOD_BYTES:,} B ({delta:+,} B)")
    print(f"SHA-256:                {archive['sha256']}")
    for tag in ("SYMB", "MAPS"):
        section = sections.get(tag)
        if section:
            detail = f"{tag} section:             {section['section_bytes']:,} B"
            if tag == "SYMB" and "symbol_count" in section:
                detail += f" ({section['symbol_count']} symbols)"
            print(detail)
    if package:
        print(f"PBW package:            {package['bytes']:,} B")
    else:
        print(f"PBW package:            not found ({args.package})")
    if args.max_bytes is None:
        print("Budget status:          advisory only; build is not blocked")
    else:
        print(f"Enforced maximum:       {args.max_bytes:,} B (explicit option)")

    if args.preserve:
        history = DEFAULT_HISTORY
        history.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        snapshot = history / f"{stamp}-{size}B"
        suffix = 1
        while snapshot.exists():
            snapshot = history / f"{stamp}-{size}B-{suffix}"
            suffix += 1
        snapshot.mkdir()
        shutil.copy2(args.archive, snapshot / "mc.xsa")
        if package:
            shutil.copy2(args.package, snapshot / args.package.name)
        report_path = snapshot / "report.json"
        report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(f"Preserved artifacts:    {snapshot.relative_to(ROOT)}")

    if args.max_bytes is not None and size > args.max_bytes:
        print(f"FAIL: archive exceeds explicit --max-bytes {args.max_bytes:,}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
