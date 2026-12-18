from datetime import date, timedelta

from fastapi.testclient import TestClient

from backend.app.application import create_app


def test_no_key_local_routes_are_reviewable_and_saveable(tmp_path, monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', '')

    def unexpected(*args, **kwargs):
        raise AssertionError('Local routes must not need a prediction service')

    monkeypatch.setattr('backend.app.itinerary.generate_itinerary', unexpected)
    app = create_app(database_url=f'sqlite:///{tmp_path / "travel.db"}', data_dir=tmp_path,
                     uploads_dir=tmp_path / 'uploads', demo_enabled=True)
    with TestClient(app) as client:
        caps = client.get('/api/capabilities').json()['data']
        assert not caps['aiGuide']['available']
        assert len(caps['localRoutes']) == 10
        client.headers['X-CSRF-Token'] = client.post('/api/auth/demo', json={'persona': 'owner'}).json()['data']['csrfToken']
        start = date.today() + timedelta(days=10)
        days = [(start + timedelta(days=i)).isoformat() for i in range(4)]
        for city in ['杭州', '未收录城市']:
            trip = client.post('/api/trips', json={'city':city, 'title':city, 'startDate':days[0],
                                'endDate':days[-1], 'contextMode':'VISITOR'}).json()['data']
            path = '/api/trips/' + trip['id']
            for i, day in enumerate(days):
                api = path + '/days/' + day + '/ai-itinerary'
                version = {'expectedVersion':trip['version']}
                response = client.post(api, json=version)
                if city == '未收录城市' or i == 3:
                    assert response.json()['error']['code'] == 'NO_LOCAL_ROUTE'
                    break
                proposal = response.json()['data']
                assert proposal['provider'] == 'LOCAL' and len(proposal['stops']) >= 2
                assert not client.get(path).json()['data']['days'][i]['stops']
                assert client.post(api + '/' + proposal['proposalId'] + '/apply',json=version).status_code == 200
                trip = client.get(path).json()['data']
                assert trip['days'][i]['stops'][0]['sourceType'] == 'LOCAL'
