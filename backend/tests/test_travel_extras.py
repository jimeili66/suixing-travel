from __future__ import annotations

import json
from fastapi.testclient import TestClient
import httpx

from backend.app.application import create_app
from backend.app import travel_extras


def test_import_guide_packing_list_and_nearby_food_endpoints(tmp_path, monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'sk-test-extras')
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY', 'amap-test-key')

    def fake_parse(trip, raw_text):
        return {
            'summary': '已解析 2 个深圳景点',
            'totalStops': 2,
            'days': [{
                'dayIndex': 1, 'date': trip['days'][0]['date'],
                'stops': [
                    {'title': '深圳湾公园', 'placeName': '深圳湾公园', 'address': '深圳市南山区滨海大道', 'kind': 'ATTRACTION', 'indoor': False, 'visitMinutes': 90, 'notes': '看海散步'},
                    {'title': '海上世界', 'placeName': '海上世界', 'address': '深圳市南山区望海路', 'kind': 'MEAL', 'indoor': True, 'visitMinutes': 60, 'notes': '晚餐打卡'},
                ],
            }],
        }

    def fake_packing(trip, weather=None):
        return {
            'summary': '深圳 2 天晴朗行前清单',
            'categories': [{'name': '证件', 'items': ['身份证']}, {'name': '防护', 'items': ['防晒霜', '晴雨伞']}],
        }

    def fake_nearby(city, place_name, *, lon=None, lat=None, radius=1500):
        return {
            'placeName': place_name, 'city': city, 'radiusMeters': radius,
            'items': [
                {'name': '蘩楼(蛇口店)', 'address': '南山区望海路88号', 'cuisine': '粤菜早茶', 'distanceMeters': 320, 'rating': '4.8', 'avgCost': '98', 'lon': 113.916, 'lat': 22.485},
            ],
        }

    monkeypatch.setattr(travel_extras, 'parse_guide_text', fake_parse)
    monkeypatch.setattr(travel_extras, 'generate_packing_list', fake_packing)
    monkeypatch.setattr(travel_extras, 'search_nearby_food', fake_nearby)

    app = create_app(database_url=f'sqlite:///{tmp_path / "extras.sqlite3"}', uploads_dir=str(tmp_path / 'uploads'), demo_enabled=True)
    with TestClient(app) as client:
        res = client.post('/api/auth/demo', json={})
        assert res.status_code == 200
        client.headers.update({'X-CSRF-Token': res.json()['data']['csrfToken']})

        trip = client.post('/api/trips', json={
            'title': '深圳周末游', 'city': '深圳', 'contextMode': 'VISITOR',
            'startDate': '2026-12-16', 'endDate': '2026-12-17',
        }).json()['data']

        # 1. Parse pasted guide text
        parsed = client.post(f"/api/trips/{trip['id']}/import-guide", json={'text': '第一天上午去深圳湾公园，晚上去海上世界吃晚饭'})
        assert parsed.status_code == 200
        pdata = parsed.json()['data']
        assert pdata['totalStops'] == 2

        # 2. Apply parsed guide into trip
        applied = client.post(f"/api/trips/{trip['id']}/import-guide/apply", json={
            'expectedVersion': trip['version'], 'mode': 'append', 'days': pdata['days'],
        })
        assert applied.status_code == 200
        updated = applied.json()['data']
        assert len(updated['days'][0]['stops']) == 2
        first_stop_id = updated['days'][0]['stops'][0]['id']

        # 3. Generate packing list
        pack = client.post(f"/api/trips/{trip['id']}/packing-list/generate", json={'date': '2026-12-16'})
        assert pack.status_code == 200
        assert len(pack.json()['data']['categories']) == 2

        # 4. Search nearby food around Stop 1
        food = client.get(f"/api/trips/{trip['id']}/stops/{first_stop_id}/nearby-food")
        assert food.status_code == 200
        items = food.json()['data']['items']
        assert len(items) == 1 and items[0]['name'] == '蘩楼(蛇口店)'
