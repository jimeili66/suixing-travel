from __future__ import annotations

import copy
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from sqlalchemy import JSON, ForeignKey, Integer, String, UniqueConstraint, create_engine, event, select, update
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker


ROOT = Path(__file__).resolve().parents[2]


def ident():
    return str(uuid4())


def utcnow():
    return datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = 'users'
    id: Mapped[str] = mapped_column(String, primary_key=True, default=ident)
    username: Mapped[str] = mapped_column(String(60), unique=True, index=True)
    display_name: Mapped[str] = mapped_column(String(60))
    password_hash: Mapped[str] = mapped_column(String)
    preferences: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[str] = mapped_column(String, default=utcnow)


class LoginSession(Base):
    __tablename__ = 'sessions'
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey('users.id', ondelete='CASCADE'), index=True)
    csrf: Mapped[str] = mapped_column(String)
    expires_at: Mapped[str] = mapped_column(String, index=True)


class Trip(Base):
    __tablename__ = 'trips'
    id: Mapped[str] = mapped_column(String, primary_key=True)
    owner_id: Mapped[str] = mapped_column(ForeignKey('users.id'), index=True)
    version: Mapped[int] = mapped_column(Integer)
    data: Mapped[dict] = mapped_column(JSON)


class Member(Base):
    __tablename__ = 'trip_members'
    __table_args__ = (UniqueConstraint('trip_id', 'user_id'),)
    id: Mapped[str] = mapped_column(String, primary_key=True, default=ident)
    trip_id: Mapped[str] = mapped_column(ForeignKey('trips.id', ondelete='CASCADE'), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey('users.id', ondelete='CASCADE'), index=True)
    role: Mapped[str] = mapped_column(String(12))


class Day(Base):
    __tablename__ = 'trip_days'
    __table_args__ = (UniqueConstraint('trip_id', 'date'),)
    id: Mapped[str] = mapped_column(String, primary_key=True)
    trip_id: Mapped[str] = mapped_column(ForeignKey('trips.id', ondelete='CASCADE'), index=True)
    date: Mapped[str] = mapped_column(String(10))
    data: Mapped[dict] = mapped_column(JSON)


class Stop(Base):
    __tablename__ = 'stops'
    id: Mapped[str] = mapped_column(String, primary_key=True)
    day_id: Mapped[str] = mapped_column(ForeignKey('trip_days.id', ondelete='CASCADE'), index=True)
    position: Mapped[int] = mapped_column(Integer)
    data: Mapped[dict] = mapped_column(JSON)


class Leg(Base):
    __tablename__ = 'travel_legs'
    id: Mapped[str] = mapped_column(String, primary_key=True)
    day_id: Mapped[str] = mapped_column(ForeignKey('trip_days.id', ondelete='CASCADE'), index=True)
    data: Mapped[dict] = mapped_column(JSON)


class Simulation(Base):
    __tablename__ = 'simulations'
    id: Mapped[str] = mapped_column(String, primary_key=True, default=ident)
    trip_id: Mapped[str] = mapped_column(ForeignKey('trips.id', ondelete='CASCADE'), index=True)
    actor_id: Mapped[str] = mapped_column(ForeignKey('users.id'))
    base_version: Mapped[int] = mapped_column(Integer)
    state: Mapped[str] = mapped_column(String, default='READY')
    adopted_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    adopted_candidate_id: Mapped[str | None] = mapped_column(String, nullable=True)
    data: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[str] = mapped_column(String, default=utcnow)


class ChangeEvent(Base):
    __tablename__ = 'change_events'
    id: Mapped[str] = mapped_column(String, primary_key=True, default=ident)
    trip_id: Mapped[str] = mapped_column(ForeignKey('trips.id', ondelete='CASCADE'), index=True)
    actor_id: Mapped[str] = mapped_column(ForeignKey('users.id'))
    data: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[str] = mapped_column(String, default=utcnow)


class Revision(Base):
    __tablename__ = 'trip_revisions'
    __table_args__ = (UniqueConstraint('trip_id', 'version'),)
    id: Mapped[str] = mapped_column(String, primary_key=True, default=ident)
    trip_id: Mapped[str] = mapped_column(ForeignKey('trips.id', ondelete='CASCADE'), index=True)
    version: Mapped[int] = mapped_column(Integer)
    label: Mapped[str] = mapped_column(String)
    actor: Mapped[str] = mapped_column(String)
    reason: Mapped[str] = mapped_column(String)
    changes: Mapped[list] = mapped_column(JSON, default=list)
    snapshot: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[str] = mapped_column(String, default=utcnow)


class TicketAsset(Base):
    __tablename__ = 'ticket_assets'
    id: Mapped[str] = mapped_column(String, primary_key=True, default=ident)
    trip_id: Mapped[str] = mapped_column(ForeignKey('trips.id', ondelete='CASCADE'), index=True)
    stop_id: Mapped[str] = mapped_column(ForeignKey('stops.id', ondelete='CASCADE'), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey('users.id'))
    name: Mapped[str] = mapped_column(String)
    storage_name: Mapped[str] = mapped_column(String, unique=True)
    content_type: Mapped[str] = mapped_column(String)
    size: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[str] = mapped_column(String, default=utcnow)


def make_database(url: str):
    engine = create_engine(url, connect_args={'check_same_thread': False, 'timeout': 20} if url.startswith('sqlite') else {}, pool_pre_ping=True)
    if url.startswith('sqlite'):
        @event.listens_for(engine, 'connect')
        def sqlite_config(connection, _):
            connection.execute('PRAGMA foreign_keys=ON')
            connection.execute('PRAGMA busy_timeout=20000')
            connection.execute('PRAGMA journal_mode=WAL')
    return engine, sessionmaker(bind=engine, expire_on_commit=False)


def migrate(engine):
    from alembic import command
    from alembic.config import Config
    config = Config(str(ROOT / 'alembic.ini'))
    config.set_main_option('script_location', str(ROOT / 'backend' / 'alembic').replace('%', '%%'))
    with engine.begin() as connection:
        config.attributes['connection'] = connection
        command.upgrade(config, 'head')


def read_trip(db: Session, row: Trip) -> dict:
    result = copy.deepcopy(row.data)
    result.update(id=row.id, version=row.version)
    result['days'] = []
    for day in db.scalars(select(Day).where(Day.trip_id == row.id).order_by(Day.date)):
        value = copy.deepcopy(day.data)
        value.update(id=day.id, date=day.date)
        value['stops'] = [copy.deepcopy(s.data) for s in db.scalars(select(Stop).where(Stop.day_id == day.id).order_by(Stop.position)) if not s.data.get('_archived', False)]
        value['legs'] = [copy.deepcopy(l.data) for l in db.scalars(select(Leg).where(Leg.day_id == day.id))]
        result['days'].append(value)
    return result


def store_document(db: Session, row: Trip, document: dict):
    row.data = {k: copy.deepcopy(v) for k, v in document.items() if k not in ('days', 'role')}
    for d in document['days']:
        day = db.get(Day, d['id'])
        if not day:
            day = Day(id=d['id'], trip_id=row.id, date=d['date'], data={})
            db.add(day)
            db.flush()
        day.data = {k: copy.deepcopy(v) for k, v in d.items() if k not in ('stops', 'legs')}
        incoming_stops = {s['id'] for s in d['stops']}
        for previous in db.scalars(select(Stop).where(Stop.day_id == day.id)):
            if previous.id not in incoming_stops:
                previous.data = {**previous.data, '_archived': True}
        for s in d['stops']:
            stop = db.get(Stop, s['id'])
            if not stop:
                stop = Stop(id=s['id'], day_id=day.id, position=s['order'], data=s)
                db.add(stop)
            else:
                stop.position, stop.data = s['order'], copy.deepcopy(s)
        incoming = {leg['id'] for leg in d['legs']}
        for leg in db.scalars(select(Leg).where(Leg.day_id == day.id)):
            if leg.id not in incoming:
                db.delete(leg)
        for l in d['legs']:
            leg = db.get(Leg, l['id'])
            if not leg:
                db.add(Leg(id=l['id'], day_id=day.id, data=copy.deepcopy(l)))
            else:
                leg.data = copy.deepcopy(l)


def revision_view(revision: Revision):
    return {'id': revision.id, 'version': revision.version, 'displayLabel': revision.label, 'reason': revision.reason,
            'actor': revision.actor, 'createdAt': revision.created_at, 'changes': revision.changes}

class TripOrganizer(Base):
    __tablename__ = 'trip_organizers'
    trip_id: Mapped[str] = mapped_column(ForeignKey('trips.id', ondelete='CASCADE'), primary_key=True)
    version: Mapped[int] = mapped_column(Integer)
    data: Mapped[dict] = mapped_column(JSON)
