#!/usr/bin/env python3
"""Report and enforce freshness of checked-in static timetable coverage."""

import json
import sys
from datetime import date, datetime
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
WARN_DAYS = 30


def load_module_data(path):
    source = path.read_text(encoding="utf-8")
    if source.startswith("//"):
        source = source.split("\n", 1)[1]
    prefix = "module.exports = "
    if not source.startswith(prefix):
        raise ValueError(f"{path}: expected a module.exports JSON bundle")
    return json.loads(source[len(prefix):].rstrip().removesuffix(";"))


def parse_date(value):
    return datetime.strptime(value, "%Y%m%d").date()


def bart_ranges(data):
    services = [(int(service[0]), parse_date(service[1]), parse_date(service[2]),
                 service[3]) for service in data["services"]]
    if not services:
        return []

    def has_coverage(day):
        date_key = day.strftime("%Y%m%d")
        applicable = [service for service in services if service[1] <= day <= service[2]
                      or date_key in service[3]]
        if not applicable:
            return False
        active = False
        all_removed = True
        weekday_bit = 1 << day.weekday()
        for mask, _start, _end, exceptions in applicable:
            exception = exceptions.get(date_key)
            if exception == 1 or (exception is None and mask & weekday_bit):
                active = True
            if exception != 2:
                all_removed = False
        # A date explicitly removed from every applicable service is a
        # supported no-service day, not a hole in the downloaded feed.
        return active or all_removed

    exceptional_dates = [parse_date(key) for service in services for key in service[3]]
    first = min([service[1] for service in services] + exceptional_dates)
    last = max([service[2] for service in services] + exceptional_dates)
    intervals = []
    day = first
    while day <= last:
        if has_coverage(day):
            if intervals and day.toordinal() == intervals[-1][1].toordinal() + 1:
                intervals[-1] = (intervals[-1][0], day)
            else:
                intervals.append((day, day))
        day = date.fromordinal(day.toordinal() + 1)
    return intervals


def report(name, intervals, today):
    start, end = intervals[0][0], intervals[-1][1]
    current = next(((first, last) for first, last in intervals
                    if first <= today <= last), None)
    if current is None and today < start:
        message = (f"{name}: current date {today.isoformat()} is before supported "
                   f"coverage starting {start.isoformat()}")
        print(f"ERROR: {message}", file=sys.stderr)
        return "MISSING"
    if current is None and today > end:
        message = (f"{name}: current date {today.isoformat()} is after supported "
                   f"coverage ending {end.isoformat()}")
        print(f"ERROR: {message}", file=sys.stderr)
        return "EXPIRED"
    if current is None:
        after = next(first for first, _last in intervals if first > today)
        before = next(last for _first, last in reversed(intervals) if last < today)
        message = (f"{name}: current date {today.isoformat()} is in an unsupported "
                   f"gap between {before.isoformat()} and {after.isoformat()}")
        print(f"ERROR: {message}", file=sys.stderr)
        return "MISSING"
    _current_start, current_end = current
    days = (current_end - today).days
    if days < 0:
        state = "EXPIRED"
    elif days <= WARN_DAYS:
        state = "WARNING"
    else:
        state = "OK"
    message = (f"{name}: current coverage interval {current[0].isoformat()} through "
               f"{current_end.isoformat()} "
               f"({days} days remaining)")
    print(f"{state}: {message}")
    if state == "WARNING":
        print(f"::warning title=Schedule coverage::{message}")
    return state


def main():
    today = date.today()
    schedules = load_module_data(ROOT / "src/pkjs/transitScheduleData.js")
    bart = load_module_data(ROOT / "src/pkjs/bartJourneyData.js")
    entries = [
        ("Caltrain (CT)", parse_date(schedules["feedStart"]),
         parse_date(schedules["feedEnd"])),
        ("SamTrans 251 (SM)", parse_date(schedules["samtrans251"]["feedStart"]),
         parse_date(schedules["samtrans251"]["feedEnd"])),
    ]
    for agency in ("SF", "AC", "GG", "SM", "SB"):
        feed = load_module_data(ROOT / f"src/pkjs/transitBundledScheduleData{agency}.js")
        entries.append((f"Bundled stop schedules ({agency})",
                        parse_date(feed["start"]), parse_date(feed["end"])))
    intervals = bart_ranges(bart)
    if not intervals:
        raise ValueError("BART bundle has no service calendar ranges")
    print("BART supported service-calendar intervals: " + ", ".join(
        f"{start.isoformat()}..{end.isoformat()}" for start, end in intervals))
    states = [report(name, [(start, end)], today) for name, start, end in entries]
    states.append(report("BART journey data (BA)", intervals, today))
    if "EXPIRED" in states or "MISSING" in states:
        return 1
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (KeyError, OSError, ValueError, json.JSONDecodeError) as error:
        print(f"ERROR: schedule coverage could not be read: {error}", file=sys.stderr)
        sys.exit(2)
