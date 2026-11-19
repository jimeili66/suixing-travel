import httpx
import json
import pytest
from fastapi.testclient import TestClient
from backend.app.application import create_app


@pytest.fixture
def map_client(tmp_path, monkeypatch):
    monkeypatch.setenv('AMAP_JS_KEY', 'browser-key-test-only')
    monkeypatch.setenv('AMAP_SECURITY_JS_CODE', 'security-code-test-only')
    monkeypatch.setenv('BAIDU_BROWSER_AK', 'baidu-ak-test-only')
    captured = []
    def respond(request):
        captured.append(request)
        if request.url.params.get('callback'):
            kind='application/octet-stream' if request.url.path=='/v3/log/init' and request.url.params.get('s')=='rsv3' else 'application/json'
            return httpx.Response(200,text=request.url.params['callback']+'('+json.dumps({'status':'1','info':'OK'})+');',headers={'content-type':kind})
        return httpx.Response(200, json={'status': '1', 'geocodes': []})
    application = create_app(database_url=f'sqlite:///{tmp_path / "maps.sqlite3"}', demo_enabled=True,
                             data_dir=tmp_path, uploads_dir=tmp_path / 'uploads',
                             map_proxy_transport=httpx.MockTransport(respond))
    with TestClient(application) as client:
        client.post('/api/auth/demo', json={'persona': 'owner'})
        yield client, captured


def test_map_configuration_never_returns_security_code(map_client):
    client, _ = map_client
    result = client.get('/api/maps/config?provider=amap')
    assert result.status_code == 200
    data = result.json()['data']
    assert data['available'] is True
    assert data['browserKey'] == 'browser-key-test-only'
    assert data['securityProxyPath'] == '/_AMapService'
    assert 'security-code-test-only' not in result.text
    assert 'securityJsCode' not in result.text
    baidu = client.get('/api/maps/config?provider=baidu').json()['data']
    assert baidu['sdkVersion'] == '4.0'
    assert baidu['browserKey'] == 'baidu-ak-test-only'


def test_map_configuration_requires_login(map_client):
    client, _ = map_client
    client.cookies.clear()
    assert client.get('/api/maps/config?provider=amap').status_code == 401
    assert client.get('/_AMapService/v3/place/text').status_code == 401


def test_sdk_jsonp_is_javascript_even_when_vendor_labels_it_json(map_client):
    client,_=map_client
    response=client.get('/_AMapService/v3/geocode/geo?callback=jsonp_sdk_123&address=杭州')
    assert response.status_code==200
    assert response.headers['content-type'].startswith('application/javascript')
    assert response.text.startswith('jsonp_sdk_123(')
    assert response.headers.get('x-content-type-options')=='nosniff'
    assert client.get('/_AMapService/v3/geocode/geo?callback=alert(1)').status_code==422


def test_sdk_initialization_uses_fixed_authenticated_proxy_and_private_code(map_client):
    client,captured=map_client
    response=client.get('/_AMapService/v3/log/init?callback=jsonp_sdk_init&product=JsInit')
    assert response.status_code==200
    assert captured[-1].url.host=='restapi.amap.com'
    assert captured[-1].url.path=='/v3/log/init'
    assert captured[-1].url.params['jscode']=='security-code-test-only'
    assert response.headers['content-type'].startswith('application/javascript')


def test_sdk_initialization_octet_stream_is_only_accepted_as_expected_jsonp(map_client):
    client,_=map_client
    response=client.get('/_AMapService/v3/log/init?callback=jsonp_sdk_init&product=JsInit&s=rsv3')
    assert response.status_code==200
    assert response.headers['content-type'].startswith('application/javascript')
    assert response.text.startswith('jsonp_sdk_init(')


def test_amap_proxy_restricts_target_and_injects_private_code(map_client):
    client, captured = map_client
    response = client.get('/_AMapService/v3/place/text?key=browser-key-test-only&keywords=杭州博物馆')
    assert response.status_code == 200, response.text
    assert captured[-1].url.host == 'restapi.amap.com'
    assert captured[-1].url.params['jscode'] == 'security-code-test-only'
    assert 'security-code-test-only' not in response.text
    before = len(captured)
    assert client.get('/_AMapService/https://evil.example').status_code == 404
    assert client.get('/_AMapService/v3/place/text?url=https://evil.example').status_code == 422
    assert len(captured) == before


def test_map_html_referrer_supports_provider_domain_restrictions(map_client):
    client, _ = map_client
    assert client.get('/index.html').headers['referrer-policy'] == 'strict-origin-when-cross-origin'


def test_missing_map_configuration_is_explicit_and_does_not_query_provider(map_client, monkeypatch):
    client, captured = map_client
    monkeypatch.setenv('AMAP_JS_KEY', '')
    response = client.get('/api/maps/config?provider=amap')
    data = response.json()['data']
    assert data['available'] is False
    assert data['browserKey'] is None
    assert 'AMAP_JS_KEY' in data['missingFields']
    assert client.get('/_AMapService/v3/geocode/geo').status_code == 503
    assert not captured


def test_environment_file_cannot_be_downloaded(map_client):
    client, _ = map_client
    assert client.get('/.env').status_code == 404
    assert client.get('/js/../../.env').status_code == 404
