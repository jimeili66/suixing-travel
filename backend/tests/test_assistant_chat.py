"""Unit tests for POST /api/trips/{trip_id}/assistant (all HTTP mocked)."""
from __future__ import annotations

import json

import httpx
from fastapi.testclient import TestClient

from backend.app.application import create_app


def _make_app(tmp_path, responder):
    return create_app(
        database_url=f'sqlite:///{tmp_path / "assistant.sqlite3"}',
        demo_enabled=True,
        data_dir=tmp_path / 'data',
        uploads_dir=tmp_path / 'uploads',
        deepseek_transport=httpx.MockTransport(responder),
    )


def _auth_demo_trip(client: TestClient):
    auth = client.post('/api/auth/demo', json={'persona': 'owner'}).json()['data']
    client.headers['X-CSRF-Token'] = auth['csrfToken']
    trip = client.get('/api/trips').json()['data'][0]
    full = client.get(f'/api/trips/{trip["id"]}').json()['data']
    return full


def test_assistant_greeting_and_history_capping(tmp_path, monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-test-assistant')
    captured: list[dict] = []

    def respond(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        captured.append(body)
        return httpx.Response(200, json={
            'choices': [{'message': {'content': json.dumps({
                'reply': '你好！今天在杭州安排了西湖与丝绸博物馆，附近河坊街有不少地道杭帮菜。',
                'suggestedAction': None,
            }, ensure_ascii=False)}}],
        })

    app = _make_app(tmp_path, respond)
    with TestClient(app) as client:
        trip = _auth_demo_trip(client)
        # Send 16 history messages; backend must cap to last 12 (6 turns)
        history = [
            {'role': 'user' if i % 2 == 0 else 'assistant', 'content': f'第{i}条对话'}
            for i in range(16)
        ]
        resp = client.post(
            f'/api/trips/{trip["id"]}/assistant',
            json={'date': '2026-11-13', 'text': '你好，附近有什么好吃的？', 'history': history},
        )
        assert resp.status_code == 200
        data = resp.json()['data']
        assert '你好' in data['reply']
        assert data['suggestedAction'] is None
        assert data['model'] == 'deepseek-flash'

        # System + context user + context ack + 12 history + 1 current user = 16 messages
        msgs = captured[0]['messages']
        assert len(msgs) == 16
        assert '第0条对话' not in json.dumps(msgs, ensure_ascii=False)
        assert '第15条对话' in json.dumps(msgs, ensure_ascii=False)
        assert 'password' not in msgs[1]['content'].lower()


def test_assistant_replace_stop_validates_target_and_maps_fields(tmp_path, monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-test-assistant')

    def respond(req: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={
            'choices': [{'message': {'content': json.dumps({
                'reply': '可以把雷峰夕照换成室内的杭州工艺美术博物馆，雨天游览更舒适。',
                'suggestedAction': {
                    'type': 'REPLACE_STOP',
                    'label': '一键替换为「杭州工艺美术博物馆」',
                    'targetStopId': 'leifeng',
                    'replacement': {
                        'title': '杭州工艺美术博物馆',
                        'placeName': '杭州工艺美术博物馆',
                        'address': '杭州市拱墅区小河路334号',
                        'category': 'SIGHT',
                        'indoor': True,
                        'durationMinutes': 90,
                        'summary': '大型室内历史文化展馆，适合雨天参观。',
                    },
                },
            }, ensure_ascii=False)}}],
        })

    app = _make_app(tmp_path, respond)
    with TestClient(app) as client:
        trip = _auth_demo_trip(client)
        resp = client.post(
            f'/api/trips/{trip["id"]}/assistant',
            json={'date': '2026-11-13', 'text': '帮我把雷峰塔换成附近的室内景点'},
        )
        assert resp.status_code == 200
        action = resp.json()['data']['suggestedAction']
        assert action is not None
        assert action['type'] == 'REPLACE_STOP'
        assert action['targetStopId'] == 'leifeng'
        assert action['replacement']['title'] == '杭州工艺美术博物馆'
        assert action['replacement']['category'] == 'SIGHT'
        assert action['replacement']['kind'] == 'ATTRACTION'
        assert action['replacement']['indoor'] is True
        assert action['replacement']['durationMinutes'] == 90


def test_assistant_drops_invalid_or_completed_target_stop_id_gracefully(tmp_path, monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-test-assistant')

    payloads = [
        {
            'reply': '建议替换不存在的节点。',
            'suggestedAction': {
                'type': 'REPLACE_STOP',
                'label': '替换',
                'targetStopId': 'hallucinated-stop-id',
                'replacement': {'title': '某室内馆', 'placeName': '某室内馆', 'address': '某路1号'},
            },
        },
        {
            'reply': '建议替换进行中的丝绸博物馆。',
            'suggestedAction': {
                'type': 'REPLACE_STOP',
                'label': '替换',
                'targetStopId': 'silk',  # IN_PROGRESS in demo_trip
                'replacement': {'title': '某室内馆', 'placeName': '某室内馆', 'address': '某路1号'},
            },
        },
        {
            'reply': '可以先按延后 30 分钟推演看看。',
            'suggestedAction': {
                'type': 'SIMULATE',
                'label': '按此方案推演',
                'eventType': 'REST',
                'minutes': 25,
                'text': '原地休息 25 分钟',
            },
        },
    ]
    idx = {'n': 0}

    def respond(req: httpx.Request) -> httpx.Response:
        body = payloads[idx['n']]
        idx['n'] += 1
        return httpx.Response(200, json={'choices': [{'message': {'content': json.dumps(body, ensure_ascii=False)}}]})

    app = _make_app(tmp_path, respond)
    with TestClient(app) as client:
        trip = _auth_demo_trip(client)
        r1 = client.post(f'/api/trips/{trip["id"]}/assistant', json={'date': '2026-11-13', 'text': '换掉不存在的点'})
        assert r1.status_code == 200
        assert r1.json()['data']['reply'] == '建议替换不存在的节点。'
        assert r1.json()['data']['suggestedAction'] is None

        r2 = client.post(f'/api/trips/{trip["id"]}/assistant', json={'date': '2026-11-13', 'text': '换掉丝绸博物馆'})
        assert r2.status_code == 200
        assert r2.json()['data']['suggestedAction'] is None

        r3 = client.post(f'/api/trips/{trip["id"]}/assistant', json={'date': '2026-11-13', 'text': '想歇会儿'})
        assert r3.status_code == 200
        assert r3.json()['data']['suggestedAction']['type'] == 'SIMULATE'
        assert r3.json()['data']['suggestedAction']['eventType'] == 'PAUSE'
        assert r3.json()['data']['suggestedAction']['minutes'] == 25


def test_assistant_missing_key_returns_503_and_other_user_returns_404(tmp_path, monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', '')
    app = _make_app(tmp_path, lambda req: httpx.Response(500))
    with TestClient(app) as client:
        trip = _auth_demo_trip(client)
        r = client.post(f'/api/trips/{trip["id"]}/assistant', json={'date': '2026-11-13', 'text': '你好'})
        assert r.status_code == 503
        assert r.json()['error']['code'] == 'DEEPSEEK_NOT_CONFIGURED'

        # Non-member cannot access another user's trip assistant
        other = client.post('/api/auth/demo', json={'persona': 'other'}).json()['data']
        client.headers['X-CSRF-Token'] = other['csrfToken']
        r_other = client.post(f'/api/trips/{trip["id"]}/assistant', json={'date': '2026-11-13', 'text': '你好'})
        assert r_other.status_code == 404


def test_assistant_confirm_itinerary(tmp_path,monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY','mock')
    plan = dict(type='PLAN_TRIP', city='北京', startDate='2030-12-20',
                days=[[['天安门广场',60],['故宫',120]],[['长城',120]],[['颐和园',120]],
                      [['天坛',90]],[['国家博物馆',90]]])
    def respond(req):
        content = json.dumps({'reply':'已准备好','suggestedAction':plan})
        return httpx.Response(200,json={'choices':[{'message':{'content':content}}]})
    app=_make_app(tmp_path,respond)
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY','')
    with TestClient(app) as client:
        original=_auth_demo_trip(client)
        def ask(trip):
            result=client.post('/api/trips/'+trip['id']+'/assistant',json={
                'date':trip['days'][0]['date'],'text':'20号开始，帮我排进去'})
            assert result.status_code==200,result.text
            return result.json()['data']
        def confirm(data):
            return client.post('/api/home/routes/'+data['suggestedAction']['token']+'/confirm')
        first=ask(original)
        assert '故宫' in first['reply'] and '独立' in first['reply']
        saved=confirm(first)
        assert saved.status_code==200,saved.text
        assert confirm(first).status_code==409
        target=saved.json()['data']['id']
        assert target!=original['id']
        result=client.get('/api/trips/'+target).json()['data']
        assert result['city']=='北京' and len(result['days'])==5
        assert result['days'][0]['stops'][1]['title']=='故宫'
        assert client.get('/api/trips/'+original['id']).json()['data']['version']==original['version']
        draft=client.post('/api/trips',json=dict(title='北京空行程',city='北京',startDate='2030-12-20',endDate='2030-12-24')).json()['data']
        second=ask(draft)
        stale=ask(draft)
        assert '当前空行程' in second['reply']
        assert confirm(second).json()['data']['id']==draft['id']
        assert confirm(stale).status_code==409
        assert client.get('/api/trips/'+draft['id']).json()['data']['days'][4]['stops'][0]['title']=='国家博物馆'
        plan['startDate']='2020-12-20'
        assert client.post('/api/trips/'+target+'/assistant',json={'date':'2030-12-20','text':'排入'}).status_code==422
