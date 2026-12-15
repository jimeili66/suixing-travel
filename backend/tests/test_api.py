from concurrent.futures import ThreadPoolExecutor
import io

import pytest
from fastapi.testclient import TestClient

from backend.app.main import create_app


@pytest.fixture
def app(tmp_path):
    return create_app(database_url=f'sqlite:///{tmp_path / "test.sqlite3"}', demo_enabled=True,
                      data_dir=tmp_path, uploads_dir=tmp_path / 'uploads')


@pytest.fixture
def client(app):
    with TestClient(app) as client:
        yield client


def demo(client, persona='owner'):
    response = client.post('/api/auth/demo', json={'persona': persona})
    assert response.status_code == 200, response.text
    user = response.json()['data']
    client.headers['X-CSRF-Token'] = user['csrfToken']
    return user


def own_trip(client):
    demo(client)
    response = client.get('/api/trips')
    assert response.status_code == 200
    return client.get('/api/trips/' + response.json()['data'][0]['id']).json()['data']


def test_health_and_private_access(client):
    assert client.get('/api/health').status_code == 200
    assert client.get('/api/trips').status_code == 401


def test_only_configured_admin_can_list_registered_accounts(tmp_path, monkeypatch):
    database_url = f'sqlite:///{tmp_path / "accounts.sqlite3"}'

    def new_app():
        return create_app(database_url=database_url, data_dir=tmp_path,
                          uploads_dir=tmp_path / 'uploads', demo_enabled=True)

    def register(client, name, display_name):
        response = client.post('/api/auth/register', json={
            'username': name, 'displayName': display_name, 'password': 'Travelpass123!',
        })
        assert response.status_code == 200
        return response.json()['data']

    monkeypatch.setenv('ADMIN_USER_IDS', '')
    with TestClient(new_app()) as client:
        admin = register(client, 'admin-sample', '管理员')
        assert admin['isAdmin'] is False
        assert client.get('/api/admin/users').status_code == 403
        regular = register(client, 'visitor-sample', '新游客')
        demo_user = demo(client)

    monkeypatch.setenv('ADMIN_USER_IDS', f'{admin["id"]},{demo_user["id"]}')
    with TestClient(new_app()) as client:
        assert client.get('/admin/users').status_code == 200
        assert client.get('/api/admin/users').status_code == 401
        assert demo(client)['isAdmin'] is False
        assert client.get('/api/admin/users').status_code == 403
        for user, allowed in ((regular, False), (admin, True)):
            response = client.post('/api/auth/login', json={
                'username': user['username'], 'password': 'Travelpass123!',
            })
            assert response.json()['data']['isAdmin'] is allowed
            assert client.get('/api/auth/me').json()['data']['isAdmin'] is allowed
            assert client.get('/api/admin/users').status_code == (200 if allowed else 403)

        response = client.get('/api/admin/users', params={'pageSize': 1})
        assert response.headers['cache-control'] == 'no-store'
        listing = response.json()['data']
        assert listing['total'] == 2
        assert len(listing['users']) == 1
        other_page = client.get('/api/admin/users', params={'pageSize': 1, 'page': 2}).json()['data']
        assert {listing['users'][0]['username'], other_page['users'][0]['username']} == {
            'admin-sample', 'visitor-sample',
        }
        filtered = client.get('/api/admin/users', params={'q': '新游客'}).json()['data']
        assert filtered['total'] == 1
        assert filtered['users'][0]['username'] == 'visitor-sample'
        assert set(filtered['users'][0]) == {'username', 'displayName', 'createdAt'}
        assert client.get('/api/admin/users', params={'q': '%'}).json()['data']['total'] == 0
        assert client.get('/api/admin/users', params={'pageSize': 101}).status_code == 422


def test_auth_cookie_csrf_and_logout(client):
    user = demo(client)
    assert client.get('/api/auth/me').json()['data']['id'] == user['id']
    assert 'HttpOnly' in client.post('/api/auth/demo', json={'persona': 'owner'}).headers.get('set-cookie', '')
    client.headers.pop('X-CSRF-Token', None)
    assert client.post('/api/auth/logout').status_code == 403
    client.headers['X-CSRF-Token'] = client.get('/api/auth/me').json()['data']['csrfToken']
    assert client.post('/api/auth/logout').status_code == 200
    assert client.get('/api/auth/me').status_code == 401


def test_registration_and_bad_password(client):
    response = client.post('/api/auth/register', json={'username': 'traveler123', 'password': 'Travelpass123!', 'displayName': '新游客'})
    assert response.status_code == 200, response.text
    assert client.post('/api/auth/login', json={'username': 'traveler123', 'password': 'wrong-password'}).status_code == 401
    assert client.post('/api/auth/login', json={'username': 'traveler123', 'password': 'Travelpass123!'}).status_code == 200


def test_dashboard_consistent_time_money_and_leg(client):
    trip = own_trip(client)
    response = client.get(f'/api/trips/{trip["id"]}/days/2026-11-13/dashboard')
    assert response.status_code == 200, response.text
    data = response.json()['data']
    assert data['day']['dayNumber'] == 3
    assert data['day']['totalDays'] == 5
    assert data['current']['remainingMinutes'] == 75
    assert data['trip']['role'] == 'OWNER'
    assert data['summary']['paidCents'] >= 18000


def test_two_users_are_isolated(client):
    trip = own_trip(client)
    demo(client, 'other')
    assert client.get(f'/api/trips/{trip["id"]}').status_code == 404
    assert client.get(f'/api/trips/{trip["id"]}/revisions').status_code == 404


def test_dashboard_includes_cached_photos_and_reuses_the_local_file(client, tmp_path, monkeypatch):
    from backend.app.place_photos import PlacePhotos

    trip = own_trip(client)
    stop = trip['days'][2]['stops'][0]
    cache = PlacePhotos(tmp_path / 'place-photos')
    stored = cache._save(trip['city'], stop, {
        'status': 'AVAILABLE', 'label': stop['title'], 'author': 'Photo author',
        'sourceUrl': 'https://commons.wikimedia.org/wiki/File:Building.jpg',
        'license': 'CC BY 2.0', 'licenseUrl': 'https://creativecommons.org/licenses/by/2.0/',
    }, b'cached photo')

    def no_lookup(*_):
        pytest.fail('Rendering a saved photo must not search for a replacement')

    monkeypatch.setattr(PlacePhotos, 'lookup', no_lookup)
    path = f'/api/trips/{trip["id"]}/days/2026-11-13/dashboard'
    photo_path = f'/api/trips/{trip["id"]}/stops/{stop["id"]}/photo/{stored["imageId"]}'
    for _ in range(2):
        dashboard = client.get(path).json()['data']
        assert dashboard['stops'][0]['photo'] == {**stored, 'src': photo_path}
        assert 'photo' not in dashboard['stops'][1]
    image = client.get(photo_path)
    assert image.content == b'cached photo'
    assert image.headers['cache-control'] == 'private, max-age=604800, immutable'
    assert client.get(photo_path, headers={'If-None-Match': image.headers['etag']}).status_code == 304
    demo(client, 'other')
    assert client.get(photo_path, headers={'If-None-Match': image.headers['etag']}).status_code == 404


def test_photo_recheck_repairs_a_bad_file_and_preserves_a_valid_cache_hit(client, tmp_path, monkeypatch):
    from backend.app.place_photos import PlacePhotos

    trip = own_trip(client)
    stop = trip['days'][2]['stops'][0]
    cache = PlacePhotos(tmp_path / 'place-photos')
    photo = cache._save(trip['city'], stop, {'status': 'AVAILABLE'}, b'original file')
    image_id = photo['imageId']
    calls = []

    def search(service, city, stop, _region, _names, *, recheck, try_fallback):
        calls.append(recheck)
        return service._save(city, stop, {'status': 'AVAILABLE'}, b'repaired file')

    monkeypatch.setattr(PlacePhotos, '_search', search)
    path = f'/api/trips/{trip["id"]}/stops/{stop["id"]}/photo'
    query = {'recheck': 'true', 'failedImageId': image_id}
    assert client.get(path, params=query).json()['data']['imageId'] == image_id
    assert calls == []
    cache.image(trip['city'], stop, image_id).write_bytes(b'corrupt file')
    repaired = client.get(path, params=query).json()['data']
    assert repaired['imageId'] != image_id
    assert client.get(repaired['src']).content == b'repaired file'
    assert client.get(path, params=query).json()['data'] == repaired
    assert calls == [True]
    demo(client, 'other')
    assert client.get(path, params=query).status_code == 404


def test_trip_trash_preserves_days_and_hides_deleted_trips_until_restored(client):
    trip = own_trip(client)
    path = f'/api/trips/{trip["id"]}'
    sibling = client.post('/api/trips', json={
        'title': trip['title'], 'city': trip['city'], 'contextMode': 'VISITOR',
        'startDate': '2030-01-01', 'endDate': '2030-01-01',
    }).json()['data']
    removed = client.request('DELETE', path, json={'expectedVersion': trip['version']})
    assert removed.status_code == 200, removed.text
    assert [value['id'] for value in client.get('/api/trips').json()['data']] == [sibling['id']]
    trash = client.get('/api/trips?deleted=true').json()['data']
    assert [value['id'] for value in trash] == [trip['id']]
    assert trash[0]['deletedAt']
    assert client.get(path).status_code == 404
    assert client.get(path + '/days/2026-11-13/dashboard').status_code == 404
    assert client.post(path + '/restore', json={'expectedVersion': trip['version']}).status_code == 409
    restored = client.post(path + '/restore', json={'expectedVersion': trash[0]['version']})
    assert restored.status_code == 200, restored.text
    assert client.get('/api/trips?deleted=true').json()['data'] == []
    current = client.get(path).json()['data']
    assert current['days'] == trip['days']
    assert current['status'] == trip['status']
    assert current['version'] == trip['version'] + 2


def test_trip_trash_is_versioned_and_requires_owner_access(client, app):
    from backend.app.database import Member
    trip = own_trip(client)
    path = f'/api/trips/{trip["id"]}'
    assert client.request('DELETE', path, json={'expectedVersion': trip['version'] + 1}).status_code == 409
    with TestClient(app) as other:
        other_user = demo(other, 'other')
        assert other.request('DELETE', path, json={'expectedVersion': trip['version']}).status_code == 404
        with app.state.db() as db:
            db.add(Member(trip_id=trip['id'], user_id=other_user['id'], role='EDITOR'))
            db.commit()
        assert other.request('DELETE', path, json={'expectedVersion': trip['version']}).status_code == 403
        assert client.request('DELETE', path, json={'expectedVersion': trip['version']}).status_code == 200
        assert trip['id'] not in [row['id'] for row in other.get('/api/trips?deleted=true').json()['data']]
        assert other.post(path + '/restore', json={'expectedVersion': trip['version'] + 1}).status_code == 404


def test_simulate_does_not_mutate_then_apply_and_conflict(client):
    trip = own_trip(client)
    path = f'/api/trips/{trip["id"]}'
    response = client.post(path + '/simulations', json={'date': '2026-11-13', 'expectedVersion': trip['version'], 'scenario': 'DELAY', 'parameters': {'minutes': 30, 'targetStopId': 'silk'}})
    assert response.status_code == 200, response.text
    sim = response.json()['data']
    assert sim['candidates']
    assert client.get(path).json()['data']['version'] == trip['version']
    candidate = sim['candidates'][0]
    payload = {'candidateId': candidate['id'], 'expectedVersion': trip['version'], 'acknowledgedWarnings': [w['code'] for w in candidate['warnings']]}
    applied = client.post(path + f'/simulations/{sim["id"]}/apply', json=payload)
    assert applied.status_code == 200, applied.text
    assert applied.json()['data']['trip']['version'] == trip['version'] + 1
    repeated = client.post(path + f'/simulations/{sim["id"]}/apply', json=payload)
    assert repeated.status_code == 200
    assert repeated.json()['data']['trip']['version'] == trip['version'] + 1
    stale = client.patch(path + '/preferences', json={'expectedVersion': trip['version'], 'restMinutes': 15})
    assert stale.status_code == 409


def test_actual_progress_and_locked_skip(client):
    trip = own_trip(client)
    path = f'/api/trips/{trip["id"]}'
    assert client.post(path + '/stops/performance/skip', json={'expectedVersion': trip['version'], 'note': '跳过'}).status_code == 422
    response = client.post(path + '/stops/silk/complete', json={'expectedVersion': trip['version'], 'note': '提前完成'})
    assert response.status_code == 200, response.text
    updated = response.json()['data']
    day = next(d for d in updated['days'] if d['date'] == '2026-11-13')
    stop = next(s for s in day['stops'] if s['id'] == 'silk')
    assert stop['status'] == 'COMPLETED'
    assert stop['actualStartAt']
    assert stop['actualEndAt']
    assert next(s for s in day['stops'] if s['id'] == 'leifeng')['plannedStartAt'] == '2026-11-13T08:15:00Z'


def test_live_external_data_not_fabricated(client):
    demo(client)
    response = client.post('/api/trips', json={'title': '周末出游', 'city': '杭州', 'contextMode': 'LOCAL', 'startDate': '2026-11-14', 'endDate': '2026-11-14'})
    assert response.status_code == 200, response.text
    trip = response.json()['data']
    conditions = client.get(f'/api/trips/{trip["id"]}/conditions?date=2026-11-14').json()['data']
    assert conditions['weather']['temperatureC'] is None
    assert conditions['weather']['status'] == 'UNAVAILABLE'
    assert conditions['crowd']['value'] is None


def test_ticket_real_file_private_and_invalid_upload(client):
    trip = own_trip(client)
    path = f'/api/trips/{trip["id"]}/stops/performance/ticket'
    assert client.get(path).json()['data'] is None
    assert client.post(path, files={'file': ('fake.png', b'<script>bad</script>', 'image/png')}).status_code == 422
    pdf = b'%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF'
    response = client.post(path, files={'file': ('my-ticket.pdf', pdf, 'application/pdf')})
    assert response.status_code == 200, response.text
    file_url = response.json()['data']['url']
    download = client.get(file_url)
    assert download.status_code == 200
    assert download.content == pdf
    demo(client, 'other')
    assert client.get(file_url).status_code == 404


def test_preferences_and_revisions(client):
    trip = own_trip(client)
    path = f'/api/trips/{trip["id"]}'
    response = client.patch(path + '/preferences', json={'expectedVersion': trip['version'], 'maxWalkMeters': 6000, 'restMinutes': 20})
    assert response.status_code == 200, response.text
    assert response.json()['data']['preferences']['maxWalkMeters'] == 6000
    revisions = client.get(path + '/revisions').json()['data']
    assert revisions[0]['version'] == trip['version'] + 1


def test_csrf_origin_rejects_untrusted_site(client):
    trip = own_trip(client)
    response = client.patch(f'/api/trips/{trip["id"]}/preferences', json={'expectedVersion': trip['version'], 'restMinutes': 10}, headers={'Origin': 'https://evil.example'})
    assert response.status_code == 403


def test_frontend_stop_payload_accepts_user_source_and_preserves_days(client):
    trip = own_trip(client)
    payload = {'expectedVersion': trip['version'], 'date': '2026-11-14', 'stop': {
        'title': '晨间散步', 'kind': 'ATTRACTION', 'plannedStartAt': '2026-11-14T01:00:00Z',
        'plannedEndAt': '2026-11-14T02:00:00Z', 'durationMinutes': 60, 'minDurationMinutes': 15,
        'sourceType': 'USER', 'place': {'name': '用户地点', 'address': '', 'lat': None, 'lon': None,
        'coordSystem': 'GCJ02', 'indoor': False, 'openingWindows': None}}}
    response = client.post(f'/api/trips/{trip["id"]}/stops', json=payload)
    assert response.status_code == 200, response.text
    updated = response.json()['data']
    day = next(d for d in updated['days'] if d['date'] == '2026-11-14')
    stop = day['stops'][0]
    response = client.patch(f'/api/trips/{trip["id"]}/stops/{stop["id"]}', json={
        'expectedVersion': updated['version'], 'changes': {'title': '改名后的散步', 'sourceType': 'USER'}})
    assert response.status_code == 200, response.text
    assert client.get(f'/api/trips/{trip["id"]}').json()['data']['days'][3]['stops'][0]['title'] == '改名后的散步'


def test_two_concurrent_adoptions_only_one_succeeds(client, app):
    trip = own_trip(client)
    path = f'/api/trips/{trip["id"]}'
    simulations = []
    for minutes in (20, 30):
        sim = client.post(path + '/simulations', json={'date': '2026-11-13', 'expectedVersion': trip['version'], 'scenario': 'DELAY', 'parameters': {'minutes': minutes, 'targetStopId': 'silk'}}).json()['data']
        candidate = sim['candidates'][0]
        simulations.append((sim['id'], {'candidateId': candidate['id'], 'expectedVersion': trip['version'], 'acknowledgedWarnings': [w['code'] for w in candidate['warnings']]}))
    def apply_one(value):
        sim_id, body = value
        other = TestClient(app)
        other.cookies.update(client.cookies)
        other.headers.update({'X-CSRF-Token': client.headers['X-CSRF-Token']})
        return other.post(path + f'/simulations/{sim_id}/apply', json=body).status_code
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(apply_one, simulations))
    assert sorted(results) == [200, 409]
    assert client.get(path).json()['data']['version'] == trip['version'] + 1


def test_session_and_data_persist_across_application_restart(client, app, tmp_path):
    trip = own_trip(client)
    new_app = create_app(database_url=str(app.state.engine.url), demo_enabled=True, data_dir=tmp_path, uploads_dir=tmp_path / 'uploads')
    with TestClient(new_app) as restarted:
        restarted.cookies.update(client.cookies)
        assert restarted.get('/api/auth/me').status_code == 200
        data = restarted.get(f'/api/trips/{trip["id"]}').json()['data']
        assert data['version'] == trip['version']
        assert len(data['days']) == 5


def test_distinct_browsers_do_not_share_demo_principal(client, app):
    trip = own_trip(client)
    second = TestClient(app)
    user = demo(second)
    assert second.get(f'/api/trips/{trip["id"]}').status_code == 404


@pytest.mark.parametrize('patch', [{'maxWalkMeters': None}, {'restMinutes': None}, {'travelModes': None}])
def test_required_preferences_reject_explicit_null(client, patch):
    trip = own_trip(client)
    response = client.patch(f'/api/trips/{trip["id"]}/preferences', json={'expectedVersion': trip['version'], **patch})
    assert response.status_code == 422


def test_trip_metadata_rejects_null_and_history_has_metadata(client):
    trip = own_trip(client)
    path = f'/api/trips/{trip["id"]}'
    assert client.patch(path, json={'expectedVersion': trip['version'], 'status': None}).status_code == 422
    revisions = client.get(path + '/revisions').json()['data']
    detail = client.get(path + '/revisions/' + revisions[0]['id']).json()['data']
    assert detail['metadata']['version'] == trip['version']
    assert detail['snapshot']['id'] == trip['id']


def test_invalid_opening_windows_do_not_persist(client):
    trip = own_trip(client)
    response = client.patch(f'/api/trips/{trip["id"]}/stops/leifeng', json={
        'expectedVersion': trip['version'], 'changes': {'place': {'name': '非法窗口', 'openingWindows': [{}]}}})
    assert response.status_code == 422


def test_restore_before_added_activity_hides_added_stop(client):
    trip = own_trip(client)
    path = f'/api/trips/{trip["id"]}'
    old_revision = client.get(path + '/revisions').json()['data'][0]
    payload = {'expectedVersion': trip['version'], 'date': '2026-11-14', 'stop': {
        'title': '可恢复的新增项目', 'plannedStartAt': '2026-11-14T01:00:00Z',
        'plannedEndAt': '2026-11-14T02:00:00Z', 'durationMinutes': 60}}
    added = client.post(path + '/stops', json=payload)
    assert added.status_code == 200, added.text
    restored = client.post(path + '/revisions/' + old_revision['id'] + '/restore', json={'expectedVersion': added.json()['data']['version']})
    assert restored.status_code == 200, restored.text
    fetched = client.get(path).json()['data']
    assert next(d for d in fetched['days'] if d['date'] == '2026-11-14')['stops'] == []


def test_restore_invalidates_old_provider_leg_when_actual_place_differs(client, app):
    import copy
    from sqlalchemy import select
    from backend.app.database import Revision
    trip = own_trip(client)
    path = f'/api/trips/{trip["id"]}'
    with app.state.db() as db:
        revision = db.scalar(select(Revision).where(Revision.trip_id == trip['id']))
        old = copy.deepcopy(revision.snapshot)
        day = next(d for d in old['days'] if d['date'] == '2026-11-13')
        silk = next(s for s in day['stops'] if s['id'] == 'silk')
        silk['place']['lat'] += 0.1
        for leg in day['legs']:
            if 'silk' in (leg['fromStopId'], leg['toStopId']):
                leg['sourceType'] = 'PROVIDER'
        revision.snapshot = old
        revision_id = revision.id
        db.commit()
    response = client.post(path + f'/revisions/{revision_id}/restore', json={'expectedVersion': trip['version']})
    assert response.status_code == 422, response.text
