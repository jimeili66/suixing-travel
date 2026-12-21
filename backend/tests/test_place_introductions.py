import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app import place_introductions as introduction
from backend.app.application import create_app
from backend.app.deepseek import GuideError
from backend.app.database import Trip

SOURCE='https://www.zhejiangmuseum.com/visit/zhijiang'


def answer(**changes):
    return {'status':'AVAILABLE','placeName':'浙江省博物馆之江馆','summary':'这里可了解浙江历史与地方文化。',
            'highlights':['关注浙江历史主题的常设陈列。'],'visitTips':['出发前核实官方预约公告。'],
            'sourceUrls':[SOURCE],**changes}


def provider(value=None, calls=None, searched=True, status=200, finish='stop', callback=None):
    def respond(request):
        if calls is not None:
            calls.append(request)
        if callback:
            callback()
        return httpx.Response(status,json={'choices':[{'finish_reason':finish,'message':{
            'content':json.dumps(answer() if value is None else value,ensure_ascii=False),
            'server_tool_calls':[{'calls':[{'type':'deepseek_web_search','status':'completed',
                'sources':[{'url':SOURCE,'title':'浙江省博物馆之江馆参观介绍'}]}]}] if searched else []}}]})
    return httpx.MockTransport(respond)


@pytest.fixture(autouse=True)
def key(monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY','sk-private-test')


def test_verified_web_introduction_is_cached_persisted_and_sends_only_place_context(tmp_path):
    calls=[]
    service=introduction.PlaceIntroductionSearch(tmp_path,transport=provider(calls=calls))
    result=service.search('杭州','浙江省博物馆之江馆','ATTRACTION')
    assert result['status']=='AVAILABLE' and result['cached'] is False
    assert result['sources']==[{'title':'浙江省博物馆之江馆参观介绍','url':SOURCE}]
    payload=json.loads(calls[0].content)
    assert payload['tools']==[{'type':'deepseek_web_search'}]
    assert 'response_format' not in payload
    context=json.loads(payload['messages'][1]['content'])
    assert set(context)=={'city','placeName','kind','queryDate'}
    assert context['placeName']=='浙江省博物馆之江馆'
    result['highlights'].clear()
    cached=service.search('杭州','浙江省博物馆之江馆','ATTRACTION')
    assert cached['highlights'] and cached['cached'] is True and len(calls)==1
    assert introduction.PlaceIntroductionSearch(tmp_path).cached('杭州','浙江省博物馆之江馆','ATTRACTION')['summary']
    assert service.cached('广州','浙江省博物馆之江馆','ATTRACTION') is None


@pytest.mark.parametrize('url',[SOURCE.replace('https:','http:'),'javascript:alert(1)',
    'https://127.0.0.1/private','https://[::1]/private','https://user:pass@official.example/info',
    'https://localhost/info','https://museum.local/info','https://official.example:8443/info',
    'https://unsearched.example/info'])
def test_unsafe_or_unsearched_sources_never_become_citations(tmp_path,url):
    service=introduction.PlaceIntroductionSearch(tmp_path,transport=provider(answer(sourceUrls=[url])))
    result=service.search('杭州','浙江省博物馆之江馆','ATTRACTION')
    assert result['status']=='NOT_FOUND' and result['sources']==[]


def test_unrelated_incomplete_or_html_content_cannot_appear_as_valid_intro(tmp_path):
    for index,(value,searched,finish) in enumerate([(answer(placeName='其他景点'),True,'stop'),
        (answer(summary='<img src=x onerror=alert(1)>'),True,'stop'),(answer(),False,'stop'),(answer(),True,'length')]):
        service=introduction.PlaceIntroductionSearch(tmp_path/str(index),transport=provider(value,searched=searched,finish=finish))
        try:
            result=service.search('杭州','浙江省博物馆之江馆','ATTRACTION')
            assert result['status']=='NOT_FOUND'
        except GuideError as error:
            assert error.code=='PLACE_INTRO_INVALID_RESPONSE'


def test_negative_cache_expires_and_manual_refresh_requeries(tmp_path):
    calls=[]
    now=datetime(2026,11,15,tzinfo=timezone.utc)
    service=introduction.PlaceIntroductionSearch(tmp_path,transport=provider(answer(status='NOT_FOUND',summary='',highlights=[],visitTips=[],sourceUrls=[]),calls),clock=lambda:now)
    assert service.search('杭州','浙江省博物馆之江馆','ATTRACTION')['status']=='NOT_FOUND'
    service.search('杭州','浙江省博物馆之江馆','ATTRACTION')
    assert len(calls)==1
    service.search('杭州','浙江省博物馆之江馆','ATTRACTION',refresh=True)
    assert len(calls)==2
    service.clock=lambda:now+timedelta(minutes=11)
    assert service.cached('杭州','浙江省博物馆之江馆','ATTRACTION') is None


@pytest.mark.parametrize('status,code',[(401,'DEEPSEEK_AUTH_FAILED'),(402,'DEEPSEEK_BALANCE_LOW'),(429,'DEEPSEEK_RATE_LIMITED'),(500,'PLACE_INTRO_UNAVAILABLE')])
def test_provider_errors_are_sanitized(tmp_path,status,code):
    service=introduction.PlaceIntroductionSearch(tmp_path,transport=provider(status=status))
    with pytest.raises(GuideError) as error:
        service.search('杭州','浙江省博物馆之江馆','ATTRACTION')
    assert error.value.code==code and 'sk-private-test' not in error.value.message


@pytest.mark.parametrize('host',['wiki.lan','office.localdomain','wiki.intranet','server.private','travel.corp','router.home.arpa','wiki.onion','museum.home','bad_.com','-bad.com'])
def test_actual_completed_search_with_private_hostname_is_not_accepted(tmp_path,host):
    source=f'https://{host}/info'
    payload={'choices':[{'finish_reason':'stop','message':{'content':json.dumps(answer(sourceUrls=[source])),
        'server_tool_calls':[{'calls':[{'type':'deepseek_web_search','status':'completed','sources':[{'url':source,'title':'馆区介绍'}]}]}]}}]}
    transport=httpx.MockTransport(lambda request:httpx.Response(200,json=payload))
    service=introduction.PlaceIntroductionSearch(tmp_path,transport=transport)
    assert service.search('杭州','浙江省博物馆之江馆','ATTRACTION')['status']=='NOT_FOUND'


def test_missing_key_and_timeout_are_clear_errors(tmp_path,monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY','')
    service=introduction.PlaceIntroductionSearch(tmp_path)
    with pytest.raises(GuideError) as error:
        service.search('杭州','浙江省博物馆之江馆','ATTRACTION')
    assert error.value.code=='DEEPSEEK_NOT_CONFIGURED'
    monkeypatch.setenv('DEEPSEEK_API_KEY','sk-private-test')
    def timeout(request):
        raise httpx.ReadTimeout('private upstream details',request=request)
    service.transport=httpx.MockTransport(timeout)
    with pytest.raises(GuideError) as error:
        service.search('杭州','浙江省博物馆之江馆','ATTRACTION')
    assert error.value.code=='PLACE_INTRO_TIMEOUT' and 'private upstream' not in error.value.message


def test_intro_api_is_private_csrf_versioned_and_does_not_mutate_trip(tmp_path):
    calls=[]
    app=create_app(database_url=f'sqlite:///{tmp_path / "intro.sqlite3"}',demo_enabled=True,
                   data_dir=tmp_path,uploads_dir=tmp_path/'uploads',introduction_transport=provider(calls=calls))
    with TestClient(app) as client:
        auth=client.post('/api/auth/demo',json={'persona':'owner'}).json()['data']
        trip_id=client.get('/api/trips').json()['data'][0]['id']
        before=client.get(f'/api/trips/{trip_id}').json()['data']
        stop=before['days'][2]['stops'][0]
        root=f'/api/trips/{trip_id}/stops/{stop["id"]}/introduction'
        body={'expectedVersion':before['version']}
        assert client.post(root,json=body).status_code==403
        client.headers['X-CSRF-Token']=auth['csrfToken']
        assert client.post(root,json={'expectedVersion':999}).status_code==409
        result=client.post(root,json=body)
        assert result.status_code==200,result.text
        value=result.json()['data']
        assert value['stopId']==stop['id'] and value['tripId']==trip_id and value['baseVersion']==before['version']
        assert client.get(f'/api/trips/{trip_id}').json()['data']==before
        assert client.post(root.replace(stop['id'],'not-a-stop'),json=body).status_code==404
        other=client.post('/api/auth/demo',json={'persona':'other'}).json()['data']
        client.headers['X-CSRF-Token']=other['csrfToken']
        assert client.post(root,json=body).status_code==404
        client.cookies.clear()
        assert client.post(root,json=body).status_code==401
        assert len(calls)==1


def test_version_is_rechecked_after_provider_call_and_cache_reads_do_not_consume_lookup_quota(tmp_path):
    calls=[]
    app=create_app(database_url=f'sqlite:///{tmp_path / "race.sqlite3"}',demo_enabled=True,
        data_dir=tmp_path,uploads_dir=tmp_path/'uploads',introduction_transport=provider(calls=calls))
    with TestClient(app) as client:
        auth=client.post('/api/auth/demo',json={'persona':'owner'}).json()['data']
        client.headers['X-CSRF-Token']=auth['csrfToken']
        trip_id=client.get('/api/trips').json()['data'][0]['id']
        stop=client.get(f'/api/trips/{trip_id}').json()['data']['days'][2]['stops'][0]
        root=f'/api/trips/{trip_id}/stops/{stop["id"]}/introduction'
        assert client.post(root,json={'expectedVersion':1}).status_code==200
        for index in range(8):
            assert client.post(root,json={'expectedVersion':1}).json()['data']['cached'] is True
        assert len(calls)==1
        def change_version():
            with app.state.db() as db:
                row=db.get(Trip,trip_id)
                row.version+=1
                db.commit()
        app.state.place_introductions.transport=provider(callback=change_version)
        assert client.post(root,json={'expectedVersion':1,'refresh':True}).status_code==409


def test_grounding_fallback_recovers_when_gateway_lacks_web_search_and_remembers_capability(tmp_path,monkeypatch):
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY','amap-test-key')
    baike_url='https://baike.baidu.com/item/%E6%B5%99%E6%B1%9F%E7%9C%81%E5%8D%9A%E7%89%A9%E9%A6%86%E4%B9%8B%E6%B1%9F%E9%A6%86%E5%8C%BA'
    amap_url='https://ditu.amap.com/detail/B0I15SU50Z'
    llm_calls=[]

    def llm_respond(request):
        llm_calls.append(request)
        payload=json.loads(request.content)
        context=json.loads(payload['messages'][1]['content'])
        if 'tools' in payload:
            return httpx.Response(200,json={'choices':[{'finish_reason':'stop','message':{
                'content':json.dumps(answer(placeName=context['placeName'],sourceUrls=[]),ensure_ascii=False),
                'server_tool_calls':[]}}]})
        sources=context.get('sources') or []
        returned_name='浙江省博物馆之江馆区' if context['placeName']=='浙江省博物馆之江馆' else context['placeName']
        return httpx.Response(200,json={'choices':[{'finish_reason':'stop','message':{
            'content':json.dumps(answer(placeName=returned_name,sourceUrls=[s['url'] for s in sources]),ensure_ascii=False)}}]})

    def grounding_respond(request):
        url=str(request.url)
        if 'BaikeLemmaCardApi' in url:
            key=request.url.params.get('bk_key','')
            if key in ('浙江省博物馆之江馆区','中国丝绸博物馆'):
                return httpx.Response(200,json={'title':key,'url':baike_url if '浙' in key else 'https://baike.baidu.com/subview/112580/112580.htm',
                    'abstract':f'{key}位于浙江省杭州市西湖区，是知名文化博物馆。','card':[{'name':'地理位置','value':['浙江省杭州市']}]})
            return httpx.Response(200,json={})
        if 'restapi.amap.com/v5/place/text' in url:
            return httpx.Response(200,json={'status':'1','pois':[{'id':'B0I15SU50Z','name':'浙江省博物馆(之江馆区)',
                'cityname':'杭州市','adname':'西湖区','address':'之江文化中心','type':'科教文化服务;博物馆','business':{'rating':'4.8'}}]})
        return httpx.Response(404)

    service=introduction.PlaceIntroductionSearch(
        tmp_path,
        transport=httpx.MockTransport(llm_respond),
        grounding_transport=httpx.MockTransport(grounding_respond),
    )
    first=service.search('杭州','浙江省博物馆之江馆','ATTRACTION')
    assert first['status']=='AVAILABLE' and first['cached'] is False
    assert [s['url'] for s in first['sources']]==[baike_url,amap_url]
    # First call probed web_search (empty server_tool_calls), then ran grounded synthesis
    assert len(llm_calls)==2
    # Second distinct place skips the unsupported web_search probe directly (only 1 LLM call)
    second=service.search('杭州','中国丝绸博物馆·锦绣馆','ATTRACTION')
    assert second['status']=='AVAILABLE'
    assert len(llm_calls)==3
    # Generic placeholder skips LLM entirely and returns NOT_FOUND
    generic=service.search('杭州','龙井村特色茶餐','MEAL')
    assert generic['status']=='NOT_FOUND' and len(llm_calls)==3


def test_grounded_search_fails_over_keys_on_connect_error(tmp_path,monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY','k1')
    monkeypatch.setenv('DEEPSEEK_API_KEYS','k2,k3')
    monkeypatch.setenv('DEEPSEEK_BASE_URL','https://relay.example/v1')
    monkeypatch.setenv('DEEPSEEK_MODEL','deepseek-test')
    monkeypatch.delenv('DEEPSEEK_WEB_API_KEY',raising=False)
    monkeypatch.delenv('DEEPSEEK_WEB_BASE_URL',raising=False)
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY','amap-test-key')
    baike_url='https://baike.baidu.com/item/%E4%B8%AD%E5%9B%BD%E4%B8%9D%E7%BB%B8%E5%8D%9A%E7%89%A9%E9%A6%86'
    seen_auth=[]

    def llm_respond(request):
        seen_auth.append(request.headers['authorization'])
        if len(seen_auth)==1:
            raise httpx.ConnectError('SSL EOF',request=request)
        if len(seen_auth)==2:
            return httpx.Response(502,json={'error':'bad gateway'})
        payload=json.loads(request.content)
        context=json.loads(payload['messages'][1]['content'])
        return httpx.Response(200,json={'choices':[{'finish_reason':'stop','message':{
            'content':json.dumps(answer(placeName=context['placeName'],sourceUrls=[s['url'] for s in context['sources']]),ensure_ascii=False)}}]})

    def grounding_respond(request):
        if 'BaikeLemmaCardApi' in str(request.url):
            return httpx.Response(200,json={'title':'中国丝绸博物馆','url':baike_url,
                'abstract':'中国丝绸博物馆位于浙江省杭州市西湖区。','card':[{'name':'地理位置','value':['浙江省杭州市']}]})
        return httpx.Response(200,json={'status':'1','pois':[]})

    service=introduction.PlaceIntroductionSearch(
        tmp_path,
        transport=httpx.MockTransport(llm_respond),
        grounding_transport=httpx.MockTransport(grounding_respond),
    )
    res=service._search_grounded('杭州','中国丝绸博物馆','ATTRACTION',introduction.settings(web=True))
    assert res['status']=='AVAILABLE'
    assert len(seen_auth)==3 and len(set(seen_auth))==3
