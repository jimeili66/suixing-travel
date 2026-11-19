from copy import deepcopy
from datetime import datetime, timezone
from importlib import import_module
from pathlib import Path

import pytest

DATE = '2026-11-13'
ROOT = Path(__file__).resolve().parents[1] / 'app'


def modules():
    assert (ROOT / 'planner.py').exists(), 'pure planner implementation is missing'
    assert (ROOT / 'seed.py').exists(), 'demo seed implementation is missing'
    return import_module('backend.app.planner'), import_module('backend.app.seed')


def fixture():
    planner, seed = modules()
    return planner, seed.demo_trip()


def test_seed_has_five_days_real_progress_and_mock_provenance():
    p, trip = fixture()
    assert len(trip['days']) == 5
    assert trip['startDate'] == '2026-11-11'
    day = trip['days'][2]
    assert [s['status'] for s in day['stops']] == ['COMPLETED', 'COMPLETED', 'IN_PROGRESS', 'PLANNED', 'PLANNED']
    assert all(s['sourceType'] == 'MOCK' for s in day['stops'])
    assert all(l['sourceType'] == 'MOCK' for l in day['legs'])
    assert p.validate_trip(trip) == []


def test_dashboard_has_75_minutes_and_consistent_payment_arithmetic():
    p, trip = fixture()
    dashboard = p.build_dashboard(trip, DATE)
    assert dashboard['current']['id'] == 'silk'
    assert dashboard['current']['remainingMinutes'] == 75
    assert dashboard['next']['id'] == 'leifeng'
    assert dashboard['day']['dayNumber'] == 3
    summary = dashboard['summary']
    assert summary['paidCents'] > 0
    assert summary['remainingCostCents'] == max(0, summary['forecastCostCents'] - summary['paidCents'])
    assert dashboard['asOf'] == trip['demoNow']
    assert 'days' not in dashboard['trip']


def test_delay_preserves_history_and_current_actual_start_without_mutating_input():
    p, trip = fixture()
    before = deepcopy(trip)
    result = p.simulate(trip, DATE, 'DELAY', {'minutes': 30})
    assert result['status'] == 'READY'
    candidate = result['candidates'][0]
    assert candidate['feasibility'] == 'FEASIBLE'
    assert candidate['day']['stops'][:2] == trip['days'][2]['stops'][:2]
    current = candidate['day']['stops'][2]
    assert current['actualStartAt'] == trip['days'][2]['stops'][2]['actualStartAt']
    assert current['forecastEndAt'] == '2026-11-13T08:00:00Z'
    show = next(s for s in candidate['day']['stops'] if s['id'] == 'performance')
    assert show['plannedStartAt'] == '2026-11-13T11:30:00Z'
    assert trip == before


def test_severe_delay_is_solved_by_shortening_or_removing_optional_future_stop():
    p, trip = fixture()
    result = p.simulate(trip, DATE, 'DELAY', {'minutes': 90})
    assert result['status'] == 'READY'
    assert all(c['feasibility'] != 'INFEASIBLE' for c in result['candidates'])
    assert any(d['type'] in {'SHORTEN', 'REMOVE'} for c in result['candidates'] for d in c['diff'])
    for c in result['candidates']:
        assert c['day']['stops'][:2] == trip['days'][2]['stops'][:2]
        assert next(s for s in c['day']['stops'] if s['id'] == 'performance')['arrivalDeadline'] == '2026-11-13T11:10:00Z'


def test_impossible_delay_has_no_adoptable_candidates():
    p, trip = fixture()
    result = p.simulate(trip, DATE, 'DELAY', {'minutes': 360})
    assert result['status'] == 'NO_SOLUTION'
    assert result['candidates'] == []
    assert result['conflicts']


def test_queue_is_attached_to_target_and_keeps_show_deadline():
    p, trip = fixture()
    result = p.simulate(trip, DATE, 'QUEUE', {'minutes': 30, 'targetStopId': 'leifeng'})
    assert result['status'] == 'READY'
    assert any(d['stopId'] == 'leifeng' for d in result['candidates'][0]['diff'])
    assert result['normalizedParameters']['targetStopId'] == 'leifeng'


def test_rest_inserts_actual_time_and_distinct_routes():
    p, trip = fixture()
    result = p.simulate(trip, DATE, 'REST', {'minutes': 20})
    assert result['status'] == 'READY'
    candidate = result['candidates'][0]
    rest = next(s for s in candidate['day']['stops'] if s['kind'] == 'REST')
    assert rest['durationMinutes'] == 20
    assert rest['status'] == 'PLANNED'
    assert any(l['toStopId'] == rest['id'] for l in candidate['day']['legs'])
    assert candidate['feasibility'] == 'FEASIBLE'


def test_rain_avoids_optional_outdoor_and_is_explicit_user_report():
    p, trip = fixture()
    result = p.simulate(trip, DATE, 'RAIN', {})
    assert result['status'] == 'READY'
    c = result['candidates'][0]
    assert next(s for s in c['day']['stops'] if s['id'] == 'leifeng')['status'] == 'SKIPPED'
    assert any(w['code'] == 'USER_REPORTED_RAIN' for w in c['warnings'])
    assert any(w['code'] == 'PERFORMANCE_WEATHER_UNCONFIRMED' for w in c['warnings'])
    assert c['feasibility'] == 'CONDITIONAL'


def test_unknown_routes_and_hours_are_conditional_with_null_metrics():
    p, trip = fixture()
    trip['dataMode'] = 'LIVE'
    trip['demoNow'] = None
    for leg in trip['days'][2]['legs']:
        leg['durationMinutes'] = None
        leg['walkingMeters'] = None
        leg['sourceType'] = 'UNKNOWN'
    trip['days'][2]['stops'][3]['place']['openingWindows'] = None
    result = p.simulate(trip, DATE, 'DELAY', {'minutes': 15}, now=datetime(2026, 11, 13, 6, 15, tzinfo=timezone.utc))
    assert result['status'] == 'READY'
    candidate = result['candidates'][0]
    assert candidate['feasibility'] == 'CONDITIONAL'
    assert candidate['metrics']['walkMeters'] is None
    assert candidate['metrics']['finishAt'] is None
    codes = {w['code'] for w in candidate['warnings']}
    assert {'UNKNOWN_ROUTE', 'UNKNOWN_OPENING_HOURS'} <= codes


@pytest.mark.parametrize('text,scenario,minutes', [('延迟30分钟', 'DELAY', 30), ('雷峰塔排队45分钟', 'QUEUE', 45), ('休息20分钟', 'REST', 20), ('下雨了', 'RAIN', None), ('延迟半小时', 'DELAY', 30), ('休息1小时', 'REST', 60)])
def test_custom_parser_understands_explicit_chinese_requests(text, scenario, minutes):
    p, trip = fixture()
    parsed = p.parse_change(text, trip, DATE)
    assert parsed['status'] == 'READY'
    assert parsed['scenario'] == scenario
    assert parsed['mode'] == 'RULE'
    if minutes:
        assert parsed['parameters']['minutes'] == minutes


@pytest.mark.parametrize('text', ['帮我优化一下', '延迟-30分钟', '休息9999分钟', '排队20分钟', '延迟明天'])
def test_ambiguous_or_invalid_custom_requests_need_input(text):
    p, trip = fixture()
    result = p.simulate(trip, DATE, 'CUSTOM', {'text': text})
    assert result['status'] == 'NEEDS_INPUT'
    assert result['candidates'] == []
    assert result['questions']


@pytest.mark.parametrize('scenario,params', [('DELAY', {'minutes': -5}), ('DELAY', {'minutes': 9999}), ('QUEUE', {'minutes': 20, 'targetStopId': 'museum'}), ('QUEUE', {'minutes': 20}), ('REST', {'minutes': True})])
def test_invalid_parameters_never_produce_adoptable_candidates(scenario, params):
    p, trip = fixture()
    result = p.simulate(trip, DATE, scenario, params)
    assert result['status'] == 'NEEDS_INPUT'
    assert not result['candidates']


def test_unknown_new_live_endpoints_do_not_reuse_old_route():
    p, trip = fixture()
    trip['dataMode'] = 'LIVE'
    trip['days'][2]['stops'][3]['place']['indoor'] = False
    result = p.simulate(trip, DATE, 'RAIN', {}, now=datetime(2026, 11, 13, 6, 15, tzinfo=timezone.utc))
    candidate = result['candidates'][0]
    leg = next(l for l in candidate['day']['legs'] if l['fromStopId'] == 'silk' and l['toStopId'] == 'performance')
    assert leg['durationMinutes'] is None
    assert leg['sourceType'] == 'UNKNOWN'
    assert candidate['feasibility'] == 'CONDITIONAL'


def test_actual_ended_and_in_progress_order_validation():
    p, trip = fixture()
    trip['days'][2]['stops'][1]['actualEndAt'] = '2026-11-13T03:00:00Z'
    assert p.validate_trip(trip)


def test_missing_estimates_do_not_become_zero_cost():
    p, trip = fixture()
    trip['days'][2]['stops'][3]['estimatedCostCents'] = None
    summary = p.build_dashboard(trip, DATE)['summary']
    assert summary['hasUnknownCosts']
    assert summary['forecastCostCents'] is None
    assert summary['remainingCostCents'] is None


def test_in_progress_forecast_cannot_pass_known_closing_time():
    p, trip = fixture()
    result = p.simulate(trip, DATE, 'DELAY', {'minutes': 100})
    assert result['status'] == 'NO_SOLUTION'
    assert any(c['code'] == 'CLOSED' for c in result['conflicts'])


def test_repeated_rest_requests_create_unique_stop_ids():
    p, trip = fixture()
    first = p.simulate(trip, DATE, 'REST', {'minutes': 10})
    trip['days'][2] = first['candidates'][0]['day']
    second = p.simulate(trip, DATE, 'REST', {'minutes': 10})
    assert second['status'] == 'READY'
    ids = [s['id'] for s in second['candidates'][0]['day']['stops']]
    assert len(ids) == len(set(ids))


def test_unknown_opening_times_on_current_make_candidate_conditional():
    p, trip = fixture()
    trip['days'][2]['stops'][2]['place']['openingWindows'] = None
    result = p.simulate(trip, DATE, 'DELAY', {'minutes': 10})
    assert result['candidates'][0]['feasibility'] == 'CONDITIONAL'


def test_future_overlap_is_a_validation_error():
    p, trip = fixture()
    trip['days'][2]['stops'][3]['plannedStartAt'] = '2026-11-13T07:00:00Z'
    assert any('重叠' in e['message'] or '路程' in e['message'] for e in p.validate_trip(trip))


def test_skipping_prepaid_stop_keeps_irrecoverable_paid_cost_and_warns():
    p, trip = fixture()
    result = p.simulate(trip, DATE, 'RAIN', {})
    candidate = result['candidates'][0]
    assert candidate['metrics']['forecastCostCents'] >= sum(s['paidCents'] for s in trip['days'][2]['stops'])
    assert any(w['code'] == 'PREPAID_STOP_REMOVED' for w in candidate['warnings'])


@pytest.mark.parametrize('text', ['休息1.5分钟', '延迟30分钟或60分钟', '延迟负30分钟'])
def test_custom_rejects_fractional_or_ambiguous_or_written_negative_minutes(text):
    p, trip = fixture()
    assert p.parse_change(text, trip, DATE)['status'] == 'NEEDS_INPUT'


def test_mock_leg_is_invalidated_when_fixture_coordinates_are_edited():
    p, trip = fixture()
    trip['days'][2]['stops'][3]['place']['lat'] += 1
    result = p.simulate(trip, DATE, 'DELAY', {'minutes': 10})
    leg = next(l for l in result['candidates'][0]['day']['legs'] if l['toStopId'] == 'leifeng')
    assert leg['sourceType'] == 'UNKNOWN'
    assert leg['durationMinutes'] is None


def test_disallowed_travel_mode_is_not_silently_reused():
    p, trip = fixture()
    trip['preferences']['travelModes'] = ['WALK']
    result = p.simulate(trip, DATE, 'DELAY', {'minutes': 10})
    candidate = result['candidates'][0]
    # Historical route facts remain historical; untravelled links need replanning.
    future = [l for l in candidate['day']['legs'] if l['fromStopId'] in {'silk', 'leifeng'}]
    assert all(l['mode'] == 'WALK' for l in future)
    assert candidate['feasibility'] == 'CONDITIONAL'


def test_simulated_day_passes_structural_trip_validation():
    p, trip = fixture()
    for scenario, params in [('DELAY', {'minutes': 30}), ('DELAY', {'minutes': 90}), ('QUEUE', {'minutes': 30, 'targetStopId': 'leifeng'}), ('REST', {'minutes': 20}), ('RAIN', {})]:
        result = p.simulate(trip, DATE, scenario, params)
        for candidate in result['candidates']:
            proposed = deepcopy(trip)
            proposed['days'][2] = candidate['day']
            assert not p.validate_trip(proposed)


def test_unrouted_day_terminal_is_conditional_and_not_counted_as_zero():
    p, trip = fixture()
    trip['days'][2]['endLocation'] = {'name': '酒店', 'lat': 30.3, 'lon': 120.1, 'coordSystem': 'GCJ02'}
    result = p.simulate(trip, DATE, 'DELAY', {'minutes': 10})
    candidate = result['candidates'][0]
    assert candidate['feasibility'] == 'CONDITIONAL'
    assert candidate['metrics']['finishAt'] is None
    assert candidate['metrics']['walkMeters'] is None
    assert any(w['code'] == 'TERMINAL_ROUTE_UNKNOWN' for w in candidate['warnings'])
    assert p.build_dashboard(trip, DATE)['summary']['hasUnknownRoutes']


def test_empty_travel_modes_is_validation_error_and_simulation_needs_input():
    p, trip = fixture()
    trip['preferences']['travelModes'] = []
    assert p.validate_trip(trip)
    assert p.simulate(trip, DATE, 'DELAY', {'minutes': 10})['status'] == 'NEEDS_INPUT'


def test_restoration_accepts_unchanged_valid_seed_and_mutates_neither_document():
    p, current = fixture()
    assert hasattr(p, 'validate_restoration'), 'strict restoration validator is missing'
    proposed = deepcopy(current)
    before_current, before_proposed = deepcopy(current), deepcopy(proposed)
    assert p.validate_restoration(current, proposed) == []
    assert current == before_current
    assert proposed == before_proposed


def test_restoration_uses_current_actual_forecast_instead_of_old_plan():
    p, current = fixture()
    current['days'][2]['stops'][2]['forecastEndAt'] = '2026-11-13T08:10:00Z'
    proposed = deepcopy(current)
    assert hasattr(p, 'validate_restoration'), 'strict restoration validator is missing'
    errors = p.validate_restoration(current, proposed)
    assert any(e['code'] == 'RESTORE_UNREACHABLE' for e in errors)
    assert proposed['days'][2]['stops'][3]['plannedStartAt'] == '2026-11-13T08:15:00Z'


def test_restoration_uses_completed_actual_end_instead_of_planned_end():
    p, current = fixture()
    stop = current['days'][2]['stops'][2]
    stop.update(status='COMPLETED', actualEndAt='2026-11-13T08:10:00Z', forecastEndAt=None)
    assert hasattr(p, 'validate_restoration'), 'strict restoration validator is missing'
    assert any(e['code'] == 'RESTORE_UNREACHABLE' for e in p.validate_restoration(current, deepcopy(current)))


@pytest.mark.parametrize('change,code', [('route', 'RESTORE_UNKNOWN_ROUTE'), ('hours', 'RESTORE_UNKNOWN_OPENING_HOURS'), ('terminal', 'TERMINAL_ROUTE_UNKNOWN')])
def test_restoration_rejects_unacknowledged_unknown_future_information(change, code):
    p, current = fixture()
    proposed = deepcopy(current)
    if change == 'route':
        proposed['days'][2]['legs'] = [l for l in proposed['days'][2]['legs'] if l['fromStopId'] != 'silk']
    elif change == 'hours':
        proposed['days'][2]['stops'][3]['place']['openingWindows'] = None
    else:
        proposed['days'][2]['endLocation'] = {'name': '酒店', 'lat': 30.3, 'lon': 120.1, 'coordSystem': 'GCJ02'}
    assert hasattr(p, 'validate_restoration'), 'strict restoration validator is missing'
    assert any(e['code'] == code for e in p.validate_restoration(current, proposed))


def test_restoration_does_not_regenerate_even_known_mock_fixture_routes():
    p, current = fixture()
    proposed = deepcopy(current)
    proposed['days'][2]['stops'][3]['status'] = 'SKIPPED'
    proposed['days'][2]['legs'] = [l for l in proposed['days'][2]['legs'] if l['fromStopId'] != 'leifeng' and l['toStopId'] != 'leifeng']
    assert hasattr(p, 'validate_restoration'), 'strict restoration validator is missing'
    assert any(e['code'] == 'RESTORE_UNKNOWN_ROUTE' for e in p.validate_restoration(current, proposed))


@pytest.mark.parametrize('field,value', [('actualStartAt', '2026-11-13T05:40:00Z'), ('forecastEndAt', '2026-11-13T06:30:00Z'), ('order', 9), ('status', 'SKIPPED')])
def test_restoration_rejects_changes_to_current_history(field, value):
    p, current = fixture()
    proposed = deepcopy(current)
    proposed['days'][2]['stops'][2][field] = value
    assert hasattr(p, 'validate_restoration'), 'strict restoration validator is missing'
    assert any(e['code'] == 'IMMUTABLE_HISTORY' for e in p.validate_restoration(current, proposed))


def test_restoration_cannot_drop_actual_history():
    p, current = fixture()
    proposed = deepcopy(current)
    proposed['days'][2]['stops'] = proposed['days'][2]['stops'][1:]
    assert hasattr(p, 'validate_restoration'), 'strict restoration validator is missing'
    assert any(e['code'] == 'IMMUTABLE_HISTORY' for e in p.validate_restoration(current, proposed))


def test_restoration_checks_live_now_and_ignores_empty_past_days():
    p, current = fixture()
    current['dataMode'] = 'LIVE'
    current['demoNow'] = None
    assert hasattr(p, 'validate_restoration'), 'strict restoration validator is missing'
    now = datetime(2026, 11, 13, 9, 0, tzinfo=timezone.utc)
    errors = p.validate_restoration(current, deepcopy(current), now=now)
    assert any(e['code'] in {'RESTORE_IN_PAST', 'RESTORE_UNREACHABLE'} for e in errors)
    assert all('2026-11-11' not in e.get('field', '') and '2026-11-12' not in e.get('field', '') for e in errors)


def test_restoration_rejects_known_closed_future_and_does_not_wait_for_opening():
    p, current = fixture()
    proposed = deepcopy(current)
    proposed['days'][2]['stops'][3]['place']['openingWindows'] = [{'startAt': '2026-11-13T08:30:00Z', 'endAt': '2026-11-13T10:30:00Z'}]
    assert hasattr(p, 'validate_restoration'), 'strict restoration validator is missing'
    assert any(e['code'] == 'RESTORE_CLOSED' for e in p.validate_restoration(current, proposed))
    assert proposed['days'][2]['stops'][3]['plannedStartAt'] == '2026-11-13T08:15:00Z'


def test_restoration_rejects_unvalidated_live_route_numbers():
    p, current = fixture()
    current['dataMode'] = 'LIVE'
    proposed = deepcopy(current)
    proposed['days'][2]['legs'][2]['sourceType'] = 'UNKNOWN'
    assert hasattr(p, 'validate_restoration'), 'strict restoration validator is missing'
    errors = p.validate_restoration(current, proposed, now=datetime(2026, 11, 13, 6, 15, tzinfo=timezone.utc))
    assert any(e['code'] == 'RESTORE_UNKNOWN_ROUTE' for e in errors)


def test_restoration_daily_walk_limit_includes_already_walked_legs():
    p, current = fixture()
    proposed = deepcopy(current)
    proposed['preferences']['maxWalkMeters'] = 1500
    # Future legs total1200m; completed/current incoming legs add1000m.
    assert sum(l['walkingMeters'] for l in proposed['days'][2]['legs'][2:]) <= 1500
    errors = p.validate_restoration(current, proposed)
    assert any(e['code'] == 'RESTORE_WALK_LIMIT' for e in errors)


def test_restoration_unknown_historical_walking_cannot_prove_daily_limit():
    p, current = fixture()
    proposed = deepcopy(current)
    proposed['days'][2]['legs'][0]['walkingMeters'] = None
    errors = p.validate_restoration(current, proposed)
    assert any(e['code'] == 'RESTORE_UNKNOWN_ROUTE' and '步行' in e['message'] for e in errors)


def test_restoration_daily_walking_counts_each_relevant_endpoint_pair_once():
    p, current = fixture()
    proposed = deepcopy(current)
    proposed['preferences']['maxWalkMeters'] = 2200
    historical = deepcopy(proposed['days'][2]['legs'][0])
    historical['id'] = 'duplicate-historical-fact'
    proposed['days'][2]['legs'].append(historical)
    unrelated = deepcopy(historical)
    unrelated.update(id='unrelated-not-adjacent', fromStopId='museum', toStopId='performance', walkingMeters=99999)
    proposed['days'][2]['legs'].append(unrelated)
    assert p.validate_restoration(current, proposed) == []
