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
