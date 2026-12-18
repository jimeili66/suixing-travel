from fastapi.testclient import TestClient
from backend.app.application import create_app
from backend.app import travel_extras


def test_home_preview(tmp_path, monkeypatch):
    app = create_app(database_url=f'sqlite:///{tmp_path / "home.sqlite3"}',
                     data_dir=tmp_path, uploads_dir=str(tmp_path / 'uploads'), demo_enabled=True)
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY', '')
    with TestClient(app) as client:
        auth = client.post('/api/auth/demo', json={}).json()['data']
        client.headers.update({'X-CSRF-Token': auth['csrfToken']})
        trip = dict(title='杭州游', city='杭州', startDate='2030-01-01', endDate='2030-01-02',
                    preferences={'pace':'NORMAL'})
        url = '/api/home/routes/'
        before = client.get('/api/trips').json()['data']
        def preview(**kwargs):
            r = client.post(url+'preview', json={'trip':trip, **kwargs})
            assert r.status_code == 200, r.text
            return r.json()['data']
        monkeypatch.setattr(travel_extras, '_deepseek_json',lambda *a,**k:{'order':[1,0,2]})
        places = [{'name':'西湖','lat':30.2,'lon':120.1},{'name':'断桥'},{'name':'龙井'}]
        result = preview(places=places)
        stops = result['days'][0]['stops']
        assert [s['title'] for s in stops] == ['断桥','西湖']
        assert stops[1]['gap'] > 0 and stops[1]['start'] > stops[0]['end']
        assert client.get('/api/trips').json()['data'] == before
        confirm = url+result['token']+'/confirm'
        saved = client.post(confirm)
        assert saved.status_code == 200, saved.text
        assert client.post(confirm).status_code == 409
        detail = client.get('/api/trips/'+saved.json()['data']['id']).json()['data']
        assert detail['days'][0]['stops'][1]['place']['lat'] == 30.2
        assert detail['days'][1]['stops'][0]['mustKeep']
        monkeypatch.setattr(travel_extras, '_deepseek_json',lambda *a,**k:{'order':[0,0]})
        assert sum(len(d['stops']) for d in preview(places=places)['days']) == 3
        monkeypatch.setattr(travel_extras, '_deepseek_json',lambda *a,**k:{
            'days':[{'dayIndex':2,'stops':[{'title':'灵隐寺','visitMinutes':60}]}]})
        assert preview(text='第二天上午去灵隐寺')['days'][0]['date']=='2030-01-02'

