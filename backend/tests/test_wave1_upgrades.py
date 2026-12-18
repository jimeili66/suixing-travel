"""Unit tests for Wave 1 backend upgrades (all HTTP mocked, no paid API calls)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app import providers
from backend.app.application import create_app
from backend.app.seed import demo_trip
from backend.app.weather_web import WeatherSearch

SHANGHAI = timezone(timedelta(hours=8))
NOW = datetime(2026, 11, 14, 9, 0, tzinfo=SHANGHAI)


def _amap_forecast_transport(calls: list):
    def respond(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        url = str(request.url)
        if '/v3/config/district' in url:
            return httpx.Response(200, json={'status': '1', 'districts': [
                {'name': '杭州市', 'adcode': '330100', 'level': 'city'}]})
        if '/v3/weather/weatherInfo' in url:
            if request.url.params.get('extensions') == 'base':
                return httpx.Response(200, json={'status': '1', 'lives': [{
                    'city': '杭州市', 'adcode': '330100', 'weather': '晴',
                    'temperature': '18', 'temperature_float': '18.0',
                    'reporttime': '2026-11-14 08:30:00'}]})
            return httpx.Response(200, json={'status': '1', 'forecasts': [{
                'city': '杭州市', 'adcode': '330100', 'reporttime': '2026-11-14 08:30:00',
                'casts': [
                    {'date': '2026-11-14', 'dayweather': '晴', 'nightweather': '多云', 'daytemp': '20', 'nighttemp': '12'},
                    {'date': '2026-11-15', 'dayweather': '多云', 'nightweather': '小雨', 'daytemp': '19', 'nighttemp': '11'},
                    {'date': '2026-11-16', 'dayweather': '小雨', 'nightweather': '阴', 'daytemp': '16', 'nighttemp': '9'},
                    {'date': '2026-11-17', 'dayweather': '晴', 'nightweather': '晴', 'daytemp': '21', 'nighttemp': '10'},
                ]}]})
        return httpx.Response(404)
    return httpx.MockTransport(respond)


def test_amap_4day_forecast_persists_to_disk_cache_and_aligns_dashboard(tmp_path, monkeypatch):
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY', 'amap-test-key')
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-test-only')
    calls: list[httpx.Request] = []

    service = WeatherSearch(
        transport=httpx.MockTransport(lambda req: httpx.Response(500)),
        amap_transport=_amap_forecast_transport(calls),
        clock=lambda: NOW,
        cache_dir=tmp_path / 'weather-cache',
    )
    day2 = service.search('杭州', target_date='2026-11-16')
    assert day2['provider'] == 'AMAP'
    assert day2['date'] == '2026-11-16'
    assert day2['conditionType'] == 'FORECAST'
    assert (day2['lowC'], day2['highC']) == (9.0, 16.0)
    assert day2['description'] == '小雨转阴'
    assert sum(1 for r in calls if '/v3/weather/weatherInfo' in str(r.url)) == 1

    # Restarted WeatherSearch hits disk cache for ALL 4 days with 0 HTTP calls
    restarted = WeatherSearch(
        transport=httpx.MockTransport(lambda req: httpx.Response(500)),
        amap_transport=httpx.MockTransport(lambda req: httpx.Response(500)),
        clock=lambda: NOW + timedelta(minutes=2),
        cache_dir=tmp_path / 'weather-cache',
    )
    for expected_date, expected_desc in [
        ('2026-11-15', '多云转小雨'),
        ('2026-11-16', '小雨转阴'),
        ('2026-11-17', '晴'),
    ]:
        hit = restarted.cached('杭州', target_date=expected_date)
        assert hit is not None and hit['date'] == expected_date and hit['description'] == expected_desc
        hit_fc = restarted.cached('杭州', target_date=expected_date, forecast_only=True)
        assert hit_fc is not None and hit_fc['date'] == expected_date

    # End-to-end API: dashboard & weather-search align selected_date within 4-day window
    api_calls: list[httpx.Request] = []
    app = create_app(
        database_url=f'sqlite:///{tmp_path / "weather-align.sqlite3"}',
        demo_enabled=True,
        data_dir=tmp_path / 'app-data',
        uploads_dir=tmp_path / 'uploads',
        weather_transport=httpx.MockTransport(lambda req: httpx.Response(500)),
        amap_weather_transport=_amap_forecast_transport(api_calls),
    )
    app.state.weather_search.clock = lambda: NOW
    with TestClient(app) as client:
        auth = client.post('/api/auth/demo', json={'persona': 'owner'}).json()['data']
        client.headers['X-CSRF-Token'] = auth['csrfToken']
        trip = client.post('/api/trips', json={
            'title': '杭州四日游', 'city': '杭州', 'adcode': '330100',
            'startDate': '2026-11-14', 'endDate': '2026-11-17', 'contextMode': 'VISITOR',
        }).json()['data']
        resp = client.post(f'/api/trips/{trip["id"]}/days/2026-11-16/weather-search', json={'expectedVersion': 1})
        assert resp.status_code == 200
        cond = resp.json()['data']
        assert cond['weather']['date'] == '2026-11-16'
        assert cond['weather']['appliesToItineraryDate'] is True
        assert all(w['code'] != 'WEATHER_DIFFERENT_DATE' for w in cond['warnings'])

        # Switching to 2026-11-17 dashboard immediately gets aligned forecast from cache
        dash = client.get(f'/api/trips/{trip["id"]}/days/2026-11-17/dashboard').json()['data']
        assert dash['conditions']['weather']['date'] == '2026-11-17'
        assert dash['conditions']['weather']['appliesToItineraryDate'] is True
        assert all(w['code'] != 'WEATHER_DIFFERENT_DATE' for w in dash['conditions']['warnings'])


def test_ai_itinerary_backfills_amap_gcj02_coordinates_and_enables_navigation(tmp_path, monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-test-only')
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY', 'amap-test-key')

    plan = {
        'summary': '广州一日文化与城市风光。',
        'weatherAdvice': '未查找到天气，请出发前核实。',
        'stops': [
            {'title': '广东省博物馆', 'kind': 'ATTRACTION', 'placeName': '广东省博物馆',
             'address': '天河区珠江东路2号', 'visitMinutes': 90, 'indoor': True, 'advice': '提前预约常设展。'},
            {'title': '花城广场', 'kind': 'ATTRACTION', 'placeName': '花城广场',
             'address': '天河区珠江新城', 'visitMinutes': 60, 'indoor': False, 'advice': '适合傍晚散步观景。'},
        ],
        'tips': ['核实开放时间。'],
        'warnings': ['交通以实际路况为准。'],
    }
    poi_coords = {
        '广东省博物馆': ('113.3264,23.1142', '珠江东路2号'),
        '花城广场': ('113.3248,23.1195', '珠江新城花城广场'),
    }

    def route_respond(req: httpx.Request) -> httpx.Response:
        if req.url.path.endswith('/place/text'):
            kw = req.url.params['keywords']
            loc, addr = poi_coords[kw]
            return httpx.Response(200, json={'status': '1', 'pois': [{'name': kw, 'location': loc, 'address': addr}]})
        return httpx.Response(200, json={'status': '1', 'route': {'distance': '800', 'transits': [
            {'duration': '720', 'walking_distance': '300', 'cost': '2'}]}})

    deepseek_transport = httpx.MockTransport(lambda req: httpx.Response(
        200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(plan)}}]}))

    app = create_app(
        database_url=f'sqlite:///{tmp_path / "coords.sqlite3"}',
        demo_enabled=True,
        data_dir=tmp_path / 'data',
        uploads_dir=tmp_path / 'uploads',
        deepseek_transport=deepseek_transport,
        route_transport=httpx.MockTransport(route_respond),
    )
    with TestClient(app) as client:
        auth = client.post('/api/auth/demo', json={'persona': 'owner'}).json()['data']
        client.headers['X-CSRF-Token'] = auth['csrfToken']
        trip = client.post('/api/trips', json={
            'title': '广州一日', 'city': '广州', 'startDate': '2030-05-01', 'endDate': '2030-05-01', 'contextMode': 'VISITOR',
        }).json()['data']
        gen = client.post(f'/api/trips/{trip["id"]}/days/2030-05-01/ai-itinerary', json={'expectedVersion': 1})
        assert gen.status_code == 200
        proposal = gen.json()['data']
        stop0, stop1 = proposal['stops']
        assert (stop0['place']['lon'], stop0['place']['lat']) == (113.3264, 23.1142)
        assert stop0['place']['coordSystem'] == 'GCJ02'
        assert (stop1['place']['lon'], stop1['place']['lat']) == (113.3248, 23.1195)

        applied = client.post(
            f'/api/trips/{trip["id"]}/days/2030-05-01/ai-itinerary/{proposal["proposalId"]}/apply',
            json={'expectedVersion': 1},
        )
        assert applied.status_code == 200
        saved_stop0 = applied.json()['data']['trip']['days'][0]['stops'][0]
        assert (saved_stop0['place']['lon'], saved_stop0['place']['lat']) == (113.3264, 23.1142)

        # Navigation link now works immediately without manual coordinate entry
        nav = client.get(f'/api/trips/{trip["id"]}/navigation-link', params={'provider': 'amap', 'stopId': saved_stop0['id']})
        assert nav.status_code == 200
        assert '113.3264%2C23.1142' in nav.json()['data']['url']


def test_assisted_parse_falls_back_to_deepseek_key_and_respects_explicit_llm_override(monkeypatch):
    for var in ('LLM_ENDPOINT', 'LLM_API_KEY', 'LLM_MODEL'):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-ds-fallback')
    monkeypatch.setenv('DEEPSEEK_MODEL', 'deepseek-flash')
    monkeypatch.setenv('DEEPSEEK_BASE_URL', 'https://api.deepseek.com')

    seen_urls: list[str] = []
    seen_auth: list[str] = []

    def respond(req: httpx.Request) -> httpx.Response:
        seen_urls.append(str(req.url))
        seen_auth.append(req.headers.get('authorization', ''))
        # Wrap in markdown fence to verify resilient parsing
        body = '```json\n{"scenario":"REST","minutes":30,"targetStopId":"silk"}\n```'
        return httpx.Response(200, json={'choices': [{'message': {'content': body}}]})

    result = providers.assisted_parse('走不动了想歇一会儿', demo_trip(), '2026-11-13', transport=httpx.MockTransport(respond))
    assert result['status'] == 'READY'
    assert result['mode'] == 'LLM'
    assert result['scenario'] == 'REST' and result['parameters']['minutes'] == 30
    assert seen_urls == ['https://api.deepseek.com/chat/completions']
    assert seen_auth == ['Bearer sk-ds-fallback']

    caps = providers.capabilities(demo_enabled=True)
    assert caps['llm']['available'] is True
    assert caps['llm']['mode'] == 'LLM_PARSE_WITH_RULE_PLANNER'

    # Explicit LLM_* env vars still take precedence
    monkeypatch.setenv('LLM_ENDPOINT', 'https://custom-llm.example/v1/chat/completions')
    monkeypatch.setenv('LLM_API_KEY', 'sk-custom')
    monkeypatch.setenv('LLM_MODEL', 'custom-model')
    result2 = providers.assisted_parse('走不动了想歇一会儿', demo_trip(), '2026-11-13', transport=httpx.MockTransport(respond))
    assert result2['status'] == 'READY'
    assert seen_urls[-1] == 'https://custom-llm.example/v1/chat/completions'
    assert seen_auth[-1] == 'Bearer sk-custom'


def test_export_ics_rfc5545_and_backward_compatible_text(tmp_path):
    app = create_app(
        database_url=f'sqlite:///{tmp_path / "export.sqlite3"}',
        demo_enabled=True,
        data_dir=tmp_path / 'data',
        uploads_dir=tmp_path / 'uploads',
    )
    with TestClient(app) as client:
        auth = client.post('/api/auth/demo', json={'persona': 'owner'}).json()['data']
        client.headers['X-CSRF-Token'] = auth['csrfToken']
        trip = client.get('/api/trips').json()['data'][0]
        trip_id = trip['id']

        # Default text export remains 100% backward-compatible
        text_resp = client.get(f'/api/trips/{trip_id}/export')
        assert text_resp.status_code == 200
        assert 'text' in text_resp.json()['data']
        assert trip['title'] in text_resp.json()['data']['text']

        # Full-trip ICS export
        ics_resp = client.get(f'/api/trips/{trip_id}/export', params={'format': 'ics'})
        assert ics_resp.status_code == 200
        assert 'text/calendar' in ics_resp.headers['content-type']
        assert '.ics' in ics_resp.headers['content-disposition']
        ics = ics_resp.text
        assert '\r\n' in ics
        assert ics.startswith('BEGIN:VCALENDAR\r\n')
        assert ics.endswith('END:VCALENDAR\r\n')
        assert 'BEGIN:VTIMEZONE\r\nTZID:Asia/Shanghai\r\n' in ics
        assert 'DTSTART;TZID=Asia/Shanghai:' in ics
        assert 'DTEND;TZID=Asia/Shanghai:' in ics
        assert 'SUMMARY:' in ics
        assert 'LOCATION:' in ics
        assert 'DESCRIPTION:' in ics
        assert 'BEGIN:VEVENT' in ics

        # Single-day ICS export
        day_date = trip['dates'][2]
        day_ics = client.get(f'/api/trips/{trip_id}/export', params={'format': 'ics', 'date': day_date})
        assert day_ics.status_code == 200
        assert 'BEGIN:VEVENT' in day_ics.text
        assert day_ics.text.count('BEGIN:VEVENT') <= ics.count('BEGIN:VEVENT')

        # Invalid date returns 404
        missing = client.get(f'/api/trips/{trip_id}/export', params={'format': 'ics', 'date': '2099-01-01'})
        assert missing.status_code == 404
