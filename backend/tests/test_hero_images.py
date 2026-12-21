import io
import json
import os
from pathlib import Path
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from backend.app.hero_images import HeroImageSearch
from backend.app import hero_images
from backend.app.application import create_app

SOURCE = 'https://www.pexels.com/photo/west-lake-in-hangzhou-1234567/'


def jpeg(width=1600, height=900):
    output = io.BytesIO()
    Image.new('RGB', (width, height), '#8bb4a2').save(output, 'JPEG')
    return output.getvalue()


def response_data(source=SOURCE, searched=True):
    return {'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps({'subject': '杭州西湖风景', 'sourceUrls': [source]}),
            'server_tool_calls': [{'calls': [{'type': 'deepseek_web_search', 'status': 'completed',
                'sources': [{'url': SOURCE, 'title': 'West Lake in Hangzhou – Pexels'}]}]}] if searched else []}}]}


@pytest.fixture(autouse=True)
def key(monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')
    monkeypatch.setattr(hero_images,'CITY_PANORAMAS',{})


def test_reviewed_city_panorama_works_without_model_and_keeps_source_attribution(tmp_path,monkeypatch):
    source='https://www.pexels.com/photo/aerial-view-of-guangzhou-city-skyline-35127594/'
    monkeypatch.setattr(hero_images,'CITY_PANORAMAS',{'广州':[(source,'广州塔与珠江城市全景')]})
    monkeypatch.setenv('DEEPSEEK_API_KEY','')
    calls=[]
    service=HeroImageSearch(tmp_path,transport=transport_for(calls=calls))
    result=service.search('广州市',destination='广州市')
    assert result['status']=='AVAILABLE' and result['sourceUrl']==source
    assert result['subject']=='广州塔与珠江城市全景'
    assert all(request.url.host=='images.pexels.com' for request in calls)


def transport_for(data=None, calls=None, image=None, status=200, image_headers=None):
    def respond(request):
        if calls is not None:
            calls.append(request)
        if request.url.host == 'api.deepseek.com':
            return httpx.Response(200, json=data or response_data())
        return httpx.Response(status, content=jpeg() if image is None else image,
                              headers=image_headers or {'Content-Type': 'image/jpeg'})
    return httpx.MockTransport(respond)


def test_actual_search_source_produces_local_validated_photo_and_cached_metadata(tmp_path):
    calls = []
    service = HeroImageSearch(tmp_path, transport=transport_for(calls=calls))
    assert service.cached('杭州')['status'] == 'NOT_SEARCHED'
    result = service.search('杭州')
    assert result['status'] == 'AVAILABLE' and result['city'] == '杭州'
    assert result['sourceUrl'] == SOURCE and result['sourceName'] == 'Pexels'
    assert result['width'] == 1600 and result['height'] == 900
    assert service.image_path('杭州', result['imageId']).read_bytes() == jpeg()
    body = json.loads(calls[0].content)
    assert body['tools'] == [{'type': 'deepseek_web_search'}]
    assert 'response_format' not in body and '杭州' in body['messages'][0]['content']
    assert calls[1].url.host == 'images.pexels.com'
    assert calls[1].url.path == '/photos/1234567/pexels-photo-1234567.jpeg'
    assert 'authorization' not in calls[1].headers
    service.search('杭州')
    assert len(calls) == 2
    assert HeroImageSearch(tmp_path).cached('杭州')['imageId'] == result['imageId']


def test_legacy_landmark_caption_uses_the_photo_source_name_without_redownloading(tmp_path, monkeypatch):
    service = HeroImageSearch(tmp_path)
    monkeypatch.setattr(service, '_download_baike_item', lambda *_: (b'test image', 1600, 900))
    result, photo = service._try_landmark_list(None, ['断桥'], '杭州', '杭州')
    assert result['subject'] == '断桥实景'
    old = {**result, 'subject': '断桥 · 杭州雷峰塔与西湖全景远景'}
    service._store('杭州', old, photo, destination='杭州')
    saved = service.cached('杭州', '杭州')
    assert saved['subject'] == '断桥实景'
    assert saved['imageId'] == old['imageId']
    assert service.image_path('杭州', saved['imageId'], '杭州').read_bytes() == photo


def test_destination_cache_does_not_reuse_city_or_other_attraction_and_searches_exact_place(tmp_path):
    calls=[]
    service=HeroImageSearch(tmp_path, transport=transport_for(calls=calls))
    city_photo=service.search('杭州')
    assert service.cached('杭州', destination='雷峰塔')['status']=='NOT_SEARCHED'
    tower=service.search('杭州', destination='雷峰塔')
    body=json.loads(calls[2].content)
    assert '雷峰塔' in body['messages'][0]['content']
    assert '同城' in body['messages'][0]['content']
    assert tower['destination']=='雷峰塔'
    assert service.cached('杭州', destination='西溪湿地')['status']=='NOT_SEARCHED'
    assert service.image_path('杭州', tower['imageId'], destination='雷峰塔') != service.image_path('杭州', city_photo['imageId'])


@pytest.mark.parametrize('dimensions',[(1200,2400),(1600,1600),(1600,1200)])
def test_portrait_and_narrow_landmark_photos_are_not_used_as_panorama(tmp_path,dimensions):
    service=HeroImageSearch(tmp_path,transport=transport_for(image=jpeg(*dimensions)))
    result=service.search('广州',destination='广州')
    assert result['status']=='NOT_FOUND'


def test_panorama_search_skips_portrait_and_uses_verified_wide_candidate(tmp_path):
    wide_source='https://www.pexels.com/photo/canton-tower-skyline-2345678/'
    data=response_data()
    message=data['choices'][0]['message']
    message['content']=json.dumps({'subject':'广州塔与珠江全景','sourceUrls':[SOURCE,wide_source]})
    message['server_tool_calls'][0]['calls'][0]['sources'].append({'url':wide_source})
    def respond(request):
        if request.url.host=='api.deepseek.com':
            prompt=json.loads(request.content)['messages'][0]['content']
            assert '远景' in prompt and '珠江' in prompt and '特写' in prompt
            return httpx.Response(200,json=data)
        return httpx.Response(200,content=jpeg(1600,900) if '2345678' in request.url.path else jpeg(1200,2400),
                              headers={'Content-Type':'image/jpeg'})
    result=HeroImageSearch(tmp_path,transport=httpx.MockTransport(respond)).search('广州',destination='广州')
    assert result['status']=='AVAILABLE' and result['sourceUrl']==wide_source
    assert result['width']/result['height']>=1.5


@pytest.mark.parametrize('localized',['de-de/foto/canton-tower-1234567','tr-tr/fotograf/canton-tower-1234567'])
def test_localized_search_page_verifies_the_same_pexels_photo_id(tmp_path,localized):
    data=response_data()
    data['choices'][0]['message']['server_tool_calls'][0]['calls'][0]['sources'][0]['url']='https://www.pexels.com/'+localized+'/'
    service=HeroImageSearch(tmp_path,transport=transport_for(data=data))
    assert service.search('广州',destination='广州')['status']=='AVAILABLE'


def test_destination_choice_uses_city_regardless_of_stops():
    select=getattr(hero_images,'destination_for',None)
    assert callable(select)
    stops=[{'id':'a','order':0,'title':'展馆','status':'IN_PROGRESS'},
           {'id':'b','order':1,'title':'雷峰夕照','place':{'name':'雷峰塔'},'status':'PLANNED'},
           {'id':'c','order':2,'title':'跳过的地点','status':'SKIPPED'}]
    trip={'city':'杭州','days':[{'date':'2026-11-13','stops':stops},{'date':'2026-11-14','stops':[]}]}
    assert select(trip,'2026-11-13')=={'date':'2026-11-13','destination':'杭州','stopId':None}
    stops[1]['status']='COMPLETED'
    assert select(trip,'2026-11-13')['stopId'] is None
    stops[0]['status']='COMPLETED'
    assert select(trip,'2026-11-13')['destination']=='杭州'
    assert select(trip,'2026-11-14')=={'date':'2026-11-14','destination':'杭州','stopId':None}


@pytest.mark.parametrize('source,searched', [('https://evil.example/photo/x-1234567/', True),
    ('https://www.pexels.com.evil.example/photo/x-1234567/', True),
    ('https://user:pass@www.pexels.com/photo/x-1234567/', True), (SOURCE, False),
    ('https://www.pexels.com/photo/fabricated-9999999/', True)])
def test_unverified_or_unsafe_model_sources_never_trigger_image_download(tmp_path, source, searched):
    calls = []
    service = HeroImageSearch(tmp_path, transport=transport_for(response_data(source, searched), calls))
    assert service.search('杭州')['status'] == 'NOT_FOUND'
    assert len(calls) == 1


@pytest.mark.parametrize('image,status,headers', [(b'<svg onload=bad/>', 200, {'Content-Type': 'image/svg+xml'}),
    (b'not an image', 200, {'Content-Type': 'image/jpeg'}), (jpeg(300,200), 200, {'Content-Type': 'image/jpeg'}),
    (b'', 302, {'Location': 'http://127.0.0.1/private'}),
    (b'', 200, {'Content-Type': 'image/jpeg', 'Content-Length': '99999999'})])
def test_failed_unsafe_tiny_or_oversized_images_keep_fallback(tmp_path, image, status, headers):
    service = HeroImageSearch(tmp_path, transport=transport_for(image=image, status=status, image_headers=headers))
    assert service.search('杭州')['status'] == 'NOT_FOUND'


def test_cache_expiry_and_failed_refresh_preserves_existing_photo(tmp_path):
    now = datetime(2026,11,15,tzinfo=timezone.utc)
    service = HeroImageSearch(tmp_path, transport=transport_for(), clock=lambda: now)
    original = service.search('杭州')
    service.transport = transport_for(image=b'bad')
    assert service.search('杭州', refresh=True)['imageId'] == original['imageId']
    service.clock = lambda: now + timedelta(hours=25)
    assert service.cached('杭州')['status'] == 'NOT_SEARCHED'
    assert service.image_path('广州', original['imageId']) is None
    assert service.image_path('杭州', '../../secret') is None


def test_refresh_defers_busy_photo_cleanup_and_later_sweeps_orphans(tmp_path, monkeypatch):
    service = HeroImageSearch(tmp_path, transport=transport_for())
    original = service.search('杭州')
    original_path = service.image_path('杭州', original['imageId'])
    real_unlink = Path.unlink
    def busy_unlink(path, *args, **kwargs):
        if path == original_path:
            raise PermissionError('Photo currently being streamed')
        return real_unlink(path, *args, **kwargs)
    monkeypatch.setattr(Path, 'unlink', busy_unlink)
    service.transport = transport_for(image=jpeg(1800, 1000))
    updated = service.search('杭州', refresh=True)
    assert updated['imageId'] != original['imageId']
    assert original_path.is_file()
    monkeypatch.setattr(Path, 'unlink', real_unlink)
    service._store('广州', {'status': 'NOT_FOUND', 'fetchedAt': service.clock().isoformat()})
    assert not original_path.exists()
    assert service.image_path('杭州', updated['imageId']).is_file()


def test_refresh_reuses_immutable_photo_with_open_windows_reader(tmp_path):
    service = HeroImageSearch(tmp_path, transport=transport_for())
    original = service.search('杭州')
    with service.image_path('杭州', original['imageId']).open('rb') as reader:
        assert service.search('杭州', refresh=True)['imageId'] == original['imageId']
        assert reader.read(2) == b'\xff\xd8'


def test_eviction_with_open_reader_does_not_break_new_cache_and_retries_cleanup(tmp_path):
    service = HeroImageSearch(tmp_path, transport=transport_for())
    original = service.search('杭州')
    photo = service.image_path('杭州', original['imageId'])
    record = tmp_path / (service._city_key('杭州') + '.json')
    os.utime(record, (1, 1))
    negative = {'status': 'NOT_FOUND', 'fetchedAt': service.clock().isoformat()}
    for index in range(127):
        (tmp_path / (service._city_key(str(index)) + '.json')).write_text(json.dumps(negative), encoding='utf-8')
    with photo.open('rb') as reader:
        service._store('新城市', negative)
        assert service.cached('新城市')['status'] == 'NOT_FOUND'
        assert not record.exists()
        assert reader.read(2) == b'\xff\xd8'
    service._store('新城市', negative)
    assert not photo.exists()
    assert len(list(tmp_path.glob('*.json'))) == 128


def test_image_endpoints_are_authenticated_versioned_private_and_read_only(tmp_path):
    calls=[]
    app=create_app(database_url=f'sqlite:///{tmp_path / "hero.sqlite3"}',demo_enabled=True,
                   data_dir=tmp_path,uploads_dir=tmp_path/'uploads',hero_transport=transport_for(calls=calls))
    with TestClient(app) as client:
        auth=client.post('/api/auth/demo',json={'persona':'owner'}).json()['data']
        trip_id=client.get('/api/trips').json()['data'][0]['id']
        before=client.get(f'/api/trips/{trip_id}').json()['data']
        root=f'/api/trips/{trip_id}/hero-image'
        assert client.get(root).json()['data']['status']=='NOT_SEARCHED' and calls==[]
        assert client.post(root+'/search',json={'expectedVersion':1}).status_code==403
        client.headers['X-CSRF-Token']=auth['csrfToken']
        assert client.post(root+'/search',json={'expectedVersion':9}).status_code==409
        result=client.post(root+'/search',json={'expectedVersion':1})
        assert result.status_code==200,result.text
        image=result.json()['data']
        photo=client.get(image['imageUrl'])
        assert photo.status_code==200 and photo.headers['content-type']=='image/jpeg'
        assert 'sk-private-test' not in result.text
        assert client.get(f'/api/trips/{trip_id}').json()['data']==before
        other=client.post('/api/auth/demo',json={'persona':'other'}).json()['data']
        client.headers['X-CSRF-Token']=other['csrfToken']
        assert client.get(root).status_code==404
        assert client.get(image['imageUrl']).status_code==404
        client.cookies.clear()
        assert client.get(root).status_code==401


def test_all_selected_dates_share_city_landmark_without_changing_trip(tmp_path):
    calls=[]
    app=create_app(database_url=f'sqlite:///{tmp_path / "places.sqlite3"}',demo_enabled=True,
                   data_dir=tmp_path,uploads_dir=tmp_path/'uploads',hero_transport=transport_for(calls=calls))
    with TestClient(app) as client:
        auth=client.post('/api/auth/demo',json={'persona':'owner'}).json()['data']
        client.headers['X-CSRF-Token']=auth['csrfToken']
        trip_id=client.get('/api/trips').json()['data'][0]['id']
        before=client.get(f'/api/trips/{trip_id}').json()['data']
        root=f'/api/trips/{trip_id}/hero-image'
        selected=client.get(root+'?date=2026-11-13').json()['data']
        assert selected['destination']=='杭州' and selected['date']=='2026-11-13'
        result=client.post(root+'/search',json={'expectedVersion':before['version'],'date':'2026-11-13'}).json()['data']
        assert result['destination']=='杭州' and result['stopId'] is None
        assert result['imageUrl'].endswith('?date=2026-11-13')
        assert '地标建筑' in json.loads(calls[0].content)['messages'][0]['content']
        empty=next(day['date'] for day in before['days'] if not day['stops'])
        empty_metadata=client.get(root+'?date='+empty).json()['data']
        assert empty_metadata['status']=='AVAILABLE' and empty_metadata['destination']==before['city']
        city=client.post(root+'/search',json={'expectedVersion':before['version'],'date':empty}).json()['data']
        assert city['status']=='AVAILABLE' and city['destination']==before['city'] and city['stopId'] is None
        assert len(calls)==2
        assert client.get(city['imageUrl']).status_code==200
        assert client.get(result['imageUrl'].replace('2026-11-13',empty)).status_code==200
        assert client.get(root+'?date=2099-01-01').status_code==404
        assert client.get(f'/api/trips/{trip_id}').json()['data']==before


def test_new_city_trip_searches_background_before_any_stops_are_added(tmp_path):
    calls=[]
    app=create_app(database_url=f'sqlite:///{tmp_path / "new-city.sqlite3"}',demo_enabled=True,
                   data_dir=tmp_path,uploads_dir=tmp_path/'uploads',hero_transport=transport_for(calls=calls))
    with TestClient(app) as client:
        auth=client.post('/api/auth/demo',json={'persona':'owner'}).json()['data']
        client.headers['X-CSRF-Token']=auth['csrfToken']
        created=client.post('/api/trips',json={'title':'苏州一日游','city':'苏州','contextMode':'VISITOR',
                                             'startDate':'2026-11-15','endDate':'2026-11-15'})
        assert created.status_code in (200,201),created.text
        trip=created.json()['data']
        root=f'/api/trips/{trip["id"]}/hero-image'
        assert client.get(root).json()['data']['status']=='NOT_SEARCHED'
        result=client.post(root+'/search',json={'expectedVersion':trip['version']})
        assert result.status_code==200,result.text
        city=result.json()['data']
        assert city['city']==city['destination']=='苏州' and city['stopId'] is None
        assert city['status']=='AVAILABLE' and client.get(city['imageUrl']).status_code==200
        assert client.get(f'/api/trips/{trip["id"]}').json()['data']==trip


@pytest.mark.parametrize('city',['广州','广州市'])
def test_guangzhou_search_explicitly_requires_canton_tower(tmp_path,city):
    calls=[]
    service=HeroImageSearch(tmp_path,transport=transport_for(calls=calls))
    service.search(city,destination=city)
    prompt=json.loads(calls[0].content)['messages'][0]['content']
    assert '广州塔' in prompt and 'Canton Tower' in prompt
    assert '地标建筑' in prompt and '普通街景' in prompt


def test_province_region_landmarks_and_baike_bcebos_normalization(tmp_path):
    from backend.app.hero_images import region_landmarks_for
    assert '赛里木湖' in region_landmarks_for('新疆')
    assert '赛里木湖' in region_landmarks_for('新疆维吾尔自治区')
    assert '玉龙雪山' in region_landmarks_for('云南省')
    assert '纳木错' in region_landmarks_for('西藏自治区')

    portrait_buf = io.BytesIO()
    Image.new('RGB', (600, 900), (40, 80, 120)).save(portrait_buf, format='JPEG')
    portrait_bytes = portrait_buf.getvalue()
    landscape_buf = io.BytesIO()
    Image.new('RGB', (1200, 750), (30, 120, 190)).save(landscape_buf, format='JPEG')
    landscape_bytes = landscape_buf.getvalue()

    seen_image_urls = []

    def respond(request):
        url = str(request.url)
        if 'BaikeLemmaCardApi' in url:
            key = request.url.params.get('bk_key')
            if key == '喀纳斯湖':
                return httpx.Response(200, json={'title': '喀纳斯湖', 'image': 'https://bkimg.cdn.bcebos.com/pic/portrait'})
            if key == '赛里木湖':
                return httpx.Response(200, json={'title': '赛里木湖', 'image': 'https://bkimg.cdn.bcebos.com/pic/sailimu?x-bce-process=image/resize,w_400'})
            return httpx.Response(200, json={})
        seen_image_urls.append(url)
        if 'portrait' in url:
            return httpx.Response(200, content=portrait_bytes, headers={'content-type': 'image/jpeg'})
        if 'sailimu' in url:
            return httpx.Response(200, content=landscape_bytes, headers={'content-type': 'application/octet-stream'})
        return httpx.Response(404)

    service = HeroImageSearch(tmp_path, transport=httpx.MockTransport(respond))
    with httpx.Client(transport=service.transport) as client:
        hit = service._try_landmark_list(client, ['喀纳斯湖', '赛里木湖'], '新疆', '新疆')
    assert hit is not None
    value, content = hit
    assert value['status'] == 'AVAILABLE'
    assert value['subject'] == '赛里木湖实景'
    assert value['width'] == 1200 and value['height'] == 750
    assert any('sailimu?x-bce-process=image/resize,w_1600,limit_1/format,f_jpg/quality,q_85' in u for u in seen_image_urls)


def test_landmark_policy_ignores_old_generic_city_cache(tmp_path):
    from hashlib import sha256
    old_key=sha256('广州\0广州'.encode('utf-8')).hexdigest()
    (tmp_path/(old_key+'.json')).write_text(json.dumps({'status':'NOT_FOUND','destination':'广州',
        'fetchedAt':datetime.now(timezone.utc).isoformat()}),encoding='utf-8')
    service=HeroImageSearch(tmp_path)
    assert service.cached('广州','广州')['status']=='NOT_SEARCHED'


def test_fast_deepseek_landmarks_fails_over_keys_on_connect_error(tmp_path,monkeypatch):
    seen_auth=[]
    orig_client=httpx.Client

    def fake_handler(request):
        seen_auth.append(request.headers['authorization'])
        if len(seen_auth)==1:
            raise httpx.ConnectError('SSL EOF',request=request)
        if len(seen_auth)==2:
            return httpx.Response(429,json={'error':'rate limit'})
        return httpx.Response(200,json={'choices':[{'message':{'content':'["西湖","雷峰塔","灵隐寺"]'}}]})

    monkeypatch.setattr(httpx,'Client',lambda **kwargs:orig_client(transport=httpx.MockTransport(fake_handler),timeout=kwargs.get('timeout')))
    service=HeroImageSearch(tmp_path)
    config={'DEEPSEEK_BASE_URL':'https://relay.example/v1','DEEPSEEK_MODEL':'deepseek-test','DEEPSEEK_API_KEY':'k1','DEEPSEEK_API_KEYS':['k2','k3']}
    landmarks=service._fast_deepseek_landmarks(config,'杭州','杭州')
    assert landmarks==['西湖','雷峰塔','灵隐寺']
    assert len(seen_auth)==3 and len(set(seen_auth))==3
