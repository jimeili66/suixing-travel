import os

import httpx
import pytest

from backend.app.place_photos import PlacePhotos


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
