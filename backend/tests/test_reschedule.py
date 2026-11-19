from copy import deepcopy
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from backend.app.reschedule import future_copy
from backend.app.seed import demo_trip
from backend.app.application import create_app


NOW=datetime(2026,11,17,2,tzinfo=timezone.utc)
START=datetime.fromisoformat('2030-02-27T09:00:00+08:00')

def test_copy_moves_all_days_and_keeps_original_actual_records():
    trip=demo_trip();before=deepcopy(trip)
    result=future_copy(trip,START,'21:30',now=NOW)
    assert trip==before and result['id']!=trip['id']
    assert result['startDate']=='2030-02-27' and result['endDate']=='2030-03-03'
    day=result['days'][2];assert day['date']=='2030-03-01'
    assert day['stops'][0]['plannedStartAt']=='2030-03-01T01:30:00Z'
    assert all(s['status']=='PLANNED' and s['actualEndAt'] is None and s['paidCents']==0 for s in day['stops'])
    assert result['dataMode']=='LIVE' and result.get('demoNow') is None
    assert all(s['place']['lat'] is None and s['sourceType']!='MOCK' for s in day['stops'])
    assert all(l['durationMinutes'] is None and l['sourceType']=='UNKNOWN' for l in day['legs'])

@pytest.mark.parametrize('at',[datetime.fromisoformat('2026-11-16T09:00:00+08:00'),NOW,datetime(2030,1,1)])
def test_past_equal_or_naive_departure_is_rejected(at):
    with pytest.raises(ValueError):future_copy(demo_trip(),at,'21:30',now=NOW)

def test_insufficient_day_window_is_rejected_without_touching_trip():
    trip=demo_trip();before=deepcopy(trip)
    with pytest.raises(ValueError):future_copy(trip,START,'16:00',now=NOW)
    assert trip==before


def test_new_copy_discards_expired_live_provider_duration():
    trip=demo_trip();trip['dataMode']='LIVE'
    for leg in trip['days'][2]['legs']:
        leg.update(sourceType='PROVIDER',provider='AMAP',fetchedAt='2000-01-01T00:00:00Z')
    result=future_copy(trip,START,'21:30',now=NOW)
    assert all(leg['durationMinutes'] is None and leg['sourceType']=='UNKNOWN' for leg in result['days'][2]['legs'])
    assert trip['days'][2]['legs'][0]['sourceType']=='PROVIDER'

def test_api_future_copy_and_permissions(tmp_path):
    app=create_app(database_url=f'sqlite:///{tmp_path / "reschedule.sqlite3"}',data_dir=tmp_path,uploads_dir=tmp_path/'uploads',demo_enabled=True)
    with TestClient(app) as client:
        auth=client.post('/api/auth/demo',json={'persona':'owner'}).json()['data'];client.headers['X-CSRF-Token']=auth['csrfToken']
        trip=client.get('/api/trips').json()['data'][0];url=f'/api/trips/{trip["id"]}/reschedule'
        before=client.get(f'/api/trips/{trip["id"]}').json()['data']
        body={'expectedVersion':trip['version'],'departureAt':'2030-02-27T09:00:00+08:00','dailyEndTime':'21:30'}
        response=client.post(url,json=body);assert response.status_code==200,response.text
        data=response.json()['data'];assert data['verifiedFuture'] is True and data['trip']['startDate']=='2030-02-27'
        assert client.get(f'/api/trips/{trip["id"]}').json()['data']==before
        assert client.post(url,json={**body,'departureAt':'2020-01-01T09:00:00+08:00'}).status_code==422
        assert client.post(url,json={**body,'departureAt':'2030-02-27T09:00:00'}).status_code==422
        assert client.post(url,json={**body,'expectedVersion':999}).status_code==409
        other=client.post('/api/auth/demo',json={'persona':'other'}).json()['data'];client.headers['X-CSRF-Token']=other['csrfToken']
        assert client.post(url,json=body).status_code==404
