from copy import deepcopy
import json

import httpx

from backend.app.travel_times import TravelTimes


def sample():
    return {'id':'trip-a','city':'北京','adcode':'110000','dataMode':'LIVE',
            'preferences':{'travelModes':['WALK']}}


def points():
    return [{'id':'a','title':'天安门广场','order':0,'status':'PLANNED','sourceType':'AI','place':{'name':'天安门广场'}},
            {'id':'b','title':'中国国家博物馆','order':1,'status':'PLANNED','sourceType':'AI','place':{'name':'中国国家博物馆'}}]


def upstream(calls):
    def respond(req):
        calls.append(req)
        if req.url.path.endswith('/place/text'):
            name=req.url.params['keywords']
            return httpx.Response(200,json={'status':'1','pois':[{'name':name,'location':'116.40,39.90','address':'东城区'}]})
        if 'transit' in req.url.path:
            return httpx.Response(200,json={'status':'1','route':{'distance':'1500','transits':[{'duration':'1501','walking_distance':'400','cost':'3'}]}})
        return httpx.Response(200,json={'status':'1','route':{'paths':[{'duration':'601','distance':'700'}]}})
    return httpx.MockTransport(respond)


def test_named_points_get_real_minutes_and_persistent_cache(tmp_path,monkeypatch):
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY','test-only')
    calls=[]; service=TravelTimes(tmp_path,transport=upstream(calls))
    stops=points(); before=deepcopy(stops)
    day={'date':'2030-01-01','stops':stops,'legs':[]}
    leg=service.for_day(sample(),day)[0]
    assert leg['durationMinutes']==11 and leg['distanceMeters']==700
    assert leg['provider']=='AMAP' and leg['endpointSource']=='NAME_MATCH'
    assert len(calls)==3 and stops==before
    cached=TravelTimes(tmp_path,transport=upstream(calls)).for_day(sample(),day)[0]
    assert cached['durationMinutes']==11 and len(calls)==3
    assert 'test-only' not in ''.join(path.read_text(encoding='utf-8') for path in tmp_path.glob('*.json'))


def test_transit_uses_total_time_including_walks_and_keeps_mode(tmp_path,monkeypatch):
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY','test-only')
    trip=sample(); trip['preferences']['travelModes']=['TRANSIT','WALK']
    leg=TravelTimes(tmp_path,transport=upstream([])).for_day(trip,{'date':'2030-01-01','stops':points(),'legs':[]})[0]
    assert leg['mode']=='TRANSIT' and leg['durationMinutes']==26 and leg['walkingMeters']==400


def test_expired_saved_provider_leg_is_requeried_while_user_duration_is_kept(tmp_path,monkeypatch):
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY','test-only')
    calls=[];service=TravelTimes(tmp_path,transport=upstream(calls))
    prior={'id':'saved','fromStopId':'a','toStopId':'b','mode':'WALK','durationMinutes':999,
           'sourceType':'PROVIDER','provider':'AMAP','fetchedAt':'2000-01-01T00:00:00Z'}
    day={'date':'2030-01-01','stops':points(),'legs':[prior]}
    result=service.for_day(sample(),day)[0]
    assert result['durationMinutes']==11 and len(calls)==3
    count=len(calls);result=service.for_day(sample(),{**day,'legs':[{**prior,'sourceType':'USER'}]})[0]
    assert result['durationMinutes']==999 and len(calls)==count


def test_fresh_saved_provider_route_does_not_requery(tmp_path,monkeypatch):
    from backend.app.database import utcnow
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY','test-only')
    calls=[];prior={'id':'saved','fromStopId':'a','toStopId':'b','mode':'WALK','durationMinutes':12,'sourceType':'PROVIDER','fetchedAt':utcnow()}
    result=TravelTimes(tmp_path,transport=upstream(calls)).for_day(sample(),{'stops':points(),'legs':[prior]})[0]
    assert result['durationMinutes']==12 and not calls


def test_mock_coordinates_never_reach_real_route_query(tmp_path,monkeypatch):
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY','test-only')
    calls=[]; trip=sample();trip['dataMode']='DEMO'
    stops=points()
    for stop in stops:stop['place'].update(lon=1.111,lat=2.222,coordSystem='GCJ02')
    TravelTimes(tmp_path,transport=upstream(calls)).for_day(trip,{'date':'2030-01-01','stops':stops,'legs':[]})
    route=next(req for req in calls if '/direction/' in req.url.path)
    assert route.url.params['origin']=='116.4,39.9'


def test_unmatched_poi_stays_unknown_and_no_route_request(tmp_path,monkeypatch):
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY','test-only')
    calls=[]
    def respond(req):
        calls.append(req)
        return httpx.Response(200,json={'status':'1','pois':[{'name':'另一个不相干地点','location':'116.4,39.9'}]})
    leg=TravelTimes(tmp_path,transport=httpx.MockTransport(respond)).for_day(sample(),{'stops':points(),'legs':[]})[0]
    assert leg['durationMinutes'] is None and leg['sourceType']=='UNKNOWN'
    assert not any('/direction/' in req.url.path for req in calls)


def test_venue_suffixes_match_without_selecting_bus_stops_or_parking(tmp_path,monkeypatch):
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY','test-only')
    trip=sample();trip['city']='杭州'
    stops=points();stops[0]['place']['name']='浙江省博物馆之江馆';stops[1]['place']['name']='雷峰塔'
    def respond(req):
        if req.url.path.endswith('/place/text'):
            names=['浙江省博物馆之江馆(公交站)','浙江省博物馆(之江馆区)'] if req.url.params['keywords'].startswith('浙江') else ['雷峰塔景区东停车场','雷峰塔景区']
            return httpx.Response(200,json={'status':'1','pois':[{'name':n,'location':'120.1,30.2'} for n in names]})
        return httpx.Response(200,json={'status':'1','route':{'paths':[{'duration':'601','distance':'700'}]}})
    leg=TravelTimes(tmp_path,transport=httpx.MockTransport(respond)).for_day(trip,{'stops':stops,'legs':[]})[0]
    assert leg['durationMinutes']==11
    assert leg['originName']=='浙江省博物馆(之江馆区)' and leg['destinationName']=='雷峰塔景区'


def test_no_key_and_expired_cache_do_not_make_up_minutes(tmp_path,monkeypatch):
    monkeypatch.delenv('AMAP_WEBSERVICE_KEY',raising=False)
    calls=[]; service=TravelTimes(tmp_path,transport=upstream(calls))
    assert service.for_day(sample(),{'stops':points(),'legs':[]})[0]['durationMinutes'] is None
    assert not calls
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY','test-only')
    service.for_day(sample(),{'stops':points(),'legs':[]})
    for path in tmp_path.glob('*.json'):
        value=json.loads(path.read_text(encoding='utf-8'));value['savedAt']=0;path.write_text(json.dumps(value),encoding='utf-8')
    before=len(calls)
    TravelTimes(tmp_path,transport=upstream(calls)).for_day(sample(),{'stops':points(),'legs':[]})
    assert len(calls)>before


def test_read_only_api_checks_version_and_never_changes_trip(tmp_path,monkeypatch):
    from fastapi.testclient import TestClient
    from backend.app.application import create_app
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY','test-only')
    calls=[]
    app=create_app(database_url=f'sqlite:///{tmp_path / "api.sqlite3"}',data_dir=tmp_path,
                   uploads_dir=tmp_path/'uploads',demo_enabled=True,route_transport=upstream(calls))
    with TestClient(app) as client:
        auth=client.post('/api/auth/demo',json={'persona':'owner'}).json()['data']
        client.headers['X-CSRF-Token']=auth['csrfToken']
        trip=client.get('/api/trips').json()['data'][0]
        before=client.get(f'/api/trips/{trip["id"]}').json()['data']
        # Use the demo date with stops, but never send its mock coordinates.
        url=f'/api/trips/{trip["id"]}/days/2026-11-13/travel-times'
        response=client.post(url,json={'expectedVersion':before['version']})
        assert response.status_code==200
        data=response.json()['data']
        assert len(data['legs'])==4 and data['baseVersion']==before['version']
        assert client.get(f'/api/trips/{trip["id"]}').json()['data']==before
        assert client.post(url,json={'expectedVersion':999}).status_code==409
        assert client.post(url.replace('2026-11-13','2040-01-01'),json={'expectedVersion':before['version']}).status_code==404
        other=client.post('/api/auth/demo',json={'persona':'other'}).json()['data']
        client.headers['X-CSRF-Token']=other['csrfToken']
        assert client.post(url,json={'expectedVersion':before['version']}).status_code==404


def test_read_only_api_rejects_version_changed_during_provider_call(tmp_path,monkeypatch):
    from fastapi.testclient import TestClient
    from backend.app.application import create_app
    from backend.app.database import Trip
    app=create_app(database_url=f'sqlite:///{tmp_path / "race.sqlite3"}',data_dir=tmp_path,uploads_dir=tmp_path/'uploads',demo_enabled=True)
    with TestClient(app) as client:
        auth=client.post('/api/auth/demo',json={'persona':'owner'}).json()['data'];client.headers['X-CSRF-Token']=auth['csrfToken']
        trip=client.get('/api/trips').json()['data'][0]
        def changed(value,day):
            with app.state.db() as db:
                row=db.get(Trip,trip['id']);row.version+=1;db.commit()
            return []
        monkeypatch.setattr(app.state.travel_times,'for_day',changed)
        response=client.post(f'/api/trips/{trip["id"]}/days/2026-11-13/travel-times',json={'expectedVersion':trip['version']})
        assert response.status_code==409
