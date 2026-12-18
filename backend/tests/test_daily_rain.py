from datetime import date
from backend.app import rain


def test_daily_probability_uses_matching_day_and_rounded_location(monkeypatch):
    calls = []

    def forecast(lat, lon, window):
        calls.append((lat, lon))
        return {'2026-12-17': 0, '2026-12-18': 98}

    monkeypatch.setattr(rain, '_forecast', forecast)
    today = date(2026, 12, 16)
    day = {'date': '2026-12-17', 'stops': [{'place': {}}]}
    assert rain.rain_for_day(day, today) is None
    day['stops'].append({'place': {'lat': 28.193, 'lon': 112.964}})
    assert rain.rain_for_day(day, today) == 0
    day['date'] = '2027-01-03'
    assert rain.rain_for_day(day, today) is None
    assert calls == [(28.2, 113.0)]
