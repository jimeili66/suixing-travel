import copy
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app import deepseek
from backend.app.application import create_app
from backend.app.providers import conditions
from backend.app.seed import demo_trip
from backend.app.database import Trip
from datetime import datetime, timedelta, timezone


def output(**overrides):
    return {'summary': '按现有节奏游览，优先保证演出入场。', 'weatherAdvice': '演示天气仅作参考，出发前核实实况。',
            'stops': [{'stopId': 'silk', 'advice': '在馆内留出休息时间。'}],
            'tips': ['提前核对入场要求。'], 'warnings': ['交通耗时需在高德核实。'], **overrides}


def transport_for(value, captured=None, status=200, finish='stop'):
    def respond(request):
        if captured is not None:
            captured.append(request)
        return httpx.Response(status, json={'choices': [{'message': {'content': json.dumps(value)}, 'finish_reason': finish}]})
    return httpx.MockTransport(respond)


def test_context_is_minimal_and_timeline_fields_are_server_owned(monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')
    monkeypatch.setenv('DEEPSEEK_MODEL', 'deepseek-flash')
    trip = demo_trip()
    trip['ticketAssets'] = [{'secret': 'private-ticket-123'}]
    trip['days'][2]['stops'][2]['notes'] = 'private-personal-note'
    before = copy.deepcopy(trip)
    captured = []
    guide = deepseek.generate_guide(trip, '2026-11-13', conditions(trip, '2026-11-13'), transport_for(output(), captured))
    request = captured[0]
    assert str(request.url) == 'https://api.deepseek.com/chat/completions'
    payload = json.loads(request.content)
    assert payload['response_format'] == {'type': 'json_object'}
    assert payload['model'] == 'deepseek-flash'
    context = json.loads(payload['messages'][1]['content'])
    assert 'budgetYuan' not in context['preferences']
    assert all('estimatedCostYuan' not in stop for stop in context['stops'])
    performance = next(stop for stop in context['stops'] if stop['id'] == 'performance')
    assert performance['arrivalDeadlineLocal'].endswith('19:10:00+08:00')
    assert 'arrivalDeadline' not in performance
    assert 'private-ticket-123' not in request.content.decode()
    assert 'private-personal-note' not in request.content.decode()
    assert 'sk-private-test' not in json.dumps(guide)
    assert guide['weather']['sourceType'] == 'MOCK'
    assert guide['dataMode'] == 'DEMO' and '演示' in guide['notice']
    silk = next(stop for stop in guide['timeline'] if stop['stopId'] == 'silk')
    original = trip['days'][2]['stops'][2]
    assert silk['plannedStartAt'] == original['plannedStartAt']
    assert silk['advice'] == '在馆内留出休息时间。'
    assert trip == before


def test_unknown_weather_is_sent_as_unknown_not_model_estimate(monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')
    trip = demo_trip()
    trip['dataMode'] = 'LIVE'
    weather = {'weather': {'status': 'UNAVAILABLE', 'sourceType': 'UNKNOWN', 'temperatureC': None}, 'warnings': []}
    captured = []
    guide = deepseek.generate_guide(trip, '2026-11-13', weather, transport_for(output(), captured))
    context = json.loads(json.loads(captured[0].content)['messages'][1]['content'])
    assert context['weather']['temperatureC'] is None
    assert guide['weather']['temperatureC'] is None
    assert any('天气' in message and '未知' in message for message in guide['warnings'])


def test_real_weather_clock_is_distinct_from_fixed_demo_progress_clock(monkeypatch):
    class ActualTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 11, 14, 3, 30, tzinfo=timezone(timedelta(hours=8))).astimezone(tz)
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')
    monkeypatch.setattr(deepseek, 'datetime', ActualTime)
    trip, captured = demo_trip(), []
    deepseek.generate_guide(trip, '2026-11-13', conditions(trip, '2026-11-13'), transport_for(output(), captured))
    context = json.loads(json.loads(captured[0].content)['messages'][1]['content'])
    assert context['actualTimeLocal'].startswith('2026-11-14T03:30')
    assert context['currentTimeLocal'].startswith('2026-11-13T14:15')


@pytest.mark.parametrize('status,code', [(401, 'DEEPSEEK_AUTH_FAILED'), (402, 'DEEPSEEK_BALANCE_LOW'), (429, 'DEEPSEEK_RATE_LIMITED'), (500, 'DEEPSEEK_UNAVAILABLE')])
def test_upstream_errors_are_sanitized(monkeypatch, status, code):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')
    trip = demo_trip()
    with pytest.raises(deepseek.GuideError) as error:
        deepseek.generate_guide(trip, '2026-11-13', conditions(trip, '2026-11-13'), transport_for({'secret': 'never-display-this'}, status=status))
    assert error.value.code == code
    assert 'never-display-this' not in str(error.value)


@pytest.mark.parametrize('value,finish', [(output(stops=[{'stopId': 'invented', 'advice': '修改'}]), 'stop'), (output(summary=''), 'stop'), (output(), 'length'), (output(summary='<script>bad</script>'), 'stop'), (output(summary='必须在11:10前入场。'), 'stop')])
def test_invalid_and_truncated_model_output_is_not_accepted(monkeypatch, value, finish):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')
    trip = demo_trip()
    with pytest.raises(deepseek.GuideError) as error:
        deepseek.generate_guide(trip, '2026-11-13', conditions(trip, '2026-11-13'), transport_for(value, finish=finish))
    assert error.value.code == 'DEEPSEEK_INVALID_RESPONSE'


def test_timeout_and_missing_key_are_actionable(monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', '')
    trip = demo_trip()
    with pytest.raises(deepseek.GuideError) as missing:
        deepseek.generate_guide(trip, '2026-11-13', conditions(trip, '2026-11-13'))
    assert missing.value.code == 'DEEPSEEK_NOT_CONFIGURED'
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')
    def timeout(request):
        raise httpx.ReadTimeout('secret provider details', request=request)
    with pytest.raises(deepseek.GuideError) as timed:
        deepseek.generate_guide(trip, '2026-11-13', conditions(trip, '2026-11-13'), httpx.MockTransport(timeout))
    assert timed.value.code == 'DEEPSEEK_TIMEOUT'


def test_legal_stop_without_place_can_still_generate(monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')
    trip = demo_trip()
    trip['days'][2]['stops'][2]['place'] = None
    guide = deepseek.generate_guide(trip, '2026-11-13', conditions(trip, '2026-11-13'), transport_for(output()))
    assert guide['timeline'][2]['stopId'] == 'silk'


def test_ordinary_chinese_advice_is_not_mistaken_for_a_clock(monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')
    trip = demo_trip()
    guide = deepseek.generate_guide(trip, '2026-11-13', conditions(trip, '2026-11-13'), transport_for(output(tips=['注意这一点：带一点水，按卡片时间出发。'])))
    assert guide['tips'] == ['注意这一点：带一点水，按卡片时间出发。']


def test_model_field_names_are_translated_for_visitors(monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')
    trip = demo_trip()
    guide = deepseek.generate_guide(trip, '2026-11-13', conditions(trip, '2026-11-13'), transport_for(output(summary='以remainingMinutes为准，mustKeep节点优先。')))
    assert guide['summary'] == '以卡片显示的剩余游览时间为准，必须保留节点优先。'


def test_invalid_model_format_is_corrected_once_without_retrying_auth_errors(monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')
    trip, calls = demo_trip(), []
    def respond(request):
        calls.append(request)
        value = output(summary='请在11:10入场') if len(calls) == 1 else output()
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(value)}}]})
    guide = deepseek.generate_guide(trip, '2026-11-13', conditions(trip, '2026-11-13'), httpx.MockTransport(respond))
    assert len(calls) == 2
    assert guide['summary'] == output()['summary']
    denied = []
    with pytest.raises(deepseek.GuideError):
        deepseek.generate_guide(trip, '2026-11-13', conditions(trip, '2026-11-13'), transport_for(output(), denied, status=401))
    assert len(denied) == 1


@pytest.mark.parametrize('choice', [None, 'malformed'])
def test_malformed_upstream_choice_becomes_clear_error(monkeypatch, choice):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')
    trip = demo_trip()
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json={'choices': [choice]}))
    with pytest.raises(deepseek.GuideError) as error:
        deepseek.generate_guide(trip, '2026-11-13', conditions(trip, '2026-11-13'), transport)
    assert error.value.code == 'DEEPSEEK_INVALID_RESPONSE'


def test_api_permissions_versions_csrf_and_no_trip_mutation(tmp_path, monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')
    captured = []
    app = create_app(database_url=f'sqlite:///{tmp_path / "guide.sqlite3"}', demo_enabled=True,
                     data_dir=tmp_path, uploads_dir=tmp_path / 'uploads', deepseek_transport=transport_for(output(), captured))
    with TestClient(app) as client:
        auth = client.post('/api/auth/demo', json={'persona': 'owner'}).json()['data']
        trip_id = client.get('/api/trips').json()['data'][0]['id']
        before = client.get(f'/api/trips/{trip_id}').json()['data']
        endpoint = f'/api/trips/{trip_id}/days/2026-11-13/ai-guide'
        assert client.post(endpoint, json={'expectedVersion': 1}).status_code == 403
        client.headers['X-CSRF-Token'] = auth['csrfToken']
        assert client.post(endpoint, json={'expectedVersion': 9}).status_code == 409
        assert client.post(endpoint.replace('2026-11-13', '2026-01-01'), json={'expectedVersion': 1}).status_code == 404
        assert client.post(endpoint, json={'expectedVersion': 1}).status_code == 200
        # A separate bounded search precedes guide generation; fixtures never use real HTTP.
        assert len(captured) == 2
        assert json.loads(captured[0].content)['tools'] == [{'type': 'deepseek_web_search'}]
        assert client.get(f'/api/trips/{trip_id}').json()['data'] == before
        for _ in range(19):
            assert client.post(endpoint, json={'expectedVersion': 1,'refresh':True}).status_code == 200
        assert client.post(endpoint, json={'expectedVersion': 1,'refresh':True}).status_code == 429
        other = client.post('/api/auth/demo', json={'persona': 'other'}).json()['data']
        client.headers['X-CSRF-Token'] = other['csrfToken']
        assert client.post(endpoint, json={'expectedVersion': 1}).status_code == 404
        client.cookies.clear()
        assert client.post(endpoint, json={'expectedVersion': 1}).status_code == 401


def test_trip_updated_during_generation_returns_version_conflict(tmp_path, monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')
    trip_id = None
    def respond(request):
        with app.state.db() as db:
            row = db.get(Trip, trip_id)
            row.version += 1
            db.commit()
        return httpx.Response(200, json={'choices': [{'message': {'content': json.dumps(output())}, 'finish_reason': 'stop'}]})
    app = create_app(database_url=f'sqlite:///{tmp_path / "version.sqlite3"}', demo_enabled=True,
                     data_dir=tmp_path, uploads_dir=tmp_path / 'uploads', deepseek_transport=httpx.MockTransport(respond))
    with TestClient(app) as client:
        auth = client.post('/api/auth/demo', json={'persona': 'owner'}).json()['data']
        client.headers['X-CSRF-Token'] = auth['csrfToken']
        trip_id = client.get('/api/trips').json()['data'][0]['id']
        response = client.post(f'/api/trips/{trip_id}/days/2026-11-13/ai-guide', json={'expectedVersion': 1})
        assert response.status_code == 409
        assert response.json()['error']['code'] == 'VERSION_CONFLICT'


def test_missing_key_api_does_not_call_provider(tmp_path, monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', '')
    captured = []
    app = create_app(database_url=f'sqlite:///{tmp_path / "missing.sqlite3"}', demo_enabled=True,
                     data_dir=tmp_path, uploads_dir=tmp_path / 'uploads', deepseek_transport=transport_for(output(), captured))
    with TestClient(app) as client:
        auth = client.post('/api/auth/demo', json={'persona': 'owner'}).json()['data']
        client.headers['X-CSRF-Token'] = auth['csrfToken']
        trip_id = client.get('/api/trips').json()['data'][0]['id']
        response = client.post(f'/api/trips/{trip_id}/days/2026-11-13/ai-guide', json={'expectedVersion': 1})
        assert response.status_code == 503
        assert response.json()['error']['code'] == 'DEEPSEEK_NOT_CONFIGURED'
        assert client.get('/api/capabilities').json()['data']['aiGuide']['available'] is False
        assert captured == []


def test_generate_guide_enforces_total_timeout_and_distinguishes_incomplete_output(monkeypatch):
    import time as _time
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')
    trip = demo_trip()
    calls = []
    def slow_bad(request):
        calls.append(request)
        _time.sleep(0.14)
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': '{"summary":"请在11:10出发"}'}}]})
    with pytest.raises(deepseek.GuideError) as timed:
        deepseek.generate_guide(trip, '2026-11-13', conditions(trip, '2026-11-13'), httpx.MockTransport(slow_bad), total_timeout=0.10)
    assert timed.value.status == 504 and timed.value.code == 'DEEPSEEK_TIMEOUT'
    assert '超时' in timed.value.message and len(calls) == 1

    truncated = httpx.MockTransport(lambda req: httpx.Response(200, json={'choices': [{'finish_reason': 'length', 'message': {'content': '{"summary":"截断'}}]}))
    with pytest.raises(deepseek.GuideError) as inc:
        deepseek.generate_guide(trip, '2026-11-13', conditions(trip, '2026-11-13'), truncated)
    assert inc.value.status == 502 and inc.value.code == 'DEEPSEEK_INVALID_RESPONSE'
    assert '输出不完整' in inc.value.message and '超时' not in inc.value.message
