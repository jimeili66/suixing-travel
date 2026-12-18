from fastapi.testclient import TestClient
from backend.app.application import create_app


def test_trip_organizer(tmp_path):
    app = create_app(database_url=f'sqlite:///{tmp_path / "test.db"}', demo_enabled=True,
                     data_dir=tmp_path, uploads_dir=tmp_path / 'uploads')
    with TestClient(app) as c:
        def login(persona):
            c.headers['X-CSRF-Token'] = c.post('/api/auth/demo', json={'persona':persona}).json()['data']['csrfToken']
        login('owner')
        trip = c.get('/api/trips').json()['data'][0]
        path = f"/api/trips/{trip['id']}/organizer"
        data = c.get(path).json()['data']
        data.update(budget=100000,
            expenses=[dict(title='高铁', category='交通', cents=10050, paid=True)],
            stays=[dict(title='湖畔', address='杭州', arrival='2027-01-01', departure='2027-01-03', cents=20000, paid=False)],
            bookings=[dict(title='博物馆', visit='2027-01-02', remind='2026-12-28T10:00', done=False)])
        assert c.post(path,json=data).status_code == 200
        assert c.post(path,json=data).status_code == 409
        result = c.get(path).json()['data']
        assert result['stays'] == data['stays']
        assert result['version'] == 1
        result['bookings'][0]['done'] = True
        assert c.post(path,json=result).status_code == 200
        assert c.get(path).json()['data']['bookings'][0]['done']
        assert c.post(path,json=result).status_code == 409
        result['stays'][0]['departure']='2026-12-31'
        assert c.post(path,json=result).status_code == 422
        login('other')
        assert c.get(path).status_code in (403,404)

