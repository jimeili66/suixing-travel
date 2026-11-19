from copy import deepcopy
import importlib
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from backend.app.application import create_app
from backend.app.seed import demo_trip


def projection(trip,at):
    module=importlib.import_module('backend.app.time_preview')
    return module.preview_dashboard(trip,datetime.fromisoformat(at))


def test_preview_uses_plan_including_completed_stops_without_modifying_saved_progress():
    trip=demo_trip('游客')
    original=deepcopy(trip)
    day=next(day for day in trip['days'] if day['stops'])
    stop=day['stops'][0]
    at=stop['plannedStartAt']
    result=projection(trip,at)
    assert result['current']['id']==stop['id']
    assert result['current']['status']=='IN_PROGRESS'
    assert result['preview']['mode']=='TIME_PREVIEW'
    assert result['trip']['version']==trip['version']
    assert trip==original


def test_end_boundary_and_gap_show_the_next_place_not_a_fabricated_current_stop():
    trip=demo_trip('游客')
    day=next(day for day in trip['days'] if day['stops'])
    first,second=day['stops'][:2]
    result=projection(trip,first['plannedEndAt'])
    assert result['current'] is None
    assert result['next']['id']==second['id']
    assert result['preview']['phase']=='BETWEEN_STOPS'
    end=projection(trip,day['endAt'])
    assert end['preview']['phase']=='FINISHED' and end['next'] is None


def test_preview_rejects_naive_or_out_of_trip_dates_and_handles_empty_days():
    trip=demo_trip('游客')
    empty=next(day for day in trip['days'] if not day['stops'])
    assert projection(trip,empty['date']+'T12:00:00+08:00')['preview']['phase']=='EMPTY'
    for at in ('2099-01-01T10:00:00+08:00','2026-11-13T10:00:00'):
        with pytest.raises(ValueError):projection(trip,at)
    assert projection(trip,'2026-11-12T16:00:00+00:00')['day']['date']=='2026-11-13'


def test_time_preview_apis_are_private_versioned_read_only_and_weather_uses_selected_date(tmp_path):
    app=create_app(database_url=f'sqlite:///{tmp_path / "preview.sqlite3"}',demo_enabled=True,
                   data_dir=tmp_path,uploads_dir=tmp_path/'uploads')
    calls=[]
    def weather(city,target_date=None,forecast_only=False):
        calls.append((city,target_date,forecast_only))
        return {'city':city,'date':target_date,'conditionType':'FORECAST','temperatureC':None,'lowC':15,'highC':20,
                'description':'多云','status':'AVAILABLE','sourceType':'WEB_SEARCH','sources':[]}
    app.state.weather_search.search=weather
    with TestClient(app) as client:
        auth=client.post('/api/auth/demo',json={'persona':'owner'}).json()['data']
        trip=client.get('/api/trips').json()['data'][0]
        root=f'/api/trips/{trip["id"]}'
        before=client.get(root).json()['data']
        body={'expectedVersion':before['version'],'at':'2026-11-13T10:00:00+08:00'}
        assert client.post(root+'/time-preview',json=body).status_code==403
        client.headers['X-CSRF-Token']=auth['csrfToken']
        assert client.post(root+'/time-preview',json={**body,'expectedVersion':99}).status_code==409
        result=client.post(root+'/time-preview',json=body)
        assert result.status_code==200,result.text
        assert result.json()['data']['current']['title']=='浙江省博物馆之江馆'
        assert calls==[]
        weather_result=client.post(root+'/time-preview/weather',json=body)
        assert weather_result.status_code==200,weather_result.text
        assert calls==[('杭州','2026-11-13',True)]
        assert weather_result.json()['data']['weather']['appliesToItineraryDate'] is True
        assert client.get(root).json()['data']==before
        assert client.post(root+'/time-preview',json={**body,'at':'2099-01-01T10:00:00+08:00'}).status_code==422
        assert client.post(root+'/time-preview',json={**body,'at':'2026-11-13T10:00:00'}).status_code==422
        from backend.app.deepseek import GuideError
        def unavailable(*args,**kwargs):raise GuideError(502,'WEATHER_SEARCH_UNVERIFIED','未查找到天气')
        app.state.weather_search.search=unavailable
        unavailable_result=client.post(root+'/time-preview/weather',json=body)
        assert unavailable_result.status_code==200
        assert unavailable_result.json()['data']['weather']['status']=='UNAVAILABLE'
        assert client.get(root).json()['data']==before
        auth=client.post('/api/auth/demo',json={'persona':'other'}).json()['data']
        client.headers['X-CSRF-Token']=auth['csrfToken']
        assert client.post(root+'/time-preview',json=body).status_code==404
        assert client.post(root+'/time-preview/weather',json=body).status_code==404
