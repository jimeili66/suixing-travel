import os
from io import BytesIO

import httpx
import pytest
from PIL import Image

from backend.app.place_photos import (
    PlacePhotos,
    _amap_poi_matches,
    _baike_matches_region,
    _expanded_search_names,
    _query_names,
    photo_with_url,
)


@pytest.mark.parametrize('thumbnail_status', [200, 503])
def test_photo_reuses_durable_attributed_cache_and_does_not_query_unrelated_city(tmp_path, thumbnail_status):
    calls = []
    def handler(request):
        calls.append(request.url.host)
        if request.url.host == 'zh.wikipedia.org':
            return httpx.Response(200, json={'query': {'pages': [{'title':'天坛','pageimage':'Beijing Temple.jpg','extract':'天坛位于北京市。','ns':0}]}})
        if request.url.host == 'commons.wikimedia.org':
            return httpx.Response(200, json={'query':{'pages':[{'title':'File:Beijing Temple.jpg','imageinfo':[{
                'thumburl':'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Beijing_Temple.jpg/960px-Beijing_Temple.jpg',
                'url':'https://upload.wikimedia.org/wikipedia/commons/a/ab/Beijing_Temple.jpg',
                'mime':'image/jpeg','extmetadata':{'LicenseUrl':{'value':'https://creativecommons.org/licenses/by-sa/4.0/'},'Artist':{'value':'<a>Photo author</a>'}}
            }]}]}})
        if '/thumb/' in request.url.path and thumbnail_status != 200:
            return httpx.Response(thumbnail_status)
        from PIL import Image
        from io import BytesIO
        buf=BytesIO()
        Image.new('RGB',(960,640),'green').save(buf,'JPEG')
        return httpx.Response(200,content=buf.getvalue(),headers={'content-type':'image/jpeg'})
    transport=httpx.MockTransport(handler)
    photos=PlacePhotos(tmp_path,transport=transport)
    stop={'kind':'ATTRACTION','title':'天坛公园','place':{'name':'天坛'}}
    value=photos.lookup('北京',stop)
    assert value['status']=='AVAILABLE'
    assert value['author']=='Photo author'
    assert photos.image('北京',stop,value['imageId']).is_file()
    count=len(calls)
    assert PlacePhotos(tmp_path,transport=transport).lookup('北京',stop)==value
    assert len(calls)==count
    key = photos._key('北京', stop)
    os.utime(tmp_path / f'{key}.json', (1, 1))
    assert PlacePhotos(tmp_path, transport=transport).lookup('北京', stop) == value
    assert len(calls) == count
    assert photos.lookup('广州',stop)['status']=='NOT_FOUND'
    assert 'upload.wikimedia.org' not in calls[count:]


def test_public_lookup_skips_unspecified_meals_and_rejects_non_public_licenses(tmp_path):
    from backend.app.place_photos import approved_credit
    def forbidden(_):
        raise AssertionError('an unspecified meal must not contact a provider')
    photos=PlacePhotos(tmp_path,transport=httpx.MockTransport(forbidden))
    assert photos.lookup('广州',{'kind':'MEAL','title':'公园前一带午餐'})['status']=='NOT_FOUND'
    assert approved_credit({'LicenseUrl':{'value':'https://creativecommons.org/licenses/by-nc/4.0/'}}) is None
    assert approved_credit({'LicenseUrl':{'value':'https://example.test/licenses/by/4.0/'}}) is None


def test_query_names_and_expansions_preserve_branch_guard_and_allow_named_districts():
    assert _query_names({'kind':'MEAL','title':'吉大片区午餐','place':{'name':'吉大商圈（园林路一带餐饮）'}}) == ['吉大商圈', '吉大片区午餐']
    assert _query_names({'kind':'MEAL','title':'公园前一带午餐'}) == []
    assert _query_names({'kind':'ATTRACTION','title':'南越王博物院（王宫展区）','place':{'name':'南越王墓博物馆'}}) == ['南越王博物院（王宫展区）']
    assert _expanded_search_names(['南越王博物院（王宫展区）']) == ['南越王博物院（王宫展区）']

    theatre_exp=_expanded_search_names(['珠海大剧院（日月贝）','野狸岛看日月贝'])
    assert '珠海大剧院' in theatre_exp and '野狸岛' in theatre_exp and '日月贝' in theatre_exp
    assert '印象西湖' in _expanded_search_names(['《印象西湖》实景演出'])
    assert '香炉湾沙滩' in _expanded_search_names(['香炉湾沙滩散步'])
    district_exp=_expanded_search_names(['吉大商圈','吉大片区午餐'])
    assert district_exp.index('吉大商圈') < district_exp.index('吉大')
    suzhou_exp=_expanded_search_names(['平江路历史街区'])
    assert suzhou_exp.index('平江路历史街区') < suzhou_exp.index('平江路')


def test_generic_meal_with_named_area_uses_area_photo_with_caption():
    stop = {'id': 'lunch', 'kind': 'MEAL', 'title': '龙井村特色茶餐', 'place': {'name': '龙井村特色茶餐'}}
    assert _query_names(stop) == ['龙井村']
    market = {'kind': 'MEAL', 'title': '宽窄巷子街区周边午餐'}
    assert _query_names(market) == ['宽窄巷子街区']
    bazaar = {'kind': 'MEAL', 'title': '大巴扎附近餐厅', 'place': {'name': '大巴扎附近餐厅'}}
    assert _query_names(bazaar) == ['大巴扎']
    bridge = {'id': 'rest', 'kind': 'REST', 'title': '二道桥周边休息', 'place': {'name': '二道桥周边休息'}}
    assert _query_names(bridge) == ['二道桥']
    assert photo_with_url({'imageId': 'b' * 64, 'label': '二道桥'}, 'trip', bridge)['caption'] == '附近实景'
    assert _query_names({'kind': 'MEAL', 'title': '就近午餐'}) == []
    assert _query_names({'kind': 'MEAL', 'title': '附近某个村周边午餐'}) == []
    specific = {**stop, 'place': {'name': '龙井山园茶馆'}}
    assert _query_names(specific) == ['龙井山园茶馆']

    photo = {'imageId': 'a' * 64, 'label': '龙井村'}
    assert photo_with_url(photo, 'trip', stop)['caption'] == '附近实景'
    assert 'caption' not in photo_with_url(photo, 'trip', specific)
    assert 'caption' not in photo


def test_recheck_bypasses_the_first_miss_and_keeps_the_success(tmp_path):
    calls = []
    stop = {'kind': 'ATTRACTION', 'title': '天坛'}
    photo_url = 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Temple.jpg'

    def handler(request):
        calls.append(request.url)
        if request.url.host == 'zh.wikipedia.org':
            assert request.url.params.get('generator') == 'search'
            assert '北京' in request.url.params['gsrsearch'] and '天坛' in request.url.params['gsrsearch']
            return httpx.Response(200, json={'query': {'pages': [
                {'title': '天坛 (台北)', 'extract': '台北的天坛。', 'pageimage': 'Other City.jpg', 'ns': 0},
                {'title': '北京钟楼', 'extract': '北京故城。', 'pageimage': 'Wrong Subject.jpg', 'ns': 0},
                {'title': '天坛 (北京)', 'extract': '北京的天坛。', 'pageimage': 'Temple.jpg', 'ns': 0},
            ]}})
        if request.url.host == 'commons.wikimedia.org':
            assert request.url.params['titles'] == 'File:Temple.jpg'
            return httpx.Response(200, json={'query': {'pages': [{'title': 'File:Temple.jpg', 'imageinfo': [{
                'url': photo_url, 'mime': 'image/jpeg', 'extmetadata': {
                    'LicenseUrl': {'value': 'https://creativecommons.org/licenses/by/2.0/'},
                    'Artist': {'value': 'Photo author'},
                },
            }]}]}})
        with BytesIO() as buffer:
            Image.new('RGB', (360, 240)).save(buffer, 'JPEG')
            return httpx.Response(200, content=buffer.getvalue(), headers={'content-type': 'image/jpeg'})

    service = PlacePhotos(tmp_path, transport=httpx.MockTransport(handler))
    service._save('北京', stop, {'status': 'NOT_FOUND'})
    assert service.lookup('北京', stop)['status'] == 'NOT_FOUND'
    result = service.lookup('北京', stop, recheck=True)
    assert result['status'] == 'AVAILABLE'
    assert len(calls) == 3
    assert service.lookup('北京', stop) == result
    assert service.lookup('北京', stop, recheck=True) == result
    assert len(calls) == 3


def test_completed_recheck_miss_is_reused_across_instances(tmp_path):
    requests = []

    def handler(request):
        requests.append(request.url)
        return httpx.Response(200, json={'query': {'pages': []}})

    stop = {'kind': 'ATTRACTION', 'title': '小众景点'}
    transport = httpx.MockTransport(handler)
    service = PlacePhotos(tmp_path, transport=transport)
    assert service.lookup('北京', stop) == {'status': 'NOT_FOUND'}
    result = service.lookup('北京', stop, recheck=True)
    assert result == {'status': 'NOT_FOUND', 'rechecked': True}
    assert len(requests) == 2
    assert PlacePhotos(tmp_path, transport=transport).lookup('北京', stop, recheck=True) == result
    assert len(requests) == 2


def test_baike_and_amap_region_filters_reject_cross_city_and_unrelated_pois():
    assert _baike_matches_region({'title':'海滨公园','desc':'广东省深圳市盐田区境内海滨公园','abstract':'大梅沙海滨公园'},'珠海') is False
    assert _baike_matches_region({'title':'海滨公园','card':[{'name':'地理位置','value':['广东省珠海市香洲区']}]},'珠海') is True

    assert _amap_poi_matches({'name':'长隆剧院','cityname':'珠海市'},'珠海大剧院','珠海') is False
    assert _amap_poi_matches({'name':'珠海大剧院','cityname':'珠海市'},'珠海大剧院','珠海') is True
    assert _amap_poi_matches({'name':'香炉湾沙滩','cityname':'珠海市'},'海滨公园','珠海') is False
    assert _amap_poi_matches({'name':'深圳海滨公园','cityname':'深圳市'},'海滨公园','珠海') is False
    assert _amap_poi_matches({'name':'珠海海滨公园','cityname':'珠海市'},'海滨公园','珠海') is True
    assert _amap_poi_matches({'name':'吉大','cityname':'珠海市'},'吉大商圈','珠海') is True
    assert _amap_poi_matches({'name':'平江路','cityname':'苏州市'},'平江路历史街区','苏州') is True
    assert _amap_poi_matches({'name':'杭州印象西湖山水实景演出','cityname':'杭州市'},'印象西湖','杭州') is True
    assert _amap_poi_matches({'name':'浙江省博物馆(孤山馆区)','cityname':'杭州市'},'浙江省博物馆孤山馆区','杭州') is True
    assert _amap_poi_matches({'name':'浙江省博物馆(之江馆区)','cityname':'杭州市'},'浙江省博物馆孤山馆区','杭州') is False
    assert _amap_poi_matches({'name':'浙江省博物馆孤山馆区内部地面停车场','cityname':'杭州市'},'浙江省博物馆孤山馆区','杭州') is False
    assert _amap_poi_matches({'name':'楼外楼(孤山路店)','cityname':'杭州市'},'楼外楼孤山路店','杭州') is True

def test_amap_returns_first_good_landscape_without_downloading_every_photo(tmp_path, monkeypatch):
    from backend.app import place_photos
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY', 'test')
    buffer = BytesIO()
    Image.new('RGB', (960, 540)).save(buffer, 'JPEG')
    calls = []
    def respond(request):
        calls.append(request.url.host)
        if request.url.host == 'restapi.amap.com':
            return httpx.Response(200, json={'pois': [{
                'name': '天坛', 'cityname': '北京市',
                'photos': [{'url': f'https://store.is.autonavi.com/{n}.jpg'} for n in range(4)]
            }]})
        return httpx.Response(200, content=buffer.getvalue())
    client = httpx.Client(transport=httpx.MockTransport(respond))
    monkeypatch.setattr(place_photos.httpx, 'Client', lambda **kwargs: client)
    result = PlacePhotos(tmp_path).lookup('北京', {'title': '天坛', 'kind': 'ATTRACTION'})
    assert result['author'] == '高德地图'
    assert calls == ['restapi.amap.com', 'store.is.autonavi.com']


def test_slow_photo_provider_does_not_block_or_overwrite_fast_hit(tmp_path, monkeypatch):
    from threading import Event
    service = PlacePhotos(tmp_path)
    started, release, finished = Event(), Event(), Event()
    def slow(*args, **kwargs):
        started.set()
        release.wait(3)
        finished.set()
        return {'status': 'AVAILABLE', 'label': 'late'}, b'late'
    def fast(*args, **kwargs):
        assert started.wait(1)
        return {'status': 'AVAILABLE', 'label': 'first'}, b'first'
    monkeypatch.setattr(service, '_lookup_amap', slow)
    monkeypatch.setattr(service, '_lookup_baike', fast)
    monkeypatch.setattr(service, '_opener', lambda: pytest.fail('unexpected wiki query'))
    stop = {'id': 'one', 'title': '天坛', 'kind': 'ATTRACTION'}
    try:
        result = service.lookup('北京市', stop)
        assert result['label'] == 'first' and not finished.is_set()
    finally:
        release.set()
    assert finished.wait(1)
    assert PlacePhotos(tmp_path).cached('北京', {**stop, 'id': 'two'}) == result
    assert len(list(tmp_path.glob('*.jpg'))) == 1

def test_photo_deadline_limits_wait_and_does_not_cache_transient_failure_as_absent(tmp_path, monkeypatch):
    from backend.app import place_photos
    from threading import Event
    service = PlacePhotos(tmp_path)
    monkeypatch.setattr(place_photos, '_SEARCH_BUDGET', 0.1)
    monkeypatch.setattr(place_photos, '_SOURCE_DELAY', 0.01)
    cancelled = Event()
    def stalled(region, names, stop, **kwargs):
        if stop.wait(2):
            cancelled.set()
    for source in ('_lookup_amap', '_lookup_baike', '_lookup_wiki'):
        monkeypatch.setattr(service, source, stalled)
    stop = {'title': '天坛', 'kind': 'ATTRACTION'}
    assert service.lookup('北京', stop)['status'] == 'UNAVAILABLE'
    assert cancelled.wait(1)
    assert service.cached('北京', stop, recheck=True) is None

def test_province_trip_uses_city_for_photos_and_retries_legacy_miss(tmp_path):
    from backend.app.place_photos import _photo_region
    service = PlacePhotos(tmp_path)
    tea = {'kind':'MEAL','title':'恒兴发茶店（博爱南路店）'}
    haikou = {**tea,'place':{'address':'海南省海口市美兰区博爱南路15号'}}
    sanya = {**tea,'place':{'address':'海南省三亚市'}}
    service._save('海南', tea, {'status':'NOT_FOUND','rechecked':True})
    assert service.cached('海南', haikou) is None
    assert _photo_region('海南', haikou) == '海口'
    assert _photo_region('海南省', haikou) == '海口'
    assert _photo_region('上海', haikou) == '上海'
    assert service._key('海南', haikou) == service._key('海口', haikou)
    assert service._key('海南', haikou) != service._key('海南', sanya)
    saved = service._save('海南', tea, {'status':'AVAILABLE','label':'海口恒兴发茶店'}, b'photo')
    assert service.cached('海南', haikou) == saved
    assert service.cached('海南', sanya) is None


def test_branch_lookup_rejects_different_shop_and_accepts_matching_street(tmp_path, monkeypatch):
    from backend.app import place_photos
    from threading import Event
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY', 'test')
    buffer = BytesIO()
    Image.new('RGB', (960, 540)).save(buffer, 'JPEG')
    calls = []
    def respond(request):
        if request.url.host == 'restapi.amap.com':
            if request.url.params['keywords'] != '恒兴发茶店':
                return httpx.Response(200, json={'pois': []})
            return httpx.Response(200,json={'pois':[
                {'name':'恒兴发茶店','cityname':'海口市','address':road,'photos':[{'url':f'https://store.is.autonavi.com/{i}.jpg'}]}
                for i,road in enumerate(['文明中路','博爱南路15号'])
            ]})
        calls.append(request.url.path)
        return httpx.Response(200,content=buffer.getvalue())
    client = httpx.Client(transport=httpx.MockTransport(respond))
    monkeypatch.setattr(place_photos.httpx,'Client',lambda **kwargs:client)
    result = PlacePhotos(tmp_path)._lookup_amap('海口',['恒兴发茶店（博爱南路店）'],Event())
    assert result[0]['status'] == 'AVAILABLE'
    assert calls == ['/1.jpg']
