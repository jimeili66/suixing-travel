"""Pure deterministic itinerary rules. No network, database, or model access.

Unknown travel times are never replaced by zero: timestamps carried in a
conditional proposal are provisional and its finish/slack metrics stay null.
"""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from math import ceil
import re

from .seed import MOCK_PLACES, MOCK_ROUTES

UTC = timezone.utc
SHANGHAI = timezone(timedelta(hours=8))
MAX_CHANGE_MINUTES = 720


def _dt(value):
    if isinstance(value, datetime):
        return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("时间必须带时区")
    return parsed.astimezone(UTC)


def _iso(value):
    return _dt(value).isoformat(timespec="seconds").replace("+00:00", "Z")


def effective_now(trip, now=None):
    if trip.get("dataMode") == "DEMO" and trip.get("demoNow"):
        return _dt(trip["demoNow"])
    return _dt(now) if now is not None else datetime.now(UTC)


def _day(trip, date):
    for day in trip.get("days", []):
        if day["date"] == date:
            return day
    raise ValueError("指定日期不在行程中")


def _warning(code, message):
    return {"code": code, "message": message}


def _active(day):
    return [s for s in sorted(day.get("stops", []), key=lambda s: s["order"]) if s["status"] != "SKIPPED"]


def _end(stop):
    return _dt(stop.get("actualEndAt") or stop.get("forecastEndAt") or stop["plannedEndAt"])


def _deadline(stop):
    if not (stop.get("timeLocked") or stop.get("arrivalDeadline")):
        return None
    buffered = _dt(stop["plannedStartAt"]) - timedelta(minutes=stop.get("arrivalBufferMinutes", 0))
    return min(_dt(stop["arrivalDeadline"]), buffered) if stop.get("arrivalDeadline") else buffered


def _route(trip, day, left, right):
    p, q = left.get("place") or {}, right.get("place") or {}
    allowed_modes = trip.get("preferences", {}).get("travelModes", ["WALK", "TRANSIT"])
    historical = right["status"] in {"COMPLETED", "IN_PROGRESS"}
    def fixture_place(place):
        return (place.get("id") in MOCK_PLACES and
                (place.get("lat"), place.get("lon")) == MOCK_PLACES[place["id"]] and
                place.get("coordSystem") == "GCJ02")
    for leg in day.get("legs", []):
        if leg["fromStopId"] == left["id"] and leg["toStopId"] == right["id"]:
            endpoints_valid = leg.get("provider") != "MOCK_FIXTURE" or (fixture_place(p) and fixture_place(q))
            if endpoints_valid and (historical or leg["mode"] in allowed_modes):
                return deepcopy(leg)
    # New endpoint pairs may only use these explicitly documented demo fixtures.
    values = None
    if trip.get("dataMode") == "DEMO" and fixture_place(p) and fixture_place(q):
        if p["id"] == q["id"]:
            values = (0, 0, 0, 0)
        else:
            values = MOCK_ROUTES.get((p["id"], q["id"])) or MOCK_ROUTES.get((q["id"], p["id"]))
            if "TRANSIT" not in allowed_modes:
                values = None
    duration, distance, walking, cost = values if values else (None, None, None, None)
    return {"id": f"leg-{left['id']}-{right['id']}", "fromStopId": left["id"], "toStopId": right["id"],
            "mode": ("WALK" if "WALK" in allowed_modes else allowed_modes[0]) if values and duration == 0 else ("TRANSIT" if "TRANSIT" in allowed_modes else allowed_modes[0]), "distanceMeters": distance,
            "durationMinutes": duration, "walkingMeters": walking, "estimatedCostCents": cost,
            "sourceType": "MOCK" if values else "UNKNOWN", "provider": "MOCK_FIXTURE" if values else None,
            "fetchedAt": trip.get("demoNow") if values else None, "polyline": None}


def _sum_known(values):
    values = list(values)
    return None if any(v is None for v in values) else sum(values)


def _metrics(day):
    stops = _active(day)
    pairs = {(a["id"], b["id"]) for a, b in zip(stops, stops[1:])}
    legs = [l for l in day.get("legs", []) if (l["fromStopId"], l["toStopId"]) in pairs]
    terminal_unknown = bool(stops and (day.get("startLocation") or day.get("endLocation")))
    missing_route = terminal_unknown or len(legs) != len(pairs) or any(l.get("durationMinutes") is None for l in legs)
    walking = _sum_known(l.get("walkingMeters", l.get("distanceMeters") if l["mode"] == "WALK" else None) for l in legs)
    if terminal_unknown or len(legs) != len(pairs):
        walking = None
    costs = []
    for stop in day.get("stops", []):
        if stop["status"] == "SKIPPED":
            # Skipping is not a refund. Recorded sunk payments stay committed.
            costs.append(stop.get("paidCents", 0))
            continue
        cost = stop.get("actualCostCents") if stop.get("actualCostCents") is not None else stop.get("estimatedCostCents")
        costs.append(None if cost is None else max(cost, stop.get("paidCents", 0)))
    costs.extend(l.get("estimatedCostCents") for l in legs)
    forecast_cost = _sum_known(costs)
    if terminal_unknown or len(legs) != len(pairs):
        forecast_cost = None
    slack = []
    for left, right in zip(stops, stops[1:]):
        deadline = _deadline(right)
        if deadline:
            leg = next((l for l in legs if l["fromStopId"] == left["id"] and l["toStopId"] == right["id"]), None)
            if leg and leg.get("durationMinutes") is not None:
                slack.append(int((deadline - _end(left)).total_seconds() // 60) - leg["durationMinutes"])
    finish = _end(stops[-1]) if stops else _dt(day["startAt"])
    slack.append(int((_dt(day["endAt"]) - finish).total_seconds() // 60))
    return {"walkMeters": walking, "forecastCostCents": forecast_cost,
            "finishAt": None if missing_route else _iso(finish),
            "slackMinutes": None if missing_route else min(slack),
            "hasUnknownRoutes": missing_route, "hasUnknownCosts": forecast_cost is None}


def build_dashboard(trip, date, now=None, revisions=None, conditions=None):
    day = deepcopy(_day(trip, date))
    current_time = effective_now(trip, now)
    stops = sorted(day["stops"], key=lambda s: s["order"])
    current = next((s for s in stops if s["status"] == "IN_PROGRESS"), None)
    if current:
        current["remainingMinutes"] = max(0, ceil((_end(current) - current_time).total_seconds() / 60))
        current["delayFlag"] = current_time > _end(current)
    next_stop = next((s for s in stops if s["status"] == "PLANNED" and (not current or s["order"] > current["order"])), None)
    metrics = _metrics(day)
    paid = sum(s.get("paidCents", 0) for s in stops)
    locked = [s for s in stops if s["status"] != "SKIPPED" and (s.get("mustKeep") or s.get("timeLocked"))]
    summary = {k: metrics[k] for k in ("walkMeters", "forecastCostCents", "slackMinutes", "hasUnknownCosts", "hasUnknownRoutes")}
    summary.update({"walkLimitMeters": trip["preferences"]["maxWalkMeters"], "paidCents": paid,
                    "remainingCostCents": None if metrics["forecastCostCents"] is None else max(0, metrics["forecastCostCents"] - paid),
                    "lockedPaidCents": sum(s.get("paidCents", 0) for s in locked), "lockedCount": len(locked)})
    warnings = []
    if metrics["hasUnknownRoutes"]:
        warnings.append(_warning("UNKNOWN_ROUTE", "部分路程信息未知，步行及余量需确认。"))
    if metrics["hasUnknownCosts"]:
        warnings.append(_warning("UNKNOWN_COST", "部分费用未知，不能计算完整预算。"))
    if trip.get("dataMode") == "DEMO":
        warnings.append(_warning("MOCK_DATA", "演示路线、营业时间、付款和票务均为 MOCK 数据。"))
    unavailable = {"available": False, "mode": "UNAVAILABLE", "reason": "未配置外部服务"}
    capabilities = {key: deepcopy(unavailable) for key in ("weather", "map", "llm", "tickets")}
    capabilities["llm"]["mode"] = "RULE"
    capabilities["tickets"]["reason"] = "用户上传附件；不提供票务有效性核验"
    conditions = deepcopy(conditions) if conditions is not None else {
        "weather": {"temperatureC": None, "description": None, "rainProbability": None, "sourceType": "UNKNOWN", "fetchedAt": None, "reportedAt": None, "status": "UNAVAILABLE"},
        "crowd": {"value": None, "sourceType": "UNKNOWN", "status": "UNAVAILABLE"}, "warnings": []}
    return {"trip": deepcopy({k: v for k, v in trip.items() if k != "days"}),
            "day": {"id": day["id"], "date": date, "dayNumber": trip["days"].index(_day(trip, date)) + 1,
                    "totalDays": len(trip["days"]), "startAt": day["startAt"], "endAt": day["endAt"]},
            "summary": summary, "current": current, "next": next_stop, "stops": stops, "legs": day["legs"],
            "conditions": conditions, "recentRevisions": deepcopy(revisions or [])[-5:][::-1],
            "asOf": _iso(current_time), "warnings": warnings, "capabilities": capabilities}


def parse_change(text, trip, date):
    result = {"status": "NEEDS_INPUT", "scenario": "CUSTOM", "parameters": {}, "questions": [], "mode": "RULE", "summary": ""}
    text = text.strip() if isinstance(text, str) else ""
    def ask(message):
        result["questions"] = [message]
        result["summary"] = message
        return result
    if not text or len(text) > 2000:
        return ask("请用简短文字说明需要延迟、排队、下雨或休息。")
    if re.search(r"[-−－负]\s*\d", text):
        return ask("调整时长不能为负数，请提供 1–720 分钟。")
    intents = [name for name, pattern in [("DELAY", r"延迟|晚点|推迟|delay"), ("QUEUE", r"排队|queue"), ("RAIN", r"下雨|大雨|rain"), ("REST", r"休息|歇|rest")] if re.search(pattern, text, re.I)]
    if len(intents) != 1:
        return ask("请一次说明一种调整：延迟、排队、下雨或休息，并提供必要时长。")
    scenario = intents[0]
    parameters = {}
    if scenario != "RAIN":
        minutes = 30 if "半小时" in text else None
        hours = re.findall(r"(\d+(?:\.\d+)?)\s*(?:个)?(?:小时|hours?|hr)", text, re.I)
        mins = re.findall(r"(\d+(?:\.\d+)?)\s*(?:分钟|分|minutes?|mins?)", text, re.I)
        if len(hours) > 1 or len(mins) > 1 or ("半小时" in text and (hours or mins)):
            return ask("请只提供一个明确的调整时长。")
        hour, minute = hours[0] if hours else None, mins[0] if mins else None
        if hour:
            minutes = float(hour) * 60 + (float(minute) if minute else 0)
        elif minute:
            minutes = float(minute)
        if minutes is None or int(minutes) != minutes or not 1 <= minutes <= MAX_CHANGE_MINUTES:
            return ask("请明确提供 1–720 的整数分钟时长。")
        parameters["minutes"] = int(minutes)
    eligible = [s for s in _day(trip, date)["stops"] if s["status"] in {"PLANNED", "IN_PROGRESS"}]
    matches = [s for s in eligible if s["title"] in text or ((s.get("place") or {}).get("name") and s["place"]["name"] in text)]
    # Common unambiguous short place names, without guessing the queue target.
    if not matches:
        matches = [s for s in eligible if any(token in text for token in re.findall(r"[\u4e00-\u9fff]{2,}", s["title"]))]
    if scenario == "QUEUE" and len(matches) != 1:
        return ask("请明确在哪个尚未完成的地点排队。")
    if len(matches) == 1:
        parameters["targetStopId"] = matches[0]["id"]
    result.update(status="READY", scenario=scenario, parameters=parameters, questions=[], summary=f"规则解析：{scenario}" + (f" {parameters['minutes']} 分钟" if "minutes" in parameters else "（用户报告降雨）"))
    return result


def _rebuild_legs(trip, original, day):
    stops = _active(day)
    day["legs"] = [_route(trip, original, a, b) for a, b in zip(stops, stops[1:])]


def _schedule(trip, original, day, current_time):
    _rebuild_legs(trip, original, day)
    stops = _active(day)
    conflicts, warnings = [], []
    if stops and (day.get("startLocation") or day.get("endLocation")):
        warnings.append(_warning("TERMINAL_ROUTE_UNKNOWN", "行程起终点与访问地点之间的路线尚未提供，出发/返程时间和费用须确认。"))
    unknown_path = False
    previous = None
    cursor = max(_dt(day["startAt"]), current_time) if day["date"] == current_time.astimezone(SHANGHAI).date().isoformat() else _dt(day["startAt"])
    for stop in stops:
        if stop["status"] == "COMPLETED":
            cursor = _end(stop)
            previous = stop
            continue
        if stop["status"] == "IN_PROGRESS":
            cursor = max(_end(stop), current_time)
            windows = (stop.get("place") or {}).get("openingWindows")
            if windows is None:
                warnings.append(_warning("UNKNOWN_OPENING_HOURS", f"{stop['title']}营业时间待确认。"))
            elif not any(_dt(w["startAt"]) <= _dt(stop["actualStartAt"]) and cursor <= _dt(w["endAt"]) for w in windows):
                conflicts.append(_warning("CLOSED", f"{stop['title']}预计结束超出已知开放时间。"))
            previous = stop
            continue
        if previous:
            leg = next(l for l in day["legs"] if l["fromStopId"] == previous["id"] and l["toStopId"] == stop["id"])
            if leg.get("durationMinutes") is None:
                unknown_path = True
                warnings.append(_warning("UNKNOWN_ROUTE", f"{previous['title']}至{stop['title']}的路线待核实。"))
            else:
                cursor += timedelta(minutes=leg["durationMinutes"])
        cursor = max(cursor, current_time) if day["date"] == current_time.astimezone(SHANGHAI).date().isoformat() else cursor
        deadline = _deadline(stop)
        # Known minimum travel exceeding a deadline remains impossible even if an
        # earlier link has unknown nonnegative travel time.
        if deadline and cursor > deadline:
            conflicts.append(_warning("ARRIVAL_DEADLINE", f"无法在 {stop['title']} 的最晚到达时间前抵达。"))
        if stop.get("timeLocked"):
            start = _dt(stop["plannedStartAt"])
            if cursor > start:
                conflicts.append(_warning("LOCKED_START", f"无法按时参加 {stop['title']}。"))
            end = _dt(stop["plannedEndAt"])
        else:
            start = max(cursor, _dt(stop["plannedStartAt"]))
            end = start + timedelta(minutes=stop["durationMinutes"])
            windows = (stop.get("place") or {}).get("openingWindows")
            if windows:
                fits = []
                for window in windows:
                    opening, closing = _dt(window["startAt"]), _dt(window["endAt"])
                    possible = max(start, opening)
                    if possible + timedelta(minutes=stop["durationMinutes"]) <= closing:
                        fits.append(possible)
                if fits:
                    start = min(fits)
                    end = start + timedelta(minutes=stop["durationMinutes"])
            stop["plannedStartAt"], stop["plannedEndAt"] = _iso(start), _iso(end)
            stop["forecastEndAt"] = None
        windows = (stop.get("place") or {}).get("openingWindows")
        if windows is None:
            warnings.append(_warning("UNKNOWN_OPENING_HOURS", f"{stop['title']}营业/场次时间待确认。"))
        elif not any(_dt(w["startAt"]) <= start and end <= _dt(w["endAt"]) for w in windows):
            conflicts.append(_warning("CLOSED", f"{stop['title']}安排超出已知开放时间。"))
        cursor = end
        previous = stop
    if cursor > _dt(day["endAt"]):
        conflicts.append(_warning("DAY_END", "调整后超过当日结束时间。"))
    metrics = _metrics(day)
    prefs = trip["preferences"]
    if metrics["walkMeters"] is not None and metrics["walkMeters"] > prefs["maxWalkMeters"]:
        conflicts.append(_warning("WALK_LIMIT", "已知步行距离超过偏好上限。"))
    budget = prefs.get("budgetCents")
    if budget is not None and metrics["forecastCostCents"] is not None and metrics["forecastCostCents"] > budget:
        warnings.append(_warning("BUDGET_EXCEEDED", "预计当日费用超过预算，请确认。"))
    if metrics["hasUnknownCosts"]:
        warnings.append(_warning("UNKNOWN_COST", "部分费用未知，请核实预算。"))
    if unknown_path:
        metrics["finishAt"] = None
        metrics["slackMinutes"] = None
    return metrics, warnings, conflicts


def _diff(original, day):
    diffs = []
    old = {s["id"]: s for s in original["stops"]}
    for stop in day["stops"]:
        prior = old.get(stop["id"])
        kind, description = None, None
        if prior is None:
            kind, description = "ADD", f"新增 {stop['durationMinutes']} 分钟休息。"
        elif prior["status"] != "SKIPPED" and stop["status"] == "SKIPPED":
            kind, description = "REMOVE", "跳过尚未开始的可选地点，保留原记录。"
        elif prior["durationMinutes"] > stop["durationMinutes"]:
            kind, description = "SHORTEN", f"游览时间由 {prior['durationMinutes']} 缩短为 {stop['durationMinutes']} 分钟。"
        elif stop != prior:
            kind, description = "RESCHEDULE", "根据路程和已知开放时间调整预计安排。"
        if kind:
            diffs.append({"type": kind, "stopId": stop["id"], "title": stop["title"], "description": description})
    return diffs


def simulate(trip, date, scenario, parameters, now=None):
    scenario = str(scenario).upper()
    parameters = deepcopy(parameters) if isinstance(parameters, dict) else {}
    result = {"baseTripVersion": trip["version"], "date": date, "scenario": scenario, "status": "NEEDS_INPUT",
              "normalizedParameters": parameters, "questions": [], "candidates": [], "conflicts": [], "mode": "RULE"}
    def ask(message):
        result["questions"] = [message]
        return result
    if scenario == "CUSTOM":
        parsed = parse_change(parameters.get("text", ""), trip, date)
        if parsed["status"] != "READY":
            result["questions"] = parsed["questions"]
            return result
        scenario, parameters = parsed["scenario"], parsed["parameters"]
        result["scenario"], result["normalizedParameters"] = scenario, deepcopy(parameters)
    if scenario not in {"DELAY", "QUEUE", "RAIN", "REST"}:
        return ask("不支持此调整类型。")
    modes = trip.get("preferences", {}).get("travelModes")
    if not isinstance(modes, list) or not modes or any(m not in {"WALK", "TRANSIT", "DRIVE"} for m in modes):
        return ask("请先选择有效的出行方式。")
    try:
        original = _day(trip, date)
    except ValueError as exc:
        return ask(str(exc))
    current_time = effective_now(trip, now)
    if scenario != "RAIN":
        minutes = parameters.get("minutes", trip["preferences"].get("restMinutes", 20) if scenario == "REST" else None)
        if type(minutes) is not int or not 1 <= minutes <= MAX_CHANGE_MINUTES:
            return ask("时长必须为 1–720 的整数分钟。")
        parameters["minutes"] = minutes
    base = deepcopy(original)
    ordered = sorted(base["stops"], key=lambda s: s["order"])
    target_id = parameters.get("targetStopId")
    target = next((s for s in ordered if s["id"] == target_id), None) if target_id else None
    if target_id and (target is None or target["status"] not in {"PLANNED", "IN_PROGRESS"}):
        return ask("请选择尚未完成、尚未跳过的地点。")
    if scenario == "QUEUE" and not target:
        return ask("请指定排队地点。")
    if not target and scenario in {"DELAY", "REST"}:
        target = next((s for s in ordered if s["status"] == "IN_PROGRESS"), None) or next((s for s in ordered if s["status"] == "PLANNED"), None)
    warnings = []
    if scenario in {"DELAY", "QUEUE"}:
        if not target:
            return ask("当日没有可调整的地点。")
        if target.get("timeLocked"):
            return ask("固定场次不能延长；请说明前一地点的延迟。")
        parameters["targetStopId"] = target["id"]
        if target["status"] == "IN_PROGRESS":
            target["forecastEndAt"] = _iso(max(_end(target), current_time) + timedelta(minutes=minutes))
        else:
            target["durationMinutes"] += minutes
            target["plannedEndAt"] = _iso(_dt(target["plannedStartAt"]) + timedelta(minutes=target["durationMinutes"]))
    elif scenario == "REST":
        if not target:
            return ask("请先添加一个可安排休息的地点。")
        parameters["targetStopId"] = target["id"]
        # Rest after the current visit, or before an unstarted target. It is a
        # real timeline stop, never a cosmetic deduction from available slack.
        insert_after = target["status"] == "IN_PROGRESS"
        index = base["stops"].index(target) + (1 if insert_after else 0)
        start = _end(target) if insert_after else _dt(target["plannedStartAt"])
        rest = deepcopy(target)
        rest_id = f"rest-{target['id']}-{minutes}"
        existing_ids = {s["id"] for s in base["stops"]}
        suffix = 2
        while rest_id in existing_ids:
            rest_id = f"rest-{target['id']}-{minutes}-{suffix}"
            suffix += 1
        rest.update({"id": rest_id, "title": "途中休息", "kind": "REST", "order": target["order"],
                     "plannedStartAt": _iso(start), "plannedEndAt": _iso(start + timedelta(minutes=minutes)),
                     "forecastEndAt": None, "actualStartAt": None, "actualEndAt": None, "durationMinutes": minutes,
                     "minDurationMinutes": minutes, "status": "PLANNED", "mustKeep": True, "timeLocked": False,
                     "arrivalDeadline": None, "arrivalBufferMinutes": 0, "estimatedCostCents": 0, "actualCostCents": None,
                     "paidCents": 0, "ticketState": "NOT_REQUIRED", "notes": "用户请求的休息；地点可用性随路线核实。",
                     "sourceType": "MOCK" if trip.get("dataMode") == "DEMO" else "USER"})
        base["stops"].insert(index, rest)
        # Do not renumber completed records. New order may be fractional only
        # transiently; all subsequent positions are integer, completed stay put.
        for i, stop in enumerate(base["stops"]):
            if stop["status"] not in {"COMPLETED", "IN_PROGRESS"}:
                stop["order"] = i
    else:
        outdoor = [s for s in ordered if s["status"] == "PLANNED" and (s.get("place") or {}).get("indoor") is False and not s.get("mustKeep") and not s.get("timeLocked")]
        for stop in outdoor:
            stop["status"] = "SKIPPED"
        warnings.append(_warning("USER_REPORTED_RAIN", "降雨来自用户报告，未调用天气服务。"))
        for stop in ordered:
            if stop["status"] == "PLANNED" and stop["kind"] == "PERFORMANCE":
                warnings.append(_warning("PERFORMANCE_WEATHER_UNCONFIRMED", "演出是否受天气影响须向场地方确认；当前未保证天气安全。"))
        if not outdoor:
            warnings.append(_warning("RAIN_NO_OPTIONAL_OUTDOOR", "没有可直接取消的未开始室外项目，请确认保留项目的天气安排。"))
    result["normalizedParameters"] = deepcopy(parameters)
    # Bounded search: minimal, shortest permitted optional visits, then removal.
    # Never shorten the requested queue/delay itself or immutable actual records.
    variants = [("最少调整", deepcopy(base))]
    optional = [s for s in base["stops"] if s["status"] == "PLANNED" and not s.get("mustKeep") and not s.get("timeLocked") and s["id"] != (target or {}).get("id")]
    shortened = deepcopy(base)
    ids = {s["id"] for s in optional}
    for stop in shortened["stops"]:
        if stop["id"] in ids:
            stop["durationMinutes"] = stop["minDurationMinutes"]
    if shortened != base:
        variants.append(("缩短可选游览", shortened))
    removed = deepcopy(base)
    for stop in removed["stops"]:
        if stop["id"] in ids:
            stop["status"] = "SKIPPED"
    if removed != base:
        variants.append(("保留核心安排", removed))
    seen, all_conflicts = set(), []
    for label, day in variants:
        metrics, extra_warnings, conflicts = _schedule(trip, original, day, current_time)
        all_conflicts.extend(conflicts)
        if conflicts:
            continue
        diff = _diff(original, day)
        signature = repr(day)
        if signature in seen:
            continue
        seen.add(signature)
        candidate_warnings = warnings + extra_warnings
        for stop in day["stops"]:
            before = next((s for s in original["stops"] if s["id"] == stop["id"]), None)
            if before and before["status"] != "SKIPPED" and stop["status"] == "SKIPPED" and stop.get("paidCents", 0):
                candidate_warnings.append(_warning("PREPAID_STOP_REMOVED", f"{stop['title']}已记录付款，跳过不会自动退款；已付款仍计入成本。"))
        if trip.get("dataMode") == "DEMO":
            candidate_warnings.append(_warning("MOCK_DATA", "路线、开放时间及费用使用 MOCK 演示资料。"))
        conditional = any(w["code"] != "MOCK_DATA" for w in candidate_warnings)
        result["candidates"].append({"id": f"candidate-{len(result['candidates']) + 1}", "label": label,
                                     "feasibility": "CONDITIONAL" if conditional else "FEASIBLE", "day": day, "diff": diff,
                                     "metrics": {k: metrics[k] for k in ("walkMeters", "forecastCostCents", "finishAt", "slackMinutes")},
                                     "warnings": candidate_warnings, "conflicts": [],
                                     "explanation": "规则依据已知时长、路线、营业时间和最晚到达约束计算；实际访问记录保留。"})
        if len(result["candidates"]) == 2:
            break
    result["status"] = "READY" if result["candidates"] else "NO_SOLUTION"
    if not result["candidates"]:
        result["conflicts"] = list({c["code"] + c["message"]: c for c in all_conflicts}.values()) or [_warning("NO_SOLUTION", "没有满足固定时间及已知约束的安排。")]
    return result


def validate_trip(trip):
    """Return structured errors, without normalizing or mutating the document."""
    errors = []
    def error(field, message):
        errors.append({"field": field, "code": "INVALID_TRIP", "message": message})
    try:
        start, end = datetime.fromisoformat(trip["startDate"]).date(), datetime.fromisoformat(trip["endDate"]).date()
        if not 0 <= (end - start).days <= 13:
            error("endDate", "行程长度必须为 1–14 天。")
        prefs = trip["preferences"]
        modes = prefs.get("travelModes")
        if not isinstance(modes, list) or not modes or any(m not in {"WALK", "TRANSIT", "DRIVE"} for m in modes):
            error("preferences.travelModes", "至少选择一种有效出行方式。")
        if prefs.get("pace") not in {"RELAXED", "NORMAL", "COMPACT"}:
            error("preferences.pace", "旅行节奏无效。")
        for key in ("maxWalkMeters", "restMinutes", "arrivalBufferMinutes"):
            if type(prefs[key]) is not int or prefs[key] < 0:
                error(f"preferences.{key}", "必须为非负整数。")
        if prefs.get("budgetCents") is not None and (type(prefs["budgetCents"]) is not int or prefs["budgetCents"] < 0):
            error("preferences.budgetCents", "预算必须为非负整数。")
        ids, dates = set(), set()
        for day in trip["days"]:
            prefix = f"days.{day['date']}"
            if day["date"] in dates:
                error(prefix, "日期不可重复。")
            dates.add(day["date"])
            if not start.isoformat() <= day["date"] <= end.isoformat():
                error(prefix, "日期超出行程范围。")
            if _dt(day["startAt"]) >= _dt(day["endAt"]):
                error(prefix, "当日结束须晚于开始。")
            orders, active_count, last_actual_end = set(), 0, None
            ordered = sorted(day["stops"], key=lambda s: s["order"])
            future_seen = False
            for stop in ordered:
                field = f"{prefix}.stops.{stop['id']}"
                if stop["id"] in ids:
                    error(field, "地点 ID 不可重复。")
                ids.add(stop["id"])
                if type(stop["order"]) is not int or stop["order"] < 0 or stop["order"] in orders:
                    error(field + ".order", "顺序必须为不重复的非负整数。")
                orders.add(stop["order"])
                for key in ("durationMinutes", "minDurationMinutes", "paidCents", "arrivalBufferMinutes"):
                    if type(stop[key]) is not int or stop[key] < 0:
                        error(field + "." + key, "必须为非负整数。")
                if stop["durationMinutes"] < stop["minDurationMinutes"]:
                    error(field, "游览时长不能少于最短时长。")
                for key in ("estimatedCostCents", "actualCostCents"):
                    if stop.get(key) is not None and (type(stop[key]) is not int or stop[key] < 0):
                        error(field + "." + key, "金额必须为非负整数或未知。")
                planned_start, planned_end = _dt(stop["plannedStartAt"]), _dt(stop["plannedEndAt"])
                if planned_end <= planned_start:
                    error(field, "结束时间须晚于开始。")
                if planned_start < _dt(day["startAt"]) or planned_end > _dt(day["endAt"]):
                    error(field, "地点安排必须在当日时间范围内。")
                actual_start, actual_end = stop.get("actualStartAt"), stop.get("actualEndAt")
                state = stop["status"]
                if state not in {"COMPLETED", "IN_PROGRESS", "PLANNED", "SKIPPED"}:
                    error(field + ".status", "状态无效。")
                if state in {"IN_PROGRESS", "COMPLETED"}:
                    if future_seen:
                        error(field, "实际访问记录必须位于尚未开始的项目之前。")
                    if not actual_start:
                        error(field, "实际访问必须记录开始时间。")
                    if actual_start and last_actual_end and _dt(actual_start) < last_actual_end:
                        error(field, "实际访问时间不能重叠。")
                elif state == "PLANNED":
                    future_seen = True
                if state == "COMPLETED" and not actual_end:
                    error(field, "已完成项目必须记录结束时间。")
                if state == "IN_PROGRESS":
                    active_count += 1
                    future_seen = True
                    if actual_end:
                        error(field, "进行中项目不能已有结束时间。")
                if state in {"PLANNED", "SKIPPED"} and (actual_start or actual_end):
                    error(field, "未开始/跳过项目不能包含实际访问时间。")
                if actual_start and actual_end:
                    if _dt(actual_end) < _dt(actual_start):
                        error(field, "实际结束不能早于实际开始。")
                    last_actual_end = _dt(actual_end)
                for key in ("actualStartAt", "actualEndAt", "forecastEndAt"):
                    if stop.get(key) and _dt(stop[key]).astimezone(SHANGHAI).date().isoformat() != day["date"]:
                        error(field + "." + key, "实际和预计时间必须位于对应日期。")
                if stop.get("arrivalDeadline") and _dt(stop["arrivalDeadline"]) > planned_start:
                    error(field + ".arrivalDeadline", "最晚到达时间不能晚于开始时间。")
            if active_count > 1:
                error(prefix, "同一天只能有一个进行中项目。")
            # Check the formal future plan, while actual event recording may
            # legitimately reveal a delay that still needs a separate preview.
            active_stops = [s for s in ordered if s["status"] != "SKIPPED"]
            for left, right in zip(active_stops, active_stops[1:]):
                if right["status"] != "PLANNED":
                    continue
                arrival = _dt(left["plannedEndAt"])
                leg = next((l for l in day.get("legs", []) if l["fromStopId"] == left["id"] and l["toStopId"] == right["id"]), None)
                if leg and leg.get("durationMinutes") is not None:
                    arrival += timedelta(minutes=leg["durationMinutes"])
                deadline = _deadline(right) or _dt(right["plannedStartAt"])
                if arrival > deadline:
                    error(prefix + ".stops." + right["id"], "未来项目时间重叠，或未预留已知路程与到达时间。")
            day_ids = {s["id"] for s in day["stops"]}
            for leg in day.get("legs", []):
                if leg["fromStopId"] not in day_ids or leg["toStopId"] not in day_ids:
                    error(prefix + ".legs", "路线端点必须为当日地点。")
                for key in ("distanceMeters", "durationMinutes", "walkingMeters", "estimatedCostCents"):
                    if leg.get(key) is not None and (type(leg[key]) is not int or leg[key] < 0):
                        error(prefix + ".legs." + key, "路线数值必须为非负整数或未知。")
        expected_dates = {(start + timedelta(days=i)).isoformat() for i in range((end - start).days + 1)}
        if dates != expected_dates:
            error("days", "必须包含行程范围内的全部日期。")
    except (ValueError, TypeError, KeyError, OverflowError) as exc:
        error("trip", f"行程结构或时间无效：{exc}")
    return errors


def validate_restoration(current: dict, proposed: dict, now=None) -> list[dict]:
    """Validate a merged restoration as written, never repairing its timetable.

    Unlike ordinary editing/progress validation, restoration cannot adopt
    unacknowledged uncertainty. Only exact stored route facts may support a
    future arrival; this does not invoke the demo route fixture generator.
    """
    errors = []

    def error(field, code, message):
        errors.append({"field": field, "code": code, "message": message})

    try:
        current_stops = {s["id"]: (day["date"], s) for day in current["days"] for s in day["stops"]}
        restored_stops = {s["id"]: (day["date"], s) for day in proposed["days"] for s in day["stops"]}
        for sid, (date, stop) in current_stops.items():
            if stop["status"] in {"COMPLETED", "IN_PROGRESS"} and restored_stops.get(sid) != (date, stop):
                error(f"days.{date}.stops.{sid}", "IMMUTABLE_HISTORY", "恢复必须完整保留当前已完成/进行中的记录、预计结束和顺序。")
        for sid, (date, stop) in restored_stops.items():
            if stop["status"] in {"COMPLETED", "IN_PROGRESS"} and current_stops.get(sid) != (date, stop):
                error(f"days.{date}.stops.{sid}", "IMMUTABLE_HISTORY", "历史恢复不能新增、移动或改写实际访问记录。")
        errors.extend(validate_trip(proposed))
        if errors:
            return errors
        clock = effective_now(current, now)
        if proposed.get("dataMode") != current.get("dataMode") or proposed.get("demoNow") != current.get("demoNow"):
            error("demoNow", "RESTORE_CLOCK_CHANGED", "恢复不能改变数据模式或回拨当前演示时钟。")
        allowed_modes = proposed["preferences"]["travelModes"]
        for day in proposed["days"]:
            active = _active(day)
            if not any(s["status"] == "PLANNED" for s in active):
                # History-only and empty dates require no future route proofs.
                continue
            field = f"days.{day['date']}"
            day_start, day_end = _dt(day["startAt"]), _dt(day["endAt"])
            if day.get("startLocation") or day.get("endLocation"):
                error(field, "TERMINAL_ROUTE_UNKNOWN", "起终点路线未经验证，无法确认出发或返程是否满足当日安排。")
            previous = None
            cursor = max(day_start, clock)
            for stop in active:
                stop_field = f"{field}.stops.{stop['id']}"
                if stop["status"] == "COMPLETED":
                    cursor = max(clock, _dt(stop["actualEndAt"]))
                    previous = stop
                    continue
                if stop["status"] == "IN_PROGRESS":
                    # A missing forecast cannot silently fall back to a stale
                    # planned end when proving a restoration reachable.
                    if not stop.get("forecastEndAt"):
                        error(stop_field, "RESTORE_UNKNOWN_FORECAST", "进行中项目缺少预计结束时间，无法验证后续安排。")
                        cursor = clock
                    else:
                        cursor = max(clock, _dt(stop["forecastEndAt"]))
                    previous = stop
                    continue
                planned_start, planned_end = _dt(stop["plannedStartAt"]), _dt(stop["plannedEndAt"])
                if planned_start < clock:
                    error(stop_field, "RESTORE_IN_PAST", "恢复后的未开始项目早于当前时间。")
                if previous:
                    matches = [leg for leg in day.get("legs", []) if leg["fromStopId"] == previous["id"] and leg["toStopId"] == stop["id"]]
                    leg = matches[0] if len(matches) == 1 else None
                    validated = leg is not None and type(leg.get("durationMinutes")) is int and leg["durationMinutes"] >= 0
                    if validated:
                        source = leg.get("sourceType")
                        validated = source in {"PROVIDER", "USER"} or (source == "MOCK" and current.get("dataMode") == "DEMO")
                        validated = validated and leg["mode"] in allowed_modes
                        if source == "MOCK":
                            for endpoint in (previous, stop):
                                place = endpoint.get("place") or {}
                                validated = validated and place.get("id") in MOCK_PLACES and (place.get("lat"), place.get("lon")) == MOCK_PLACES.get(place.get("id")) and place.get("coordSystem") == "GCJ02"
                    if not validated:
                        error(stop_field, "RESTORE_UNKNOWN_ROUTE", f"{previous['title']}至{stop['title']}缺少唯一、已验证且符合出行偏好的路线。")
                    else:
                        cursor += timedelta(minutes=leg["durationMinutes"])
                if cursor > planned_start:
                    error(stop_field, "RESTORE_UNREACHABLE", "按当前时间、实际进度和已知路程无法按恢复的开始时间到达。")
                deadline = _deadline(stop)
                if deadline is not None and cursor > deadline:
                    error(stop_field, "RESTORE_ARRIVAL_DEADLINE", "无法满足恢复项目的最晚到达时间或固定场次缓冲。")
                windows = (stop.get("place") or {}).get("openingWindows")
                if windows is None:
                    error(stop_field, "RESTORE_UNKNOWN_OPENING_HOURS", "未验证的开放时间不能直接恢复；请先补全信息或重新模拟。")
                elif not any(_dt(w["startAt"]) <= planned_start and planned_end <= _dt(w["endAt"]) for w in windows):
                    error(stop_field, "RESTORE_CLOSED", "恢复的完整访问时段不在已知开放时间内。")
                if planned_start < day_start or planned_end > day_end:
                    error(stop_field, "RESTORE_DAY_END", "恢复的访问时段超出当日出发/结束时间。")
                if ceil((planned_end - planned_start).total_seconds() / 60) != stop["durationMinutes"]:
                    error(stop_field, "RESTORE_DURATION", "恢复的开始/结束时间与访问时长不一致。")
                cursor, previous = planned_end, stop
            if cursor > day_end:
                error(field, "RESTORE_DAY_END", "恢复后的行程无法在当日结束前完成。")
            # The cap is daily: visits already reached have consumed walking
            # allowance too. Count each actual itinerary adjacency once, ignore
            # unrelated cached routes, and never pick between conflicting facts.
            daily_walking = []
            for left, right in zip(active, active[1:]):
                values = {leg.get("walkingMeters") for leg in day.get("legs", [])
                          if leg["fromStopId"] == left["id"] and leg["toStopId"] == right["id"]}
                daily_walking.append(next(iter(values)) if len(values) == 1 else None)
            walking = _sum_known(daily_walking)
            if day.get("startLocation") or day.get("endLocation"):
                walking = None
            if walking is None:
                error(field, "RESTORE_UNKNOWN_ROUTE", "当日已走或后续路线步行距离未知，无法验证整日步行上限。")
            elif walking > proposed["preferences"]["maxWalkMeters"]:
                error(field, "RESTORE_WALK_LIMIT", "恢复后的已知步行距离超过偏好上限。")
    except (ValueError, TypeError, KeyError, OverflowError) as exc:
        error("trip", "INVALID_RESTORATION", f"恢复记录结构或时间无效：{exc}")
    return list({(e["field"], e["code"], e["message"]): e for e in errors}.values())
