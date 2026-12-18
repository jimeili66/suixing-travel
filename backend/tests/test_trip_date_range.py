from __future__ import annotations

from fastapi.testclient import TestClient

from backend.app.application import create_app


def test_patch_trip_date_range_extends_shifts_and_validates(tmp_path):
    app = create_app(database_url=f'sqlite:///{tmp_path / "date_range.sqlite3"}', uploads_dir=str(tmp_path / 'uploads'), demo_enabled=True)
    with TestClient(app) as client:
        res = client.post('/api/auth/demo', json={})
        assert res.status_code == 200
        client.headers.update({'X-CSRF-Token': res.json()['data']['csrfToken']})
        created = client.post('/api/trips', json={
            'title': '深圳行', 'city': '深圳', 'contextMode': 'VISITOR',
            'startDate': '2026-12-15', 'endDate': '2026-12-15',
        })
        assert created.status_code == 200
        trip = created.json()['data']
        assert len(trip['days']) == 1

        # Add a stop on Day 1
        added = client.post(f"/api/trips/{trip['id']}/stops", json={
            'expectedVersion': trip['version'],
            'date': '2026-12-15',
            'stop': {
                'title': '深圳湾公园', 'kind': 'ATTRACTION',
                'plannedStartAt': '2026-12-15T09:30:00+08:00',
                'plannedEndAt': '2026-12-15T11:30:00+08:00',
                'durationMinutes': 120, 'minDurationMinutes': 15,
                'place': {'name': '深圳湾公园', 'address': '深圳市南山区滨海大道'},
            },
        })
        assert added.status_code == 200
        v2 = added.json()['data']['version']

        # Reject startDate > endDate with Chinese message
        bad = client.patch(f"/api/trips/{trip['id']}/date-range", json={
            'expectedVersion': v2, 'startDate': '2026-12-18', 'endDate': '2026-12-16',
        })
        assert bad.status_code == 422
        assert '出发日期晚于结束日期' in str(bad.json())

        # Shift +2 days and extend from 1 day to 3 days
        extended = client.patch(f"/api/trips/{trip['id']}/date-range", json={
            'expectedVersion': v2, 'startDate': '2026-12-17', 'endDate': '2026-12-19',
        })
        assert extended.status_code == 200
        data = extended.json()['data']
        assert data['startDate'] == '2026-12-17'
        assert data['endDate'] == '2026-12-19'
        assert [d['date'] for d in data['days']] == ['2026-12-17', '2026-12-18', '2026-12-19']
        # Day 1 stop shifted cleanly from 12-15 to 12-17 (09:30+08:00 -> 01:30Z)
        stop = data['days'][0]['stops'][0]
        assert stop['plannedStartAt'].startswith('2026-12-17T01:30:00')
        assert len(data['days'][1]['stops']) == 0
        assert len(data['days'][2]['stops']) == 0

        # Shorten from 3 days to 2 days
        shortened = client.patch(f"/api/trips/{trip['id']}/date-range", json={
            'expectedVersion': data['version'], 'startDate': '2026-12-17', 'endDate': '2026-12-18',
        })
        assert shortened.status_code == 200
        assert [d['date'] for d in shortened.json()['data']['days']] == ['2026-12-17', '2026-12-18']
