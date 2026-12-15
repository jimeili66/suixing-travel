import copy
import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app.application import create_app
from backend.app.deepseek import GuideError
from backend.app.weather_web import WeatherSearch, verified_weather


NOW = datetime(2026, 11, 14, 3, 0, tzinfo=timezone(timedelta(hours=8)))
URL = 'https://www.weather.com.cn/weather/101210101.shtml'


def forecast(**changes):
    return dict(city='杭州', date='2026-11-14', conditionType='FORECAST', temperatureC=None,
                lowC=15, highC=19, description='小雨转多云', observedAt=None, sourceUrl=URL, **changes)


def upstream(value=None, source=None, searched=True):
    value = value or forecast()
    source = source or {'url': URL, 'title': '杭州天气预报', 'snippet': '13日 多云 18℃/14℃ # 14日（周六）小雨转多云 19℃/15℃ # 15日 多云 20℃/14℃', 'published_at': '2026-11-13T12:00:00Z'}
    return {'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(value),
            'server_tool_calls': [{'calls': [{'type': 'deepseek_web_search', 'status': 'completed', 'sources': [source]}]}] if searched else []}}],
            'usage': {'server_tool_use': {'tool_search': 1 if searched else 0}}}


@pytest.fixture(autouse=True)
def configured(monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-private-test')


def service_for(payload, calls=None, cache_dir=None, clock=None):
    def respond(request):
        if calls is not None:
            calls.append(request)
        return httpx.Response(200, json=payload)
    return WeatherSearch(transport=httpx.MockTransport(respond), clock=clock or (lambda: NOW), cache_dir=cache_dir)


def test_disk_weather_cache_survives_restart_without_settings_or_http(tmp_path, monkeypatch):
    calls = []
    expected = service_for(upstream(), calls, cache_dir=tmp_path).search('杭州')
    records = list(tmp_path.glob('*.json'))
    assert len(records) == 1
    assert len(records[0].stem) == 64
    assert 'sk-private-test' not in records[0].read_text(encoding='utf-8')
    monkeypatch.delenv('DEEPSEEK_API_KEY')
    restarted = service_for({}, calls, cache_dir=tmp_path)
    actual = restarted.search('杭州')
    assert actual == expected
    actual['sources'][0]['title'] = 'changed'
    assert restarted.cached('杭州') == expected
    assert len(calls) == 1


def test_disk_weather_cache_expires_at_ten_minutes(tmp_path):
    calls = []
    service_for(upstream(), calls, cache_dir=tmp_path).search('杭州')
    restarted = service_for(upstream(), calls, cache_dir=tmp_path, clock=lambda: NOW + timedelta(minutes=10))
    assert restarted.cached('杭州') is None
    restarted.search('杭州')
    assert len(calls) == 2


@pytest.mark.parametrize('mutate', [
    lambda d: d.update(storedAt='2026-11-13T00:00:00Z'),
    lambda d: d.update(storedAt='2026-11-15T00:00:00Z'),
    lambda d: d.update(policy='obsolete-policy'),
    lambda d: d['result'].update(city='北京'),
    lambda d: d['result'].update(date='2026-11-15'),
    lambda d: d['result'].update(status='UNAVAILABLE'),
    lambda d: d['result'].update(fetchedAt='2026-11-13T00:00:00Z'),
    lambda d: d['result'].update(temperatureC=19),
    lambda d: d['result']['sources'][0].update(url='https://evil.example/weather'),
    lambda d: d['proof']['choices'][0]['message'].update(server_tool_calls=[]),
    lambda d: d['proof']['choices'][0]['message'].update(content=json.dumps({**forecast(), 'highC': 30})),
])
def test_disk_weather_cache_rejects_tampered_metadata_or_unverified_proof(tmp_path, mutate):
    service_for(upstream(), cache_dir=tmp_path).search('杭州')
    path = next(tmp_path.glob('*.json'))
    record = json.loads(path.read_text(encoding='utf-8'))
    mutate(record)
    path.write_text(json.dumps(record), encoding='utf-8')
    assert service_for({}, cache_dir=tmp_path).cached('杭州') is None


def test_disk_weather_cache_isolates_city_day_mode_and_invalid_json(tmp_path):
    service_for(upstream(), cache_dir=tmp_path).search('杭州')
    restarted = service_for({}, cache_dir=tmp_path)
    assert restarted.cached('北京') is None
    assert restarted.cached('杭州', target_date='2026-11-15') is None
    assert restarted.cached('杭州', forecast_only=True) is None
    assert restarted.cached('杭州市') is not None
    assert restarted.cached('../../outside') is None
    path = next(tmp_path.glob('*.json'))
    path.write_text('{broken', encoding='utf-8')
    assert service_for({}, cache_dir=tmp_path).cached('杭州') is None


def test_disk_weather_cache_preserves_future_forecast_and_alternate_proof(tmp_path):
    data = future_forecast_payload()
    selected = 'https://other.example/weather'
    data['choices'][0]['message']['content'] = json.dumps({**forecast(), 'date': '2026-11-16', 'sourceUrl': selected})
    data['choices'][0]['message']['server_tool_calls'][0]['calls'][0]['sources'].append(
        {'url': selected, 'title': '杭州预报', 'snippet': '16日 晴 21℃/12℃', 'published_at': '2026-11-13T18:00:00Z'})
    expected = service_for(data, cache_dir=tmp_path).search('杭州', target_date='2026-11-16', forecast_only=True)
    actual = service_for({}, cache_dir=tmp_path).search('杭州', target_date='2026-11-16', forecast_only=True)
    assert actual == expected
    assert actual['temperatureC'] is None
    assert actual['observedAt'] is None


def test_disk_weather_cache_never_persists_failures_and_tolerates_unwritable_directory(tmp_path):
    with pytest.raises(GuideError):
        service_for(upstream(searched=False), cache_dir=tmp_path).search('杭州')
    assert list(tmp_path.iterdir()) == []
    blocked = tmp_path / 'file'
    blocked.write_text('not a directory', encoding='utf-8')
    service = service_for(upstream(), cache_dir=blocked)
    assert service.search('杭州')['status'] == 'AVAILABLE'
    assert service.cached('杭州')['status'] == 'AVAILABLE'


def test_disk_weather_cache_bounds_records_and_uses_hashed_private_names(tmp_path):
    for index in range(130):
        city = f'城市{index}'
        data = upstream({**forecast(), 'city': city},
                        {'url': URL, 'title': city + '天气预报', 'snippet': '14日 小雨转多云 19℃/15℃',
                         'published_at': '2026-11-13T12:00:00Z'})
        service_for(data, cache_dir=tmp_path).search(city)
    paths = list(tmp_path.iterdir())
    assert len(paths) <= 128
    assert all(len(path.stem) == 64 and path.suffix == '.json' for path in paths)
    assert service_for({}, cache_dir=tmp_path).cached('城市129')['status'] == 'AVAILABLE'


def test_forecast_has_verified_search_source_without_fabricated_current_temperature():
    calls = []
    service = service_for(upstream(), calls)
    result = service.search('杭州')
    payload = json.loads(calls[0].content)
    assert payload['tools'] == [{'type': 'deepseek_web_search'}]
    assert 'response_format' not in payload  # web tools accept text responses only
    assert str(calls[0].url) == 'https://api.deepseek.com/chat/completions'
    assert result['date'] == '2026-11-14'
    assert result['sourceType'] == 'WEB_SEARCH'
    assert result['conditionType'] == 'FORECAST'
    assert result['temperatureC'] is None
    assert (result['lowC'], result['highC']) == (15, 19)
    assert result['sources'][0]['url'] == URL
    assert result['reportedAt'] == '2026-11-13T12:00:00Z'
    assert result['reportedAtKind'] == 'SEARCH_SOURCE_TIME'
    assert 'sk-private-test' not in json.dumps(result)


def test_real_but_unsupported_selected_page_does_not_hide_verified_tomorrow_forecast():
    selected='http://www.tqyb.com.cn/huangpu/report/2026-11-14/example.html'
    value={**forecast(),'date':'2026-11-15','lowC':19,'highC':27,'description':'多云','sourceUrl':selected}
    data=upstream(value,{'url':selected,'title':'未来两天有小雨','published_at':'2026-11-13T18:00:00Z',
                         'snippet':'15日 多云19～27℃'})
    data['choices'][0]['message']['server_tool_calls'][0]['calls'][0]['sources'].append({
        'url':URL,'title':'杭州7天天气预报','published_at':'2026-11-13T18:00:00Z',
        'snippet':'14日（今天）晴 25℃/18℃ # 15日（明天）多云转小雨 23℃/17℃ # 16日 晴 24℃/18℃'})
    result=service_for(data).search('杭州',target_date='2026-11-15',forecast_only=True)
    assert result['date']=='2026-11-15' and (result['lowC'],result['highC'])==(17,23)
    assert result['description']=='多云转小雨'
    assert result['sources'][0]['url']==URL


def test_alternate_forecast_cannot_use_other_day_or_stale_official_source():
    selected='http://www.tqyb.com.cn/report/example.html'
    for snippet,published in [('16日 多云23℃/17℃','2026-11-13T18:00:00Z'),
                              ('15日 多云23℃/17℃','2026-11-01T18:00:00Z')]:
        data=upstream({**forecast(),'date':'2026-11-15','sourceUrl':selected},
                      {'url':selected,'title':'地方气象预报','snippet':'15日 小雨19℃/15℃','published_at':'2026-11-13T18:00:00Z'})
        data['choices'][0]['message']['server_tool_calls'][0]['calls'][0]['sources'].append({
            'url':URL,'title':'杭州天气预报','published_at':published,'snippet':snippet})
        with pytest.raises(GuideError):service_for(data).search('杭州',target_date='2026-11-15',forecast_only=True)


def test_nmc_table_style_adjacent_high_low_temperatures_are_supported():
    url = 'https://www.nmc.cn/publish/forecast/AGD/guangzhou.html'
    value = {**forecast(), 'city': '广州', 'lowC': 20, 'highC': 26, 'description': '晴', 'sourceUrl': url}
    source = {'url': url, 'title': '广州-天气预报', 'snippet': '广州20.2℃ ... 11-14 08:00 11/14 周六 晴 无持续风向 微风 26℃ 20℃ ... 北风', 'published_at': '2026-11-13T16:00:00Z'}
    result = service_for(upstream(value, source)).search('广州')
    assert (result['lowC'], result['highC']) == (20, 26)
    assert result['temperatureC'] is None


def test_temperature_fraction_without_first_degree_sign_is_not_a_calendar_date():
    value = {**forecast(), 'city': '广州', 'lowC': 20, 'highC': 26, 'description': '晴'}
    source = {'url': URL, 'title': '广州天气预报', 'snippet': '14日（今天）晴 26/20℃ # 15日 多云 25/19℃', 'published_at': '2026-11-13T16:00:00Z'}
    result = service_for(upstream(value, source)).search('广州')
    assert (result['lowC'], result['highC']) == (20, 26)


@pytest.mark.parametrize('mutate', [
    lambda d: d['choices'][0]['message'].update(server_tool_calls=[]),
    lambda d: d['choices'][0]['message'].update(content=json.dumps({**forecast(), 'sourceUrl': 'https://evil.example/weather'})),
    lambda d: d['choices'][0]['message'].update(content=json.dumps({**forecast(), 'city': '北京'})),
    lambda d: d['choices'][0]['message'].update(content=json.dumps({**forecast(), 'date': '2026-11-13'})),
    lambda d: d['choices'][0]['message'].update(content=json.dumps({**forecast(), 'temperatureC': 19})),
    lambda d: d['choices'][0]['message'].update(content=json.dumps({**forecast(), 'highC': 25})),
    lambda d: d['choices'][0]['message'].update(content=json.dumps({**forecast(), 'highC': 15})),
    lambda d: d['choices'][0]['message']['server_tool_calls'][0]['calls'][0]['sources'][0].update(published_at='2026-11-01T00:00:00Z'),
    lambda d: d['choices'][0]['message']['server_tool_calls'][0]['calls'][0]['sources'][0].update(title='北京天气预报'),
    lambda d: d['choices'][0]['message']['server_tool_calls'][0]['calls'][0]['sources'][0].update(snippet='15日 小雨19℃/15℃'),
    lambda d: d['choices'][0].update(finish_reason='length'),
    lambda d: d['choices'][0]['message'].update(content=json.dumps({**forecast(), 'description': '晴朗'})),
    lambda d: d['choices'][0]['message']['server_tool_calls'][0]['calls'][0]['sources'][0].update(snippet='2026年10月14日 小雨转多云 19℃/15℃'),
    lambda d: d['choices'][0]['message']['server_tool_calls'][0]['calls'][0]['sources'][0].update(snippet='2025年11月14日 小雨转多云 19℃/15℃'),
])
def test_unverified_wrong_date_stale_or_invented_data_is_rejected(mutate):
    data = upstream()
    mutate(data)
    with pytest.raises(GuideError) as error:
        service_for(data).search('杭州')
    assert error.value.code == 'WEATHER_SEARCH_UNVERIFIED'


def test_observation_needs_recent_timestamp_and_matching_source_text():
    value = {**forecast(), 'conditionType': 'OBSERVATION', 'description': '小雨', 'temperatureC': 17, 'lowC': None, 'highC': None, 'observedAt': '2026-11-14T02:00:00+08:00'}
    source = {'url': URL, 'title': '杭州天气实况', 'snippet': '2026年11月14日 02:00更新 当前气温17℃ 小雨', 'published_at': '2026-11-13T18:00:00Z'}
    result = service_for(upstream(value, source)).search('杭州')
    assert result['temperatureC'] == 17
    assert result['observedAt'] == value['observedAt']
    source['snippet'] = '14日 预报17℃'
    with pytest.raises(GuideError):
        service_for(upstream(value, source)).search('杭州')


def test_observation_temperature_cannot_be_taken_from_another_hour_forecast():
    value = {**forecast(), 'conditionType': 'OBSERVATION', 'description': '小雨', 'temperatureC': 25, 'lowC': None, 'highC': None, 'observedAt': '2026-11-14T02:00:00+08:00'}
    source = {'url': URL, 'title': '杭州天气', 'snippet': '2026年11月14日 02:00更新 当前气温17℃ 小雨；14:00 预报25℃ 晴', 'published_at': '2026-11-13T18:00:00Z'}
    with pytest.raises(GuideError):
        service_for(upstream(value, source)).search('杭州')


def test_comma_separated_forecast_cannot_supply_an_observation():
    value = {**forecast(), 'conditionType': 'OBSERVATION', 'description': '小雨', 'temperatureC': 19, 'lowC': None, 'highC': None, 'observedAt': '2026-11-14T02:00:00+08:00'}
    source = {'url': URL, 'title': '杭州天气', 'snippet': '14日02:00 当前气温15℃，今日预报19℃ 小雨', 'published_at': '2026-11-13T18:00:00Z'}
    with pytest.raises(GuideError):
        service_for(upstream(value, source)).search('杭州')


def test_cache_is_bounded_copied_and_expires_after_ten_minutes():
    calls = []
    service = service_for(upstream(), calls)
    result = service.search('杭州')
    result['sources'][0]['title'] = 'tampered'
    assert service.search('杭州')['sources'][0]['title'] == '杭州天气预报'
    assert len(calls) == 1
    service.clock = lambda: NOW + timedelta(minutes=11)
    assert service.cached('杭州') is None
    service.search('杭州')
    assert len(calls) == 2


def future_forecast_payload():
    value = {**forecast(), 'date': '2026-11-16', 'description': '晴', 'lowC': 12, 'highC': 21}
    source = {'url': URL, 'title': '杭州天气预报',
              'snippet': '2026年11月15日 多云 20℃/14℃ # 16日 晴 21℃/12℃ # 17日 小雨 19℃/11℃',
              'published_at': '2026-11-13T18:00:00Z'}
    return upstream(value, source)


def test_target_date_forecast_uses_requested_day_and_actual_fetch_time():
    calls = []
    result = service_for(future_forecast_payload(), calls).search('杭州', target_date='2026-11-16', forecast_only=True)
    assert result['date'] == '2026-11-16'
    assert result['conditionType'] == 'FORECAST'
    assert (result['lowC'], result['highC']) == (12, 21)
    assert result['temperatureC'] is None
    assert result['observedAt'] is None
    assert result['fetchedAt'] == NOW.isoformat(timespec='seconds')
    prompt = json.loads(calls[0].content)['messages'][0]['content']
    assert '2026-11-16' in prompt
    assert NOW.isoformat() in prompt
    assert '逐小时' in prompt
    assert 'FORECAST' in prompt
    assert '每日预报' in prompt


def test_verified_weather_can_validate_a_specific_day_without_changing_actual_now():
    result = verified_weather(future_forecast_payload(), '杭州', NOW, target_date='2026-11-16', forecast_only=True)
    assert result['date'] == '2026-11-16'
    assert result['reportedAt'] == '2026-11-13T18:00:00Z'


@pytest.mark.parametrize('mutate', [
    lambda d: d['choices'][0]['message'].update(content=json.dumps({**forecast(), 'date': '2026-11-14'})),
    lambda d: d['choices'][0]['message']['server_tool_calls'][0]['calls'][0]['sources'][0].update(snippet='2026年11月15日 晴 21℃/12℃'),
    lambda d: d['choices'][0]['message']['server_tool_calls'][0]['calls'][0]['sources'][0].update(published_at='2026-11-10T18:00:00Z'),
    # A future-dated publication may match simulation time but is not published yet.
    lambda d: d['choices'][0]['message']['server_tool_calls'][0]['calls'][0]['sources'][0].update(published_at='2026-11-16T00:00:00Z'),
])
def test_target_date_rejects_wrong_day_and_sources_not_fresh_at_actual_now(mutate):
    data = future_forecast_payload()
    mutate(data)
    service = service_for(data)
    with pytest.raises(GuideError) as error:
        service.search('杭州', target_date='2026-11-16', forecast_only=True)
    assert error.value.code == 'WEATHER_SEARCH_UNVERIFIED'
    assert service.cached('杭州', target_date='2026-11-16', forecast_only=True) is None


def test_forecast_only_does_not_substitute_recent_observation_even_for_today():
    value = {**forecast(), 'conditionType': 'OBSERVATION', 'description': '小雨', 'temperatureC': 17,
             'lowC': None, 'highC': None, 'observedAt': '2026-11-14T02:00:00+08:00'}
    source = {'url': URL, 'title': '杭州天气实况', 'snippet': '2026年11月14日 02:00更新 当前气温17℃ 小雨',
              'published_at': '2026-11-13T18:00:00Z'}
    with pytest.raises(GuideError) as error:
        service_for(upstream(value, source)).search('杭州', target_date='2026-11-14', forecast_only=True)
    assert error.value.code == 'WEATHER_SEARCH_UNVERIFIED'


def test_forecast_cache_isolated_by_city_requested_day_and_forecast_only():
    calls = []
    payloads = [upstream(), upstream(), future_forecast_payload(), future_forecast_payload()]

    def respond(request):
        calls.append(request)
        return httpx.Response(200, json=payloads[len(calls) - 1])

    service = WeatherSearch(transport=httpx.MockTransport(respond), clock=lambda: NOW)
    service.search('杭州')
    assert service.cached('杭州', target_date='2026-11-14', forecast_only=True) is None
    service.search('杭州', target_date='2026-11-14', forecast_only=True)
    assert service.cached('杭州', target_date='2026-11-16', forecast_only=True) is None
    preview = service.search('杭州', target_date='2026-11-16', forecast_only=True)
    preview['sources'][0]['title'] = 'tampered'
    assert service.cached('杭州', target_date='2026-11-16', forecast_only=True)['sources'][0]['title'] == '杭州天气预报'
    assert service.cached('北京', target_date='2026-11-16', forecast_only=True) is None
    assert service.cached('杭州')['date'] == '2026-11-14'
    assert service.cached('杭州', target_date='2026-11-16') is None
    service.search('杭州', target_date='2026-11-16')
    assert len(calls) == 4
    service.clock = lambda: NOW + timedelta(minutes=11)
    assert service.cached('杭州', target_date='2026-11-16', forecast_only=True) is None


def test_weather_api_is_explicit_private_versioned_and_not_demo_dated(tmp_path):
    from backend.app.deepseek import settings
    calls = []
    transport = httpx.MockTransport(lambda request: (calls.append(request), httpx.Response(200, json=upstream()))[1])
    app = create_app(database_url=f'sqlite:///{tmp_path / "web.sqlite3"}', demo_enabled=True,
                     data_dir=tmp_path, uploads_dir=tmp_path / 'uploads', weather_transport=transport)
    app.state.weather_search.clock = lambda: NOW
    with TestClient(app) as client:
        auth = client.post('/api/auth/demo', json={'persona': 'owner'}).json()['data']
        client.headers['X-CSRF-Token'] = auth['csrfToken']
        trip_id = client.get('/api/trips').json()['data'][0]['id']
        before = client.get(f'/api/trips/{trip_id}').json()['data']
        client.get(f'/api/trips/{trip_id}/days/2026-11-13/dashboard')
        assert calls == []
        url = f'/api/trips/{trip_id}/days/2026-11-13/weather-search'
        assert client.post(url, json={'expectedVersion': 2}).status_code == 409
        data = client.post(url, json={'expectedVersion': 1}).json()['data']
        assert data['weather']['date'] == '2026-11-14'
        assert data['weather']['appliesToItineraryDate'] is False
        assert len(calls) == 1
        assert client.get(f'/api/trips/{trip_id}').json()['data'] == before
        assert client.get(f'/api/trips/{trip_id}/days/2026-11-13/dashboard').json()['data']['conditions']['weather']['sourceType'] == 'WEB_SEARCH'
        assert len(calls) == 1
        for _ in range(3):
            assert client.post(url, json={'expectedVersion': 1}).status_code == 200
        assert client.post(url, json={'expectedVersion': 1}).status_code == 429
        client.headers.pop('X-CSRF-Token')
        assert client.post(url, json={'expectedVersion': 1}).status_code == 403
        auth = client.post('/api/auth/demo', json={'persona': 'other'}).json()['data']
        client.headers['X-CSRF-Token'] = auth['csrfToken']
        assert client.post(url, json={'expectedVersion': 1}).status_code == 404


def test_amap_weather_fast_path_serves_live_observation_forecast_and_falls_back(monkeypatch):
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY', 'amap-test-key')
    amap_calls = []
    deepseek_calls = []

    def amap_respond(request):
        amap_calls.append(request)
        url = str(request.url)
        if '/v3/config/district' in url:
            return httpx.Response(200, json={'status': '1', 'districts': [{'name': '杭州市', 'adcode': '330100', 'level': 'city'}]})
        if '/v3/weather/weatherInfo' in url:
            if request.url.params.get('extensions') == 'base':
                return httpx.Response(200, json={'status': '1', 'lives': [{
                    'city': '杭州市', 'adcode': '330100', 'weather': '晴', 'temperature': '18',
                    'temperature_float': '18.0', 'reporttime': '2026-11-14 02:30:00'}]})
            return httpx.Response(200, json={'status': '1', 'forecasts': [{
                'city': '杭州市', 'adcode': '330100', 'reporttime': '2026-11-14 02:30:00',
                'casts': [
                    {'date': '2026-11-14', 'dayweather': '小雨', 'nightweather': '多云', 'daytemp': '19', 'nighttemp': '15'},
                    {'date': '2026-11-15', 'dayweather': '晴', 'nightweather': '晴', 'daytemp': '22', 'nighttemp': '12'},
                ]}]})
        return httpx.Response(404)

    def deepseek_respond(request):
        deepseek_calls.append(request)
        return httpx.Response(200, json=upstream(
            {**forecast(), 'date': '2026-11-20', 'lowC': 10, 'highC': 16, 'description': '多云'},
            {'url': URL, 'title': '杭州天气预报', 'snippet': '20日 多云 16℃/10℃', 'published_at': '2026-11-13T12:00:00Z'}))

    service = WeatherSearch(
        transport=httpx.MockTransport(deepseek_respond),
        amap_transport=httpx.MockTransport(amap_respond),
        clock=lambda: NOW,
    )
    live = service.search('杭州')
    assert live['status'] == 'AVAILABLE' and live['provider'] == 'AMAP' and live['sourceType'] == 'WEB_SEARCH'
    assert live['conditionType'] == 'OBSERVATION' and live['temperatureC'] == 18.0 and live['description'] == '晴'
    assert len(deepseek_calls) == 0

    tomorrow = service.search('杭州', target_date='2026-11-15', forecast_only=True)
    assert tomorrow['provider'] == 'AMAP' and tomorrow['conditionType'] == 'FORECAST'
    assert (tomorrow['lowC'], tomorrow['highC']) == (12.0, 22.0) and tomorrow['description'] == '晴'
    # Adcode was cached, so district lookup only happened once across both searches
    assert sum(1 for r in amap_calls if '/v3/config/district' in str(r.url)) == 1
    assert len(deepseek_calls) == 0

    # Date outside Amap's 4-day window falls back cleanly to DeepSeek
    far_future = service.search('杭州', target_date='2026-11-20', forecast_only=True)
    assert far_future['provider'] == 'DEEPSEEK' and far_future['date'] == '2026-11-20'
    assert len(deepseek_calls) == 1
