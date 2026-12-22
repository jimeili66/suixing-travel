import json
import pytest
import httpx
from backend.app import providers
from backend.app.seed import demo_trip

@pytest.mark.parametrize('payload',[[],{'status':'1','route':None},{'status':'1','route':{'paths':[None]}}])
def test_malformed_route_payload_stays_unknown(monkeypatch,payload):
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY','fake-test-only')
    left,right=demo_trip()['days'][2]['stops'][2:4]
    result=providers.query_route(left,right,'WALK','330100',transport=httpx.MockTransport(lambda request:httpx.Response(200,json=payload)))
    assert result['sourceType']=='UNKNOWN' and result['durationMinutes'] is None


def test_route_provider_missing_key_does_not_invent_time(monkeypatch):
    monkeypatch.delenv('AMAP_WEBSERVICE_KEY', raising=False)
    trip = demo_trip()
    left, right = trip['days'][2]['stops'][2:4]
    result = providers.query_route(left, right, 'WALK', '330100')
    assert result['durationMinutes'] is None
    assert result['sourceType'] == 'UNKNOWN'


def test_route_provider_parses_distance_and_cents(monkeypatch):
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY', 'fake-test-only')
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json={'status': '1', 'route': {'paths': [{'duration': '121', 'distance': '180', 'tolls': '1.25'}]}}))
    left, right = demo_trip()['days'][2]['stops'][2:4]
    result = providers.query_route(left, right, 'WALK', '330100', transport=transport)
    assert result['durationMinutes'] == 3
    assert result['walkingMeters'] == 180
    assert result['estimatedCostCents'] == 0
    assert result['sourceType'] == 'PROVIDER'


def test_llm_response_unknown_target_is_rejected(monkeypatch):
    monkeypatch.setenv('LLM_API_KEY', 'fake-test-only')
    monkeypatch.setenv('LLM_ENDPOINT', 'https://model.example/chat/completions')
    monkeypatch.setenv('LLM_MODEL', 'test-model')
    content = json.dumps({'scenario': 'QUEUE', 'minutes': 30, 'targetStopId': 'invented-place'})
    transport = httpx.MockTransport(lambda req: httpx.Response(200, json={'choices': [{'message': {'content': content}}]}))
    result = providers.assisted_parse('前面排队半个小时', demo_trip(), '2026-11-13', transport=transport)
    assert result['status'] == 'NEEDS_INPUT'


def test_llm_parse_validates_structure_and_stays_advisory(monkeypatch):
    monkeypatch.setenv('LLM_API_KEY', 'fake-test-only')
    monkeypatch.setenv('LLM_ENDPOINT', 'https://model.example/chat/completions')
    monkeypatch.setenv('LLM_MODEL', 'test-model')
    content = json.dumps({'scenario': 'REST', 'minutes': 25, 'targetStopId': 'silk'})
    transport = httpx.MockTransport(lambda req: httpx.Response(200, json={'choices': [{'message': {'content': content}}]}))
    trip = demo_trip()
    result = providers.assisted_parse('我有些累，想坐一会儿', trip, '2026-11-13', transport=transport)
    assert result['status'] == 'READY'
    assert result['mode'] == 'LLM'
    assert result['parameters']['minutes'] == 25
    assert trip['version'] == 1


def test_transit_missing_walking_is_unknown_and_negative_fields_rejected(monkeypatch):
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY', 'fake-test-only')
    left, right = demo_trip()['days'][2]['stops'][2:4]
    def run(extra):
        transport = httpx.MockTransport(lambda request: httpx.Response(200, json={'status': '1', 'route': {'distance': '1000', 'transits': [{'duration': '600', **extra}]}}))
        return providers.query_route(left, right, 'TRANSIT', '330100', transport=transport)
    result = run({})
    assert result['walkingMeters'] is None
    assert result['estimatedCostCents'] is None
    assert run({'walking_distance': '-1', 'cost': '2'})['sourceType'] == 'UNKNOWN'
    assert run({'walking_distance': '100', 'cost': '-2'})['sourceType'] == 'UNKNOWN'


def test_assisted_parse_fails_over_on_connect_error_and_retryable_status(monkeypatch):
    monkeypatch.delenv('LLM_API_KEY', raising=False)
    monkeypatch.delenv('LLM_ENDPOINT', raising=False)
    monkeypatch.delenv('LLM_MODEL', raising=False)
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'key-a')
    monkeypatch.setenv('DEEPSEEK_API_KEYS', 'key-b,key-c')
    monkeypatch.setenv('DEEPSEEK_BASE_URL', 'https://relay.example/v1')
    monkeypatch.setenv('DEEPSEEK_MODEL', 'deepseek-test')
    seen_auth = []
    content = json.dumps({'scenario': 'REST', 'minutes': 20, 'targetStopId': 'silk'})

    def respond(request):
        seen_auth.append(request.headers['authorization'])
        if len(seen_auth) == 1:
            raise httpx.ConnectError('SSL EOF', request=request)
        if len(seen_auth) == 2:
            return httpx.Response(503, json={'error': 'busy'})
        return httpx.Response(200, json={'choices': [{'message': {'content': content}}]})

    result = providers.assisted_parse('我想坐一会儿休息一下', demo_trip(), '2026-11-13', transport=httpx.MockTransport(respond))
    assert result['status'] == 'READY' and result['mode'] == 'LLM' and result['parameters']['minutes'] == 20
    assert len(seen_auth) == 3
    assert len(set(seen_auth)) == 3
