import copy
import json
from datetime import datetime, timezone

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app.itinerary import generate_itinerary,proposal_expired
from backend.app.deepseek import GuideError
from backend.app.seed import demo_trip
from backend.app.application import create_app


def model_plan():
    return {'summary': '广州一日游，按体力灵活停留。', 'weatherAdvice': '未查找到天气，请出发前核实。',
            'stops': [{'title': '广东省博物馆', 'kind': 'ATTRACTION', 'placeName': '广东省博物馆', 'address': '广州珠江新城', 'visitMinutes': 90, 'indoor': True, 'advice': '以常设展览为主，提前核实预约。'},
                      {'title': '花城广场', 'kind': 'ATTRACTION', 'placeName': '花城广场', 'address': '广州天河区', 'visitMinutes': 60, 'indoor': False, 'advice': '沿广场散步，遇雨可调整停留。'}],
            'tips': ['核实开放和预约要求。'], 'warnings': ['交通与票价待核实。']}


def transport_for(value, calls=None):
    def respond(request):
        if calls is not None:
            calls.append(request)
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(value)}}]})
    return httpx.MockTransport(respond)


def blank_trip():
    trip = demo_trip()
    trip['city'] = '广州'
    trip['days'][2]['stops'], trip['days'][2]['legs'] = [], []
    return trip


def test_planning_only_generation_does_not_send_budget_or_payment_context(monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY','sk-private-test')
    calls=[]
    generate_itinerary(blank_trip(),'2026-11-13',{'weather':{'status':'UNAVAILABLE'}},transport=transport_for(model_plan(),calls))
    context=json.loads(json.loads(calls[0].content)['messages'][1]['content'])
    assert 'budgetYuan' not in context


UNKNOWN = {'weather': {'temperatureC': None, 'sourceType': 'UNKNOWN', 'status': 'UNAVAILABLE'}, 'warnings': []}


@pytest.fixture(autouse=True)
def key(monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')


def test_blank_day_generates_server_scheduled_cards_without_mutating_trip():
    trip = blank_trip()
    before = copy.deepcopy(trip)
    result = generate_itinerary(trip, '2026-11-13', UNKNOWN, transport_for(model_plan()))
    assert result['isProposal'] is True
    assert len(result['stops']) == 2
    first, second = result['stops']
    assert first['status'] == second['status'] == 'PLANNED'
    assert first['sourceType'] == 'AI' and first['paidCents'] == 0
    assert first['estimatedCostCents'] is None and first['place']['lat'] is None
    end = datetime.fromisoformat(first['plannedEndAt'].replace('Z', '+00:00'))
    start = datetime.fromisoformat(second['plannedStartAt'].replace('Z', '+00:00'))
    assert (start - end).total_seconds() == 1800
    assert result['legs'][0]['durationMinutes'] is None
    assert result['legs'][0]['bufferMinutes'] == 30
    assert trip == before


def test_generation_schedules_real_travel_and_buffer_before_next_stop():
    def routes(trip,day):
        a,b=day['stops']
        return [{'id':'real-route','fromStopId':a['id'],'toStopId':b['id'],'mode':'TRANSIT',
                 'durationMinutes':47,'bufferMinutes':10,'sourceType':'PROVIDER','provider':'AMAP'}]
    result=generate_itinerary(blank_trip(),'2026-11-13',UNKNOWN,transport_for(model_plan()),travel_times=routes)
    a,b=result['stops']
    assert (datetime.fromisoformat(b['plannedStartAt'].replace('Z','+00:00'))-
            datetime.fromisoformat(a['plannedEndAt'].replace('Z','+00:00'))).total_seconds()==57*60
    assert result['legs'][0]['durationMinutes']==47
    assert result['timeline'][1]['plannedStartAt']==b['plannedStartAt']


def test_route_limit_error_is_a_readable_planning_error():
    def limited(trip,day):raise ValueError('一天最多支持查询10段交通，请减少地点。')
    with pytest.raises(GuideError) as caught:
        generate_itinerary(demo_trip(),'2026-11-13',UNKNOWN,transport_for(model_plan()),travel_times=limited)
    assert caught.value.status==422 and caught.value.code=='AI_TRAVEL_UNAVAILABLE'


def test_past_live_day_is_rejected_before_model_request(monkeypatch):
    trip=blank_trip();trip['dataMode']='LIVE';calls=[]
    monkeypatch.setattr('backend.app.itinerary.effective_now',lambda trip:datetime.fromisoformat('2026-11-14T10:00:00+08:00'))
    with pytest.raises(GuideError) as caught:generate_itinerary(trip,'2026-11-13',UNKNOWN,transport_for(model_plan(),calls))
    assert caught.value.code=='AI_SCHEDULE_EXPIRED' and not calls


def test_expired_cached_proposal_cannot_be_applied_but_paid_content_is_retained(tmp_path,monkeypatch):
    calls=[]
    app=create_app(database_url=f'sqlite:///{tmp_path / "expired-plan.sqlite3"}',data_dir=tmp_path,uploads_dir=tmp_path/'uploads',
                   demo_enabled=True,deepseek_transport=transport_for(model_plan(),calls))
    with TestClient(app) as client:
        auth=client.post('/api/auth/demo',json={'persona':'owner'}).json()['data'];client.headers['X-CSRF-Token']=auth['csrfToken']
        trip=client.post('/api/trips',json={'title':'广州行程','city':'广州','startDate':'2030-01-01','endDate':'2030-01-01','contextMode':'VISITOR'}).json()['data']
        url=f'/api/trips/{trip["id"]}/days/2030-01-01/ai-itinerary'
        response=client.post(url,json={'expectedVersion':1});assert response.status_code==200
        plan=response.json()['data'];count=len(calls)
        monkeypatch.setattr('backend.app.itinerary.effective_now',lambda trip:datetime.fromisoformat('2030-01-01T11:00:00+08:00'))
        assert proposal_expired(trip,plan)
        saved=client.post(url+'/'+plan['proposalId']+'/apply',json={'expectedVersion':1})
        assert saved.status_code==422 and saved.json()['error']['code']=='AI_PROPOSAL_TIME_EXPIRED'
        restored=client.get(url).json()['data']
        assert restored['status']=='AVAILABLE' and restored['result']['timeExpired'] is True
        assert restored['result']['summary']==plan['summary'] and len(calls)==count
        assert client.get(f'/api/trips/{trip["id"]}').json()['data']['days'][0]['stops']==[]


def test_long_route_shortens_visits_and_never_exceeds_end_of_day():
    trip=blank_trip();day=trip['days'][2];day['endAt']='2026-11-13T09:45:00Z'
    def routes(trip,day):
        a,b=day['stops']
        return [{'fromStopId':a['id'],'toStopId':b['id'],'mode':'WALK','durationMinutes':45,'bufferMinutes':10}]
    result=generate_itinerary(trip,'2026-11-13',UNKNOWN,transport_for(model_plan()),travel_times=routes)
    assert all(stop['durationMinutes']>=15 for stop in result['stops'])
    assert result['stops'][-1]['plannedEndAt']<=day['endAt']
    assert sum(stop['durationMinutes'] for stop in result['stops'])<150


def test_generated_and_saved_day_keeps_queried_travel_minutes(tmp_path,monkeypatch):
    from backend.tests.test_travel_times import upstream
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY','test-only')
    app=create_app(database_url=f'sqlite:///{tmp_path / "travel-ai.sqlite3"}',data_dir=tmp_path,uploads_dir=tmp_path/'uploads',
                   demo_enabled=True,deepseek_transport=transport_for(model_plan()),route_transport=upstream([]))
    with TestClient(app) as client:
        auth=client.post('/api/auth/demo',json={'persona':'owner'}).json()['data'];client.headers['X-CSRF-Token']=auth['csrfToken']
        trip=client.post('/api/trips',json={'title':'广州行程','city':'广州','startDate':'2030-01-01','endDate':'2030-01-01','contextMode':'VISITOR'}).json()['data']
        url=f'/api/trips/{trip["id"]}/days/2030-01-01/ai-itinerary'
        response=client.post(url,json={'expectedVersion':1});assert response.status_code==200
        plan=response.json()['data'];assert plan['legs'][0]['durationMinutes']==26
        a,b=plan['stops']
        assert (datetime.fromisoformat(b['plannedStartAt'].replace('Z','+00:00'))-datetime.fromisoformat(a['plannedEndAt'].replace('Z','+00:00'))).total_seconds()==36*60
        saved=client.post(url+'/'+plan['proposalId']+'/apply',json={'expectedVersion':1})
        assert saved.status_code==200
        day=saved.json()['data']['trip']['days'][0]
        assert day['legs'][0]['durationMinutes']==26 and day['stops'][1]['plannedStartAt']==b['plannedStartAt']


@pytest.mark.parametrize('change', [
    lambda value: value['stops'].append(copy.deepcopy(value['stops'][0])),
    lambda value: value['stops'][0].update(visitMinutes=10000),
    lambda value: value['stops'][0].update(estimatedCostCents=5000),
    lambda value: value['stops'][0].update(advice='<script>bad</script>'),
    lambda value: value['stops'][0].update(advice='门票已支付100元，请直接入场。'),
    lambda value: value['stops'][0].update(advice='预约成功，坐标23.12,113.32。'),
    lambda value: value['stops'][0].update(address='10:00入场，票价100元。'),
    lambda value: value['stops'][0].update(address='东经113.32，北纬23.12'),
])
def test_invalid_duplicate_or_fabricated_model_fields_are_rejected(change):
    value = model_plan()
    change(value)
    with pytest.raises(GuideError):
        generate_itinerary(blank_trip(), '2026-11-13', UNKNOWN, transport_for(value))


def test_total_visit_time_cannot_exceed_the_day_window():
    value = model_plan()
    value['stops'] = [{**copy.deepcopy(value['stops'][0]), 'placeName': f'地点{i}', 'title': f'地点{i}', 'visitMinutes': 180} for i in range(8)]
    with pytest.raises(GuideError):
        generate_itinerary(blank_trip(), '2026-11-13', UNKNOWN, transport_for(value))


def test_existing_day_uses_original_times_and_progress():
    trip = demo_trip()
    before = copy.deepcopy(trip)
    value = {'summary': '保留现有安排', 'weatherAdvice': '未知天气', 'stops': [{'stopId': 'silk', 'advice': '优先看核心展区。'}], 'tips': [], 'warnings': []}
    result = generate_itinerary(trip, '2026-11-13', UNKNOWN, transport_for(value))
    assert result['isProposal'] is False
    assert result['stops'] == trip['days'][2]['stops']
    assert result['stops'][2]['status'] == 'IN_PROGRESS'
    assert trip == before


def test_generation_apply_permissions_and_idempotent_save(tmp_path):
    calls=[]
    app = create_app(database_url=f'sqlite:///{tmp_path / "itinerary.sqlite3"}', demo_enabled=True,
                     data_dir=tmp_path, uploads_dir=tmp_path / 'uploads', deepseek_transport=transport_for(model_plan(),calls))
    with TestClient(app) as client:
        auth = client.post('/api/auth/demo', json={'persona': 'owner'}).json()['data']
        client.headers['X-CSRF-Token'] = auth['csrfToken']
        trip = client.post('/api/trips', json={'title': '广州出行', 'city': '广州', 'startDate': '2030-01-01', 'endDate': '2030-01-01', 'contextMode': 'VISITOR'}).json()['data']
        root = f'/api/trips/{trip["id"]}/days/2030-01-01/ai-itinerary'
        assert client.post(root, json={'expectedVersion': 9}).status_code == 409
        client.headers.pop('X-CSRF-Token')
        assert client.post(root, json={'expectedVersion': 1}).status_code == 403
        client.headers['X-CSRF-Token'] = auth['csrfToken']
        response = client.post(root, json={'expectedVersion': 1})
        assert response.status_code == 200, response.text
        proposal = response.json()['data']
        assert proposal['proposalId']
        generated_calls=len(calls)
        app.state.saved_ai.discard((trip['id'],'2030-01-01',1,'ITINERARY'))
        assert client.get(root).json()['data']['result']['proposalId']==proposal['proposalId']
        assert client.post(root,json={'expectedVersion':1}).json()['data']['proposalId']==proposal['proposalId']
        assert len(calls)==generated_calls
        assert client.get(f'/api/trips/{trip["id"]}').json()['data']['days'][0]['stops'] == []
        apply_url = root + f'/{proposal["proposalId"]}/apply'
        saved = client.post(apply_url, json={'expectedVersion': 1})
        assert saved.status_code == 200, saved.text
        result = saved.json()['data']['trip']
        assert result['version'] == 2 and len(result['days'][0]['stops']) == 2
        assert result['days'][0]['stops'][0]['sourceType'] == 'AI'
        for kind in ('GUIDE','ITINERARY'):app.state.saved_ai.discard((trip['id'],'2030-01-01',2,kind))
        restored=client.get(root+'?expectedVersion=2').json()['data']['result']
        assert restored['isProposal'] is False and restored['baseVersion']==2
        assert client.post(root,json={'expectedVersion':2}).status_code==200
        assert len(calls)==generated_calls
        assert client.post(apply_url, json={'expectedVersion': 1}).status_code == 200
        fake_apply = root + '/unknown/apply'
        assert client.post(fake_apply, json={'expectedVersion': 2}).status_code == 404
        # Generic simulation adoption must never consume an AI itinerary payload.
        generic = client.post(f'/api/trips/{trip["id"]}/simulations/{proposal["proposalId"]}/apply', json={'expectedVersion': 2, 'candidateId': 'wrong', 'acknowledgedWarnings': []})
        assert generic.status_code == 422
        other = client.post('/api/auth/demo', json={'persona': 'other'}).json()['data']
        client.headers['X-CSRF-Token'] = other['csrfToken']
        assert client.post(root, json={'expectedVersion': 2}).status_code == 404


def test_generation_rechecks_version_after_model_returns(tmp_path):
    from backend.app.database import Trip
    trip_id = None
    def respond(request):
        if 'tools' not in json.loads(request.content):
            with app.state.db() as db:
                row = db.get(Trip, trip_id)
                row.version += 1
                db.commit()
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(model_plan())}}]})
    app = create_app(database_url=f'sqlite:///{tmp_path / "race.sqlite3"}', demo_enabled=True,
                     data_dir=tmp_path, uploads_dir=tmp_path / 'uploads', deepseek_transport=httpx.MockTransport(respond))
    with TestClient(app) as client:
        auth = client.post('/api/auth/demo', json={'persona': 'owner'}).json()['data']
        client.headers['X-CSRF-Token'] = auth['csrfToken']
        trip = client.post('/api/trips', json={'title': '广州出行', 'city': '广州', 'startDate': '2030-01-01', 'endDate': '2030-01-01', 'contextMode': 'VISITOR'}).json()['data']
        trip_id = trip['id']
        response = client.post(f'/api/trips/{trip_id}/days/2030-01-01/ai-itinerary', json={'expectedVersion': 1})
        assert response.status_code == 409
        assert client.get(f'/api/trips/{trip_id}').json()['data']['days'][0]['stops'] == []


def test_total_timeout_bounds_itinerary_generation_including_retry():
    import time as _time
    calls = []
    def slow_invalid(request):
        calls.append(request)
        _time.sleep(0.16)
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': '{"summary":"incomplete"}'}}]})
    with pytest.raises(GuideError) as caught:
        generate_itinerary(blank_trip(), '2026-11-13', UNKNOWN, httpx.MockTransport(slow_invalid), total_timeout=0.12)
    assert caught.value.status == 504 and caught.value.code == 'DEEPSEEK_TIMEOUT'
    assert '超时' in caught.value.message
    assert len(calls) == 1

    retry_calls = []
    def slow_across_two_attempts(request):
        retry_calls.append(request)
        _time.sleep(0.11)
        if len(retry_calls) == 1:
            return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': '{"summary":"bad"}'}}]})
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(model_plan())}}]})
    with pytest.raises(GuideError) as caught2:
        generate_itinerary(blank_trip(), '2026-11-13', UNKNOWN, httpx.MockTransport(slow_across_two_attempts), total_timeout=0.18)
    assert caught2.value.status == 504 and caught2.value.code == 'DEEPSEEK_TIMEOUT'
    assert len(retry_calls) == 2


@pytest.mark.parametrize('payload', [
    {'choices': [{'finish_reason': 'length', 'message': {'content': json.dumps(model_plan())}}]},
    {'choices': [{'finish_reason': 'stop', 'message': {'content': '{"summary":"被截断的JSON'}}]},
])
def test_incomplete_itinerary_output_gives_distinct_message_from_timeout(payload):
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json=payload))
    with pytest.raises(GuideError) as caught:
        generate_itinerary(blank_trip(), '2026-11-13', UNKNOWN, transport)
    assert caught.value.status == 502 and caught.value.code == 'AI_ITINERARY_INVALID'
    assert '输出不完整' in caught.value.message and '超时' not in caught.value.message


def test_http_ai_itinerary_enforces_shared_total_timeout_without_mutating_trip(tmp_path):
    import time as _time
    def slow_gateway(request):
        _time.sleep(0.14)
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(model_plan())}}]})
    app = create_app(database_url=f'sqlite:///{tmp_path / "timeout.sqlite3"}', demo_enabled=True,
                     data_dir=tmp_path, uploads_dir=tmp_path / 'uploads',
                     deepseek_transport=httpx.MockTransport(slow_gateway), ai_total_timeout=0.20)
    with TestClient(app) as client:
        auth = client.post('/api/auth/demo', json={'persona': 'owner'}).json()['data']
        client.headers['X-CSRF-Token'] = auth['csrfToken']
        trip = client.post('/api/trips', json={'title': '南京测试', 'city': '南京', 'startDate': '2030-01-01', 'endDate': '2030-01-01', 'contextMode': 'VISITOR'}).json()['data']
        before = client.get(f'/api/trips/{trip["id"]}').json()['data']
        res = client.post(f'/api/trips/{trip["id"]}/days/2030-01-01/ai-itinerary', json={'expectedVersion': 1})
        assert res.status_code == 504
        assert res.json()['error']['code'] == 'DEEPSEEK_TIMEOUT'
        assert '超时' in res.json()['error']['message']
        assert client.get(f'/api/trips/{trip["id"]}').json()['data'] == before


def test_vague_meal_or_rest_place_names_are_rejected_and_corrected_to_specific_venues():
    vague = model_plan()
    vague['stops'] = [
        {'title': '大巴扎附近餐厅', 'kind': 'MEAL', 'placeName': '大巴扎附近餐厅', 'address': '乌鲁木齐天山区', 'visitMinutes': 60, 'indoor': True, 'advice': '品尝手抓饭与烤肉。'},
        {'title': '二道桥周边休息', 'kind': 'REST', 'placeName': '二道桥周边休息', 'address': '乌鲁木齐天山区', 'visitMinutes': 30, 'indoor': True, 'advice': '稍作休息。'},
    ]
    concrete = model_plan()
    concrete['stops'] = [
        {'title': '阿凡提和田烧烤乐园', 'kind': 'MEAL', 'placeName': '阿凡提和田烧烤乐园', 'address': '乌鲁木齐市天山区解放南路', 'visitMinutes': 60, 'indoor': True, 'advice': '品尝本地风味餐，提前核实营业时间。'},
        {'title': '新疆国际大巴扎观光塔', 'kind': 'ATTRACTION', 'placeName': '新疆国际大巴扎观光塔', 'address': '乌鲁木齐市天山区解放南路8号', 'visitMinutes': 45, 'indoor': True, 'advice': '登塔俯瞰街区，提前核实开放情况。'},
    ]
    calls = []
    def respond(request):
        calls.append(request)
        chosen = vague if len(calls) == 1 else concrete
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(chosen, ensure_ascii=False)}}]})

    result = generate_itinerary(blank_trip(), '2026-11-13', UNKNOWN, transport=httpx.MockTransport(respond))
    assert len(calls) == 2
    assert [s['title'] for s in result['stops']] == ['阿凡提和田烧烤乐园', '新疆国际大巴扎观光塔']
    assert all(s['place']['address'] for s in result['stops'])

    with pytest.raises(GuideError) as caught:
        generate_itinerary(blank_trip(), '2026-11-13', UNKNOWN, transport=transport_for(vague))
    assert caught.value.code == 'AI_ITINERARY_INVALID'


def test_soft_free_and_walk_wording_and_240min_visit_are_accepted_cleanly():
    value = model_plan()
    value['stops'][0].update(
        title='沙面岛漫步',
        placeName='沙面岛',
        address='广州市荔湾区沙面大街一带',
        visitMinutes=240,
        advice='欧陆风情建筑群，免费开放且无需预约，适合拍照。',
    )
    value['stops'][1].update(
        title='广东省博物馆',
        placeName='广东省博物馆',
        address='广州市天河区珠江东路2号',
        visitMinutes=120,
        advice='免票入场，建议提前关注放票通知。',
    )
    plan = generate_itinerary(blank_trip(), '2026-11-13', UNKNOWN, transport_for(value))
    assert len(plan['stops']) == 2
    assert plan['stops'][0]['durationMinutes'] == 240
    assert '免费' not in plan['stops'][0]['notes']
    assert '无需预约' not in plan['stops'][0]['notes']
    assert '免票' not in plan['stops'][1]['notes']


def test_harmless_extra_metadata_and_reason_alias_from_deepseek_are_normalized():
    value = {
        'city': '东莞',
        'date': '2026-12-16',
        'pace': 'NORMAL',
        'weatherNote': '小雨，11-16°C，以室内景点为主，备伞',
        'timeCheck': '2站，合计210<=720',
        'walkNote': '总步行控制合理',
        'stops': [
            {'title': '东莞可园博物馆', 'placeName': '东莞可园博物馆', 'address': '东莞市莞城街道可园路32号', 'visitMinutes': 90, 'reason': '岭南四大名园之一，雨天游览别有韵味'},
            {'title': '鸦片战争博物馆', 'placeName': '鸦片战争博物馆', 'address': '东莞市虎门镇解放路113号', 'visitMinutes': 90, 'reason': '大型室内展馆，历史陈列丰富'},
        ],
    }
    plan = generate_itinerary(blank_trip(), '2026-11-13', UNKNOWN, transport_for(value))
    assert len(plan['stops']) == 2
    assert '岭南四大名园' in plan['stops'][0]['notes']
    assert '小雨' in plan['weatherAdvice']


def test_concurrent_multi_day_ai_itinerary_generation_runs_in_parallel_without_lock_collision(tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    import threading

    barrier = threading.Barrier(2)

    def respond(request):
        body = json.loads(request.content)
        if 'tools' in body:
            return httpx.Response(502, json={'error': 'skip weather in concurrency test'})
        ctx = json.loads(body['messages'][1]['content'])
        req_date = ctx['date']
        # Proves both dates execute concurrently rather than serializing on a singleflight or DB lock.
        barrier.wait(timeout=5.0)
        plan = model_plan()
        plan['summary'] = f'广州 {req_date} 专属一日行程。'
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(plan, ensure_ascii=False)}}]})

    app = create_app(
        database_url=f'sqlite:///{tmp_path / "concurrent-days.sqlite3"}',
        demo_enabled=True,
        data_dir=tmp_path / 'data',
        uploads_dir=tmp_path / 'uploads',
        deepseek_transport=httpx.MockTransport(respond),
    )
    with TestClient(app) as client:
        auth = client.post('/api/auth/demo', json={'persona': 'owner'}).json()['data']
        client.headers['X-CSRF-Token'] = auth['csrfToken']
        trip = client.post('/api/trips', json={
            'title': '广州五日并发测试', 'city': '广州',
            'startDate': '2030-05-01', 'endDate': '2030-05-05', 'contextMode': 'VISITOR',
        }).json()['data']
        tid = trip['id']
        cookies = dict(client.cookies)
        headers = {'X-CSRF-Token': auth['csrfToken']}

        def generate_day(day_date: str):
            with TestClient(app) as worker:
                worker.cookies.update(cookies)
                worker.headers.update(headers)
                return worker.post(f'/api/trips/{tid}/days/{day_date}/ai-itinerary', json={'expectedVersion': 1})

        with ThreadPoolExecutor(max_workers=2) as pool:
            f1 = pool.submit(generate_day, '2030-05-01')
            f2 = pool.submit(generate_day, '2030-05-02')
            r1, r2 = f1.result(), f2.result()

        assert r1.status_code == 200, r1.text
        assert r2.status_code == 200, r2.text
        d1, d2 = r1.json()['data'], r2.json()['data']
        assert d1['date'] == '2030-05-01' and '2030-05-01' in d1['summary']
        assert d2['date'] == '2030-05-02' and '2030-05-02' in d2['summary']
        assert d1['proposalId'] != d2['proposalId']

        # Both saved proposals remain intact and isolated on subsequent reads
        g1 = client.get(f'/api/trips/{tid}/days/2030-05-01/ai-itinerary').json()['data']['result']
        g2 = client.get(f'/api/trips/{tid}/days/2030-05-02/ai-itinerary').json()['data']['result']
        assert g1['proposalId'] == d1['proposalId'] and '2030-05-01' in g1['summary']
        assert g2['proposalId'] == d2['proposalId'] and '2030-05-02' in g2['summary']


def test_guangzhou_timeout_returns_a_reusable_preview_and_never_auto_saves(tmp_path, monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'test')
    def slow(req):
        raise httpx.ReadTimeout('simulated outage')
    app = create_app(database_url=f'sqlite:///{tmp_path / "offline.db"}', demo_enabled=True,
                     data_dir=tmp_path, uploads_dir=tmp_path / 'uploads',
                     deepseek_transport=httpx.MockTransport(slow))
    with TestClient(app) as c:
        c.headers['X-CSRF-Token'] = c.post('/api/auth/demo', json={'persona':'owner'}).json()['data']['csrfToken']
        trip = c.post('/api/trips', json={'title':'广州','city':'广州市','startDate':'2030-01-01',
                      'endDate':'2030-01-03','contextMode':'VISITOR'}).json()['data']
        path = '/api/trips/'+trip['id']
        root = path+'/days/2030-01-01/ai-itinerary'
        proposal = c.post(root,json={'expectedVersion':1}).json()['data']
        assert proposal['provider']=='LOCAL' and len(proposal['stops'])==3
        assert not c.get(path).json()['data']['days'][0]['stops']
        assert c.get(root).json()['data']['result']['proposalId']==proposal['proposalId']
        refreshed=c.post(root,json={'expectedVersion':1,'refresh':True}).json()['data']
        assert refreshed['refreshFailed'] and refreshed['proposalId']==proposal['proposalId']
        saved=c.post(root+'/'+proposal['proposalId']+'/apply',json={'expectedVersion':1})
        assert saved.status_code==200, saved.text
        assert c.get(path).json()['data']['days'][0]['stops'][0]['title']=='荔湾湖公园'


@pytest.mark.parametrize("failure", ["limited","broken","route"])
def test_recovery_and_sibling_versions(tmp_path, monkeypatch, failure):
    monkeypatch.setenv('DEEPSEEK_API_KEY','test')
    calls=[]
    def gateway(req):
        calls.append(req)
        if failure=='limited':
            return httpx.Response(429)
        if failure=='broken':
            return httpx.Response(200,content=b'{')
        return httpx.Response(200,json={'choices':[{'finish_reason':'stop','message':{'content':json.dumps(model_plan())}}]})
    def offline(*args, **kwargs):
        raise httpx.ReadTimeout('map offline')
    monkeypatch.setattr('backend.app.travel_times.TravelTimes.for_day',offline)
    app=create_app(database_url=f'sqlite:///{tmp_path / "sibling.db"}',demo_enabled=True,
                   data_dir=tmp_path,uploads_dir=tmp_path/'uploads',deepseek_transport=httpx.MockTransport(gateway))
    app.state.weather_search.search=lambda *a,**kw:None
    with TestClient(app) as c:
        c.headers['X-CSRF-Token']=c.post('/api/auth/demo',json={'persona':'owner'}).json()['data']['csrfToken']
        trip=c.post('/api/trips',json={'title':'广州','city':'广州','startDate':'2030-01-01',
                     'endDate':'2030-01-03','contextMode':'VISITOR'}).json()['data']
        path='/api/trips/'+trip['id']
        roots=[path+f'/days/2030-01-0{n}/ai-itinerary' for n in (1,2,3)]
        plans=[c.post(url,json={'expectedVersion':1}).json()['data'] for url in roots]
        assert plans[0]['provider']==('DEEPSEEK' if failure=='route' else 'LOCAL')
        count=len(calls)
        for i in (0,1):
            saved=c.get(roots[i]).json()['data']['result']
            assert saved['proposalId']==plans[i]['proposalId'] and saved['baseVersion']==i+1
            r=c.post(roots[i]+'/'+saved['proposalId']+'/apply',json={'expectedVersion':i+1})
            assert r.status_code==200,r.text
        assert c.get(roots[2]).json()['data']['result']['baseVersion']==3
        assert len(calls)==count
        r=c.patch(path+'/preferences',json={'expectedVersion':3,'maxWalkMeters':5000})
        assert r.status_code==200
        assert c.get(roots[2]).json()['data']['status']=='NOT_GENERATED'
        assert c.post(roots[2]+'/'+plans[2]['proposalId']+'/apply',json={'expectedVersion':4}).status_code==409
