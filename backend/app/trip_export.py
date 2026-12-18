"""Trip export helpers (plain text and RFC 5545 iCalendar .ics)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import re

SHANGHAI = timezone(timedelta(hours=8))


def _escape_ics(value: str) -> str:
    text = str(value or '')
    text = text.replace('\r\n', '\n').replace('\r', '\n')
    text = text.replace('\\', '\\\\').replace(';', '\\;').replace(',', '\\,')
    return text.replace('\n', '\\n')


def _fold_ics_line(line: str, limit: int = 75) -> str:
    """Fold a single content line to <= 75 UTF-8 octets without splitting characters."""
    if len(line.encode('utf-8')) <= limit:
        return line
    parts: list[str] = []
    current = ''
    current_bytes = 0
    max_bytes = limit
    for ch in line:
        ch_bytes = len(ch.encode('utf-8'))
        if current and current_bytes + ch_bytes > max_bytes:
            parts.append(current)
            current = ' ' + ch
            current_bytes = 1 + ch_bytes
            max_bytes = limit
        else:
            current += ch
            current_bytes += ch_bytes
    if current:
        parts.append(current)
    return '\r\n'.join(parts)


def _format_local(iso_str: str) -> str:
    dt = datetime.fromisoformat(iso_str.replace('Z', '+00:00')).astimezone(SHANGHAI)
    return dt.strftime('%Y%m%dT%H%M%S')


def _format_utc(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime('%Y%m%dT%H%M%SZ')


def _safe_uid(trip_id: str, stop_id: str) -> str:
    raw = f'{trip_id}-{stop_id}'
    cleaned = re.sub(r'[^A-Za-z0-9._-]', '-', raw)
    return f'{cleaned}@suixing-travel'


def export_trip_ics(trip: dict, day_date: str | None = None, now: datetime | None = None) -> str:
    """Render a trip (or a single day) as RFC 5545 iCalendar text."""
    dtstamp = _format_utc(now or datetime.now(timezone.utc))
    lines = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Suixing Travel//Itinerary Planner//ZH',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        f"X-WR-CALNAME:{_escape_ics(trip.get('title') or '随行智旅')}",
        'X-WR-TIMEZONE:Asia/Shanghai',
        'BEGIN:VTIMEZONE',
        'TZID:Asia/Shanghai',
        'BEGIN:STANDARD',
        'DTSTART:19700101T000000',
        'TZOFFSETFROM:+0800',
        'TZOFFSETTO:+0800',
        'TZNAME:CST',
        'END:STANDARD',
        'END:VTIMEZONE',
    ]

    is_demo = trip.get('dataMode') == 'DEMO'
    days = trip.get('days', [])
    if day_date is not None:
        days = [d for d in days if d.get('date') == day_date]

    for day in days:
        stops = sorted(day.get('stops', []), key=lambda s: s.get('order', 0))
        for stop in stops:
            if stop.get('status') == 'SKIPPED':
                continue
            start_raw = stop.get('plannedStartAt')
            end_raw = stop.get('plannedEndAt')
            if not start_raw or not end_raw:
                continue
            place = stop.get('place') or {}
            place_name = (place.get('name') or '').strip()
            address = (place.get('address') or '').strip()
            location_parts = [part for part in (place_name, address) if part]
            location = ' · '.join(dict.fromkeys(location_parts))

            desc_lines = []
            if is_demo:
                desc_lines.append('【虚构演示数据，不用于真实导航或票务】')
            desc_lines.append(f"行程：{trip.get('title', '')}（{trip.get('city', '')}）")
            flags = []
            if stop.get('timeLocked'):
                flags.append('时间锁定')
            if stop.get('mustKeep'):
                flags.append('必须保留')
            if flags:
                desc_lines.append('约束：' + '、'.join(flags))
            if stop.get('arrivalDeadline'):
                deadline_dt = datetime.fromisoformat(stop['arrivalDeadline'].replace('Z', '+00:00')).astimezone(SHANGHAI)
                desc_lines.append(f"最晚到达：{deadline_dt.strftime('%Y-%m-%d %H:%M')}")
            notes = (stop.get('notes') or '').strip()
            if notes:
                desc_lines.append(notes)

            lines.append('BEGIN:VEVENT')
            lines.append(f"UID:{_safe_uid(trip.get('id', 'trip'), stop.get('id', 'stop'))}")
            lines.append(f'DTSTAMP:{dtstamp}')
            lines.append(f'DTSTART;TZID=Asia/Shanghai:{_format_local(start_raw)}')
            lines.append(f'DTEND;TZID=Asia/Shanghai:{_format_local(end_raw)}')
            lines.append(f"SUMMARY:{_escape_ics(stop.get('title') or place_name or '行程节点')}")
            if location:
                lines.append(f'LOCATION:{_escape_ics(location)}')
            if desc_lines:
                lines.append(f"DESCRIPTION:{_escape_ics(chr(10).join(desc_lines))}")
            lat, lon = place.get('lat'), place.get('lon')
            if isinstance(lat, (int, float)) and isinstance(lon, (int, float)):
                lines.append(f'GEO:{lat};{lon}')
            lines.append('END:VEVENT')

    lines.append('END:VCALENDAR')
    return '\r\n'.join(_fold_ics_line(line) for line in lines) + '\r\n'
