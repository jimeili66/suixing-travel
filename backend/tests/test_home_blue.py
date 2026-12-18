from datetime import datetime, timedelta
from fastapi.testclient import TestClient

from backend.app.application import create_app
from backend.app.weather_web import WeatherSearch


def test_three_day_forecast_single_batch_and_route_import(tmp_path, monkeypatch):
    batches = []

    def batch(self, city, date, now, forecast_only):
        batches.append(city)
        for offset in range(4):
            key = (datetime.fromisoformat(date) + timedelta(days=offset)).date().isoformat()
            self._store_amap_entry(city, key, True, now, {'city': city, 'date': key})

    monkeypatch.setattr(WeatherSearch, '_search_amap', batch)
    app = create_app(database_url=f'sqlite:///{tmp_path / "home.sqlite3"}',
                     data_dir=tmp_path, uploads_dir=str(tmp_path / 'uploads'), demo_enabled=True)
    with TestClient(app) as client:
        assert client.get('/api/home/forecast?city=杭州').status_code == 401
        auth = client.post('/api/auth/demo', json={}).json()['data']
        client.headers.update({'X-CSRF-Token': auth['csrfToken']})
        for _ in range(2):
            assert len(client.get('/api/home/forecast?city=杭州').json()['data']) == 3
        assert batches == ['杭州']
        date = '2028-01-01'
        trip = client.post('/api/trips', json={'title': '西湖环湖慢游', 'city': '杭州',
                           'startDate': date, 'endDate': date}).json()['data']
        url = f"/api/trips/{trip['id']}/import-guide/apply"
        stops = [{'title': x, 'placeName': x, 'visitMinutes': 60, 'kind': 'ATTRACTION',
                  'notes': '西湖环湖慢游'} for x in ['断桥残雪', '白堤', '曲院风荷', '苏堤']]
        body = {'mode': 'append', 'expectedVersion': trip['version'], 'days': [{'date': date, 'stops': stops}]}
        assert len(client.post(url, json=body).json()['data']['days'][0]['stops']) == 4
        assert client.post(url, json=body).status_code == 409

