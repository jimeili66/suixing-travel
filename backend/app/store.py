from __future__ import annotations

import copy
from fastapi import HTTPException
from sqlalchemy import select, update

from .database import Trip, Member, Revision, Simulation, Day, Stop, Leg, read_trip, store_document, ident, utcnow


def fail(status, message, code=None):
    raise HTTPException(status_code=status, detail={'code': code or str(status), 'message': message})


def access(db, trip_id, user, roles=None, *, include_deleted=False):
    row = db.get(Trip, trip_id)
    member = db.scalar(select(Member).where(Member.trip_id == trip_id, Member.user_id == user.id))
    if not row or not member or (row.data.get('deletedAt') and not (include_deleted and row.owner_id == user.id)):
        fail(404, '行程不存在或无权访问')
    if roles and member.role not in roles:
        fail(403, '当前身份没有此操作权限')
    return row, member.role


def set_trip_deleted(db, trip_id, user, expected, deleted):
    row, _ = access(db, trip_id, user, ['OWNER'], include_deleted=True)
    if row.owner_id != user.id:
        fail(403, '只有行程所有者可以删除或恢复行程')
    if row.version != expected:
        fail(409, '行程版本已经变化，请刷新后重试', 'VERSION_CONFLICT')
    value = read_trip(db, row)
    if bool(value.get('deletedAt')) == deleted:
        fail(409, '行程已在回收站' if deleted else '行程已恢复，请刷新列表', 'TRIP_STATE_CHANGED')
    value.update(version=expected + 1, displayLabel=f'v{expected + 1}')
    value.pop('deletedAt', None)
    data = {k: v for k, v in value.items() if k != 'days'}
    if deleted:
        data['deletedAt'] = utcnow()
    result = db.execute(update(Trip).where(Trip.id == trip_id, Trip.version == expected)
                        .values(version=expected + 1, data=data).execution_options(synchronize_session=False))
    if result.rowcount != 1:
        db.rollback()
        fail(409, '行程版本已经变化，请刷新后重新操作', 'VERSION_CONFLICT')
    db.add(Revision(trip_id=trip_id, version=value['version'], label=value['displayLabel'],
                    actor=user.display_name, reason='移入回收站' if deleted else '恢复已删除行程',
                    changes=[], snapshot=value))
    db.execute(update(Simulation).where(Simulation.trip_id == trip_id, Simulation.state == 'READY').values(state='STALE'))
    db.commit()
    return {'id': trip_id, 'version': value['version'], 'deletedAt': data.get('deletedAt')}


def document(db, row, role='OWNER'):
    value = read_trip(db, row)
    value['role'] = role
    return value


def new_trip(db, user, value, reason='创建行程'):
    value = copy.deepcopy(value)
    # Seed IDs are semantic within a demo. Prefix by unique trip to isolate users,
    # but API presents logical stop IDs in per-trip URLs via the explicit public ID.
    row = Trip(id=value['id'], owner_id=user.id, version=value['version'], data={})
    db.add(row)
    db.flush()
    db.add(Member(trip_id=row.id, user_id=user.id, role='OWNER'))
    store_scoped(db, row, value)
    db.add(Revision(trip_id=row.id, version=row.version, label=value['displayLabel'], actor=user.display_name,
                    reason=reason, changes=[], snapshot=value))
    db.commit()
    return row


def store_scoped(db, row, value):
    # Database IDs are globally unique; domain IDs intentionally remain local to
    # each itinerary so copied templates and stable frontend data-stop-id work.
    scoped = copy.deepcopy(value)
    prefix = row.id + ':'
    for day in scoped['days']:
        day['id'] = prefix + day['id']
        for stop in day['stops']:
            stop['id'] = prefix + stop['id']
        for leg in day['legs']:
            leg['id'] = prefix + leg['id']
    store_document(db, row, scoped)
    # Store payload logical IDs rather than database PKs.
    row.data = {k: copy.deepcopy(v) for k, v in value.items() if k not in ('days', 'role')}
    for logical_day in value['days']:
        day_row = db.get(Day, prefix + logical_day['id'])
        day_row.data = {k: copy.deepcopy(v) for k, v in logical_day.items() if k not in ('stops', 'legs')}
        for stop in logical_day['stops']:
            db.flush()
            db.get(Stop, prefix + stop['id']).data = copy.deepcopy(stop)
        for leg in logical_day['legs']:
            db.flush()
            db.get(Leg, prefix + leg['id']).data = copy.deepcopy(leg)


def read_scoped(db, row, role='OWNER'):
    value = document(db, row, role)
    for day in value['days']:
        prefix = row.id + ':'
        if day['id'].startswith(prefix):
            day['id'] = day['id'][len(prefix):]
    return value


def save_trip(db, row, value, expected, user, reason, changes=None):
    if value.get('status') == 'ARCHIVED' and reason not in ('修改行程', '归档行程'):
        fail(422, '已归档行程只能查看')
    new_version = expected + 1
    result = db.execute(update(Trip).where(Trip.id == row.id, Trip.version == expected).values(version=new_version).execution_options(synchronize_session=False))
    if result.rowcount != 1:
        db.rollback()
        fail(409, '行程版本已经变化，请刷新后重新操作', 'VERSION_CONFLICT')
    row.version = new_version
    value = copy.deepcopy(value)
    value.update(version=new_version, displayLabel=f'v{new_version}')
    value.pop('role', None)
    store_scoped(db, row, value)
    revision = Revision(trip_id=row.id, version=new_version, label=value['displayLabel'], actor=user.display_name,
                        reason=reason, changes=changes or [], snapshot=copy.deepcopy(value))
    db.add(revision)
    db.execute(update(Simulation).where(Simulation.trip_id == row.id, Simulation.state == 'READY').values(state='STALE'))
    db.flush()
    return value, revision


def find_stop(trip, stop_id):
    for day in trip['days']:
        for stop in day['stops']:
            if stop['id'] == stop_id:
                return day, stop
    fail(404, '活动不存在')
