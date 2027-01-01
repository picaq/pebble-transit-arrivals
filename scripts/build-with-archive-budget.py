#!/usr/bin/env python3
"""Preserve the current package, build, then enforce the known-good archive size."""

import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
REPORT = ROOT / "scripts/archive-memory-report.py"
MAX_BYTES = "40175"


def run(command):
    return subprocess.run(command, cwd=ROOT).returncode


def main():
    # Keep the last candidate available even if pebble build replaces build/.
    if (ROOT / "build/mods/emery/mc.xsa").is_file():
        result = run([sys.executable, str(REPORT), "--preserve"])
        if result:
            return result

    result = run(["pebble", "build"] + sys.argv[1:])
    if result:
        return result

    # Preserve the newly built candidate too, even if it exceeds the budget.
    return run([sys.executable, str(REPORT), "--preserve", "--max-bytes", MAX_BYTES])


if __name__ == "__main__":
    raise SystemExit(main())
