from copy import deepcopy
from datetime import datetime,timedelta,timezone
import importlib

import pytest
from fastapi.testclient import TestClient

from backend.app import deepseek
from backend.app.application import create_app


def cache_class():return importlib.import_module('backend.app.saved_ai').SavedAI


def test_saved_results_survive_restart_are_copied_and_never_return_stale_weather(tmp_path):
    now=datetime(2026,11,16,tzinfo=timezone.utc)
    cache=cache_class()(tmp_path,clock=lambda:now)
    key=('trip','2026-11-17',1,'GUIDE')
    result={'tripId':'trip','date':key[1],'baseVersion':1,'summary':'攻略',
            'weather':{'temperatureC':20},'weatherAdvice':'天气建议'}
    cache.put(key,result)
    stored=cache_class()(tmp_path,clock=lambda:now+timedelta(minutes=5)).get(key)
    assert stored['cached'] is True and stored['weather']['temperatureC']==20
    stored['summary']='修改'
    assert cache.get(key)['summary']=='攻略'
    later=cache_class()(tmp_path,clock=lambda:now+timedelta(days=2)).get(key)
    assert later['summary']=='攻略' and later['weather'] is None and later['weatherAdvice']==''
    assert later['weatherInvalidated'] is True
    assert cache.get(('other',key[1],1,'GUIDE')) is None
    assert cache.get(('trip',key[1],2,'GUIDE')) is None


def test_saved_result_must_match_trip_date_version_and_malformed_files_are_misses(tmp_path):
    cache=cache_class()(tmp_path)
    key=('trip','2026-11-17',1,'GUIDE')
    with pytest.raises(ValueError):cache.put(key,{'tripId':'other','date':key[1],'baseVersion':1})
    cache.put(key,{'tripId':'trip','date':key[1],'baseVersion':1})
    next(tmp_path.glob('*.json')).write_text('{broken',encoding='utf-8')
    assert cache.get(key) is None


def install_guide_stub(monkeypatch):
    calls=[]
    def generate(trip,date,conditions,transport=None):
        calls.append((trip['id'],date))
        return {'provider':'DEEPSEEK','model':'test','tripId':trip['id'],'date':date,'baseVersion':trip['version'],
                'generatedAt':datetime.now(timezone.utc).isoformat(),'summary':'已生成攻略','timeline':[],
                'weather':conditions['weather'],'weatherAdvice':'天气建议','tips':[],'warnings':[],'dataMode':trip['dataMode']}
    monkeypatch.setattr(deepseek,'generate_guide',generate)
    monkeypatch.setenv('DEEPSEEK_API_KEY','test-key')
    return calls


def test_default_generation_reuses_saved_result_after_restart_and_refresh_is_explicit(tmp_path,monkeypatch):
    calls=install_guide_stub(monkeypatch)
    arguments=dict(database_url=f'sqlite:///{tmp_path / "saved.sqlite3"}',demo_enabled=True,data_dir=tmp_path,uploads_dir=tmp_path/'uploads')
    app=create_app(**arguments)
    app.state.weather_search.search=lambda *args,**kwargs:None
    with TestClient(app) as client:
        auth=client.post('/api/auth/demo',json={'persona':'owner'}).json()['data']
        client.headers['X-CSRF-Token']=auth['csrfToken']
        trip=client.get('/api/trips').json()['data'][0]
        url=f'/api/trips/{trip["id"]}/days/2026-11-13/ai-guide'
        assert client.get(url+'?expectedVersion=1').json()['data']['status']=='NOT_GENERATED'
        first=client.post(url,json={'expectedVersion':1})
        assert first.status_code==200,first.text
        for _ in range(6):
            response=client.post(url,json={'expectedVersion':1})
            assert response.status_code==200 and response.json()['data']['cached'] is True
        assert len(calls)==1
        cookies=dict(client.cookies)
    app2=create_app(**arguments)
    app2.state.weather_search.search=lambda *args,**kwargs:None
    with TestClient(app2) as client:
        client.cookies.update(cookies);client.headers['X-CSRF-Token']=auth['csrfToken']
        assert client.get(url).json()['data']['status']=='AVAILABLE'
        assert client.post(url,json={'expectedVersion':1}).json()['data']['cached'] is True
        assert len(calls)==1
        refreshed=client.post(url,json={'expectedVersion':1,'refresh':True})
        assert refreshed.status_code==200,refreshed.text
        assert len(calls)==2
        assert client.get(url+'?expectedVersion=99').status_code==409
        other=client.post('/api/auth/demo',json={'persona':'other'}).json()['data']
        client.headers['X-CSRF-Token']=other['csrfToken']
        assert client.get(url).status_code==404


def test_unchanged_guide_can_be_read_without_key_but_version_change_is_a_miss(tmp_path,monkeypatch):
    calls=install_guide_stub(monkeypatch)
    app=create_app(database_url=f'sqlite:///{tmp_path / "version.sqlite3"}',demo_enabled=True,data_dir=tmp_path,uploads_dir=tmp_path/'uploads')
    app.state.weather_search.search=lambda *args,**kwargs:None
    with TestClient(app) as client:
        auth=client.post('/api/auth/demo',json={'persona':'owner'}).json()['data'];client.headers['X-CSRF-Token']=auth['csrfToken']
        trip=client.get('/api/trips').json()['data'][0]
        root=f'/api/trips/{trip["id"]}'
        url=root+'/days/2026-11-13/ai-guide'
        assert client.post(url,json={'expectedVersion':1}).status_code==200
        monkeypatch.setenv('DEEPSEEK_API_KEY','')
        assert client.post(url,json={'expectedVersion':1}).status_code==200
        result=client.patch(root,json={'expectedVersion':1,'title':'新行程名称'})
        assert result.status_code==200,result.text
        assert client.get(url).json()['data']['status']=='NOT_GENERATED'
        assert len(calls)==1


def test_overlapping_requests_share_one_model_generation(tmp_path,monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    calls=install_guide_stub(monkeypatch)
    original=deepseek.generate_guide
    entered,release=Event(),Event()
    def delayed(*args,**kwargs):
        entered.set();assert release.wait(3)
        return original(*args,**kwargs)
    monkeypatch.setattr(deepseek,'generate_guide',delayed)
    app=create_app(database_url=f'sqlite:///{tmp_path / "parallel.sqlite3"}',demo_enabled=True,data_dir=tmp_path,uploads_dir=tmp_path/'uploads')
    app.state.weather_search.search=lambda *args,**kwargs:None
    with TestClient(app) as client:
        auth=client.post('/api/auth/demo',json={'persona':'owner'}).json()['data'];client.headers['X-CSRF-Token']=auth['csrfToken']
        trip=client.get('/api/trips').json()['data'][0]
        url=f'/api/trips/{trip["id"]}/days/2026-11-13/ai-guide'
        with ThreadPoolExecutor(max_workers=2) as pool:
            first=pool.submit(client.post,url,json={'expectedVersion':1})
            assert entered.wait(3)
            second=pool.submit(client.post,url,json={'expectedVersion':1})
            release.set()
            responses=[first.result(),second.result()]
        assert all(response.status_code==200 for response in responses)
        assert len(calls)==1


def test_saved_ai_flight_epoch_prevents_cancelled_or_superseded_write(tmp_path):
    cache=cache_class()(tmp_path)
    key=('trip','2026-11-17',1,'ITINERARY')
    role1,flight1=cache.acquire_flight(key)
    assert role1=='owner'
    role2,flight2=cache.acquire_flight(key,supersede=True)
    assert role2=='owner' and flight1.cancelled.is_set() and flight2.epoch>flight1.epoch
    fresh={'tripId':'trip','date':key[1],'baseVersion':1,'summary':'FRESH_RETRY'}
    old={'tripId':'trip','date':key[1],'baseVersion':1,'summary':'OLD_CANCELLED'}
    assert cache.commit_flight(key,flight2,fresh)['summary']=='FRESH_RETRY'
    assert cache.commit_flight(key,flight1,old) is None
    assert cache.get(key)['summary']=='FRESH_RETRY'


def test_cancelled_http_generation_never_persists_or_overwrites_immediate_retry(tmp_path,monkeypatch):
    import json,socket,sqlite3,threading,time
    import httpx,uvicorn

    monkeypatch.setenv('DEEPSEEK_API_KEY','sk-mock-only')
    monkeypatch.setenv('DEEPSEEK_MODEL','mock-gateway')
    monkeypatch.setenv('DEEPSEEK_BASE_URL','https://api.deepseek.com')

    state={'calls':0}
    def mock_gateway(req):
        body=json.loads(req.content.decode('utf-8'))
        if body.get('tools'):
            return httpx.Response(200,json={'choices':[{'finish_reason':'stop','message':{'content':'{}'}}]})
        state['calls']+=1
        n=state['calls']
        if n in (1,2):
            time.sleep(0.7)
            payload={'summary':f'OLD_CANCELLED_{n}','weatherAdvice':'未知天气。',
                     'stops':[{'title':'西湖','kind':'ATTRACTION','placeName':'西湖','address':'杭州','visitMinutes':60,'indoor':False,'advice':'旧建议'},
                              {'title':'灵隐寺','kind':'ATTRACTION','placeName':'灵隐寺','address':'杭州','visitMinutes':60,'indoor':True,'advice':'旧建议'}]
                     if 'availableMinutes' in body['messages'][1]['content']
                     else [{'stopId':'silk','advice':f'OLD_ADVICE_{n}'}],
                     'tips':[],'warnings':[]}
        else:
            time.sleep(0.08)
            payload={'summary':'FRESH_RETRY_RESULT','weatherAdvice':'未知天气。',
                     'stops':[{'stopId':'silk','advice':'FRESH_ADVICE'}],
                     'tips':[],'warnings':[]}
        return httpx.Response(200,json={'choices':[{'finish_reason':'stop','message':{'content':json.dumps(payload,ensure_ascii=False)}}]})

    sock=socket.socket();sock.bind(('127.0.0.1',0));port=sock.getsockname()[1];sock.close()
    db_path=tmp_path/'cancel.sqlite3'
    app=create_app(database_url=f'sqlite:///{db_path}',demo_enabled=True,data_dir=tmp_path,uploads_dir=tmp_path/'uploads',
                   allowed_origins=[f'http://127.0.0.1:{port}'],deepseek_transport=httpx.MockTransport(mock_gateway),
                   route_transport=httpx.MockTransport(lambda req:httpx.Response(200,json={'status':'0'})))
    server=uvicorn.Server(uvicorn.Config(app,host='127.0.0.1',port=port,log_level='error'))
    thread=threading.Thread(target=server.run,daemon=True);thread.start()
    try:
        for _ in range(60):
            try:
                if httpx.get(f'http://127.0.0.1:{port}/api/health',timeout=0.2).status_code==200:break
            except Exception:time.sleep(0.05)

        with httpx.Client(base_url=f'http://127.0.0.1:{port}',timeout=5.0) as client:
            auth=client.post('/api/auth/demo',json={'persona':'owner'}).json()['data']
            csrf=auth['csrfToken']
            trip_id=client.get('/api/trips').json()['data'][0]['id']

            # 1) Blank day: cancel mid-flight -> wait past late finish -> refresh/reopen must stay NOT_GENERATED and DB/disk clean
            blank_url=f'/api/trips/{trip_id}/days/2026-11-14/ai-itinerary'
            with pytest.raises(httpx.TimeoutException):
                client.post(blank_url,json={'expectedVersion':1},headers={'X-CSRF-Token':csrf},timeout=0.15)
            time.sleep(0.85)
            reopen=client.get(blank_url+'?expectedVersion=1').json()['data']
            assert reopen['status']=='NOT_GENERATED' and reopen['result'] is None
            assert list((tmp_path/'saved-ai').glob('*.json'))==[]
            with sqlite3.connect(db_path) as conn:
                assert conn.execute('SELECT COUNT(*) FROM simulations').fetchone()[0]==0

            # 2) Populated day: cancel slow Req 1 -> immediately retry Req 2 -> Req 2 gets fresh result and late Req 1 never overwrites
            day_url=f'/api/trips/{trip_id}/days/2026-11-13/ai-itinerary'
            with pytest.raises(httpx.TimeoutException):
                client.post(day_url,json={'expectedVersion':1},headers={'X-CSRF-Token':csrf},timeout=0.15)
            retry=client.post(day_url,json={'expectedVersion':1,'supersede':True},headers={'X-CSRF-Token':csrf},timeout=3.0)
            assert retry.status_code==200,retry.text
            assert retry.json()['data']['summary']=='FRESH_RETRY_RESULT'
            time.sleep(0.85)
            persisted=client.get(day_url+'?expectedVersion=1').json()['data']
            assert persisted['status']=='AVAILABLE' and persisted['result']['summary']=='FRESH_RETRY_RESULT'
            for saved_file in (tmp_path/'saved-ai').glob('*.json'):
                assert 'OLD_CANCELLED' not in saved_file.read_text(encoding='utf-8')
    finally:
        server.should_exit=True
        thread.join(timeout=3)


def test_cache_disk_failure_does_not_lose_database_proposal(tmp_path, monkeypatch):
    from pathlib import Path
    service = cache_class()(tmp_path)
    key = ('trip', '2030-01-01', 1, 'ITINERARY')
    def denied(*args, **kwargs):
        raise PermissionError('mock read-only cache')
    monkeypatch.setattr(Path, 'write_text', denied)
    stored = service.put(key, dict(tripId='trip', date=key[1], baseVersion=1, proposalId='p'))
    assert stored['proposalId']=='p' and not stored['cached']
