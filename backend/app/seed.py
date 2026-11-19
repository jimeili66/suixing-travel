"""Clearly labelled, deterministic Hangzhou demonstration data; no live facts."""
from datetime import date, timedelta


def _at(day, clock):
    from datetime import datetime, timezone
    return datetime.fromisoformat(f"{day}T{clock}:00+08:00").astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


# Only these fixture locations can produce new MOCK routes. Values and coordinates
# are illustrative, not provider measurements or navigation recommendations.
MOCK_PLACES = {
    "museum": (30.2516, 120.1423),
    "lunch": (30.2430, 120.1540),
    "silk": (30.2310, 120.1490),
    "leifeng": (30.2302, 120.1484),
    "performance": (30.1720, 120.1010),
}
# (minutes, distance meters, walking meters, cost cents), undirected demo matrix.
MOCK_ROUTES = {
    ("museum", "lunch"): (15, 1400, 600, 200),
    ("museum", "silk"): (25, 3200, 500, 200),
    ("museum", "leifeng"): (30, 3900, 600, 200),
    ("museum", "performance"): (60, 11500, 500, 1000),
    ("lunch", "silk"): (20, 2500, 400, 200),
    ("lunch", "leifeng"): (25, 3000, 500, 200),
    ("lunch", "performance"): (55, 10800, 400, 1000),
    ("silk", "leifeng"): (35, 2200, 800, 200),
    ("silk", "performance"): (50, 9700, 500, 1000),
    ("leifeng", "performance"): (40, 8600, 400, 1000),
}


def demo_trip(owner_name="李明"):
    """Return a fresh trip document on every call, with all paid facts MOCK."""
    day = "2026-11-13"
    def stop(sid, title, kind, start, end, duration, minimum, status, cost, paid, indoor, closing="22:00"):
        lat, lon = MOCK_PLACES[sid]
        completed = status == "COMPLETED"
        active = status == "IN_PROGRESS"
        return {
            "id": sid, "title": title, "kind": kind, "order": 0,
            "place": {"id": sid, "name": title, "address": "杭州演示地点（MOCK）",
                      "lat": lat, "lon": lon, "coordSystem": "GCJ02", "indoor": indoor,
                      "openingWindows": [{"startAt": _at(day, "08:00"), "endAt": _at(day, closing)}]},
            "plannedStartAt": _at(day, start), "plannedEndAt": _at(day, end),
            "forecastEndAt": _at(day, end) if active else None,
            "actualStartAt": _at(day, start) if completed or active else None,
            "actualEndAt": _at(day, end) if completed else None,
            "durationMinutes": duration, "minDurationMinutes": minimum, "status": status,
            "mustKeep": sid == "performance", "timeLocked": sid == "performance",
            "arrivalDeadline": _at(day, "19:10") if sid == "performance" else None,
            "arrivalBufferMinutes": 20 if sid == "performance" else 0,
            "estimatedCostCents": cost, "actualCostCents": cost if completed else None,
            "paidCents": paid, "ticketState": "USER_CONFIRMED" if paid else "NOT_REQUIRED",
            "notes": "MOCK 演示记录；付款、票务及营业时间均未经真实核验。", "sourceType": "MOCK",
        }
    stops = [
        stop("museum", "浙江省博物馆之江馆", "ATTRACTION", "09:30", "11:30", 120, 60, "COMPLETED", 0, 0, True, "17:00"),
        stop("lunch", "龙井村特色茶餐", "MEAL", "12:00", "13:15", 75, 45, "COMPLETED", 12000, 12000, True),
        stop("silk", "中国丝绸博物馆·锦绣馆", "ATTRACTION", "13:45", "15:30", 105, 45, "IN_PROGRESS", 0, 0, True, "17:00"),
        stop("leifeng", "雷峰夕照", "ATTRACTION", "16:15", "18:00", 105, 45, "PLANNED", 4000, 4000, False, "18:30"),
        stop("performance", "《印象西湖》实景演出", "PERFORMANCE", "19:30", "21:00", 90, 90, "PLANNED", 18000, 18000, False),
    ]
    stops[3]["place"]["name"] = "雷峰塔"
    for index, item in enumerate(stops):
        item["order"] = index
    legs = []
    for left, right in zip(stops, stops[1:]):
        duration, distance, walking, cost = MOCK_ROUTES[(left["id"], right["id"])]
        legs.append({"id": f"leg-{left['id']}-{right['id']}", "fromStopId": left["id"], "toStopId": right["id"],
                     "mode": "TRANSIT", "distanceMeters": distance, "durationMinutes": duration,
                     "walkingMeters": walking, "estimatedCostCents": cost, "sourceType": "MOCK",
                     "fetchedAt": _at(day, "08:00"), "provider": "MOCK_FIXTURE", "polyline": None})
    days = []
    for offset in range(5):
        current = (date(2026, 11, 11) + timedelta(days=offset)).isoformat()
        days.append({"id": f"day-{current}", "date": current, "startAt": _at(current, "09:00"),
                     "endAt": _at(current, "21:30"), "startLocation": None, "endLocation": None,
                     "stops": stops if current == day else [], "legs": legs if current == day else []})
    return {"id": "demo-hangzhou", "title": f"{owner_name}的杭州五日游", "city": "杭州", "adcode": "330100",
            "contextMode": "VISITOR", "timezone": "Asia/Shanghai", "startDate": "2026-11-11",
            "endDate": "2026-11-15", "status": "ACTIVE", "version": 1, "displayLabel": "V1 · 原始行程",
            "dataMode": "DEMO", "demoNow": "2026-11-13T06:15:00Z",
            "preferences": {"maxWalkMeters": 8000, "budgetCents": 100000, "pace": "NORMAL",
                            "travelModes": ["WALK", "TRANSIT"], "restMinutes": 20, "arrivalBufferMinutes": 20},
            "days": days}
