from datetime import date, datetime
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid')


class Credentials(Strict):
    username: str = Field(min_length=3, max_length=40, pattern=r'^[a-zA-Z0-9_\-]+$')
    password: str = Field(min_length=8, max_length=128)


class Registration(Credentials):
    displayName: str = Field(min_length=1, max_length=40)


class DemoLogin(Strict):
    persona: Literal['owner', 'other'] = 'owner'


class Versioned(Strict):
    expectedVersion: int = Field(ge=1)


class AIGenerationRequest(Versioned):
    refresh: bool = False
    supersede: bool = False


class RescheduleRequest(Versioned):
    departureAt: datetime
    dailyEndTime: str = Field(pattern=r'^(?:[01]\d|2[0-3]):[0-5]\d$')

    @field_validator('departureAt')
    @classmethod
    def aware_departure(cls,value):
        if value.tzinfo is None or value.utcoffset() is None:raise ValueError('出发时间必须包含时区')
        return value


class Preferences(Strict):
    maxWalkMeters: int | None = Field(default=None, ge=0, le=100000)
    budgetCents: int | None = Field(default=None, ge=0, le=100000000)
    pace: Literal['RELAXED', 'NORMAL', 'COMPACT'] | None = None
    travelModes: list[Literal['WALK', 'TRANSIT', 'DRIVE']] | None = Field(default=None, min_length=1, max_length=3)
    restMinutes: int | None = Field(default=None, ge=0, le=240)
    arrivalBufferMinutes: int | None = Field(default=None, ge=0, le=180)

    @model_validator(mode='after')
    def no_null_required_preferences(self):
        for key in ('maxWalkMeters', 'pace', 'travelModes', 'restMinutes', 'arrivalBufferMinutes'):
            if key in self.model_fields_set and getattr(self, key) is None:
                raise ValueError(f'{key}不能设为空')
        return self


class VersionedPreferences(Preferences):
    expectedVersion: int = Field(ge=1)


class NewTrip(Strict):
    title: str = Field(min_length=1, max_length=100)
    city: str = Field(min_length=1, max_length=40)
    adcode: str = Field(default='', max_length=10)
    contextMode: Literal['LOCAL', 'VISITOR'] = 'VISITOR'
    startDate: date
    endDate: date
    preferences: Preferences | None = None

    @model_validator(mode='after')
    def valid_range(self):
        if self.startDate > self.endDate:
            raise ValueError('出发日期晚于结束日期')
        if (self.endDate - self.startDate).days >= 14:
            raise ValueError('行程日期应为连续1至14天')
        return self


class TripPatch(Versioned):
    title: str | None = Field(default=None, min_length=1, max_length=100)
    contextMode: Literal['LOCAL', 'VISITOR'] | None = None
    status: Literal['ACTIVE', 'DRAFT', 'COMPLETED', 'ARCHIVED'] | None = None

    @model_validator(mode='after')
    def no_null_metadata(self):
        for key in ('title', 'contextMode', 'status'):
            if key in self.model_fields_set and getattr(self, key) is None:
                raise ValueError(f'{key}不能设为空')
        return self


class TripDateRange(Versioned):
    startDate: date
    endDate: date

    @model_validator(mode='after')
    def valid_range(self):
        if self.startDate > self.endDate:
            raise ValueError('出发日期晚于结束日期')
        if (self.endDate - self.startDate).days >= 14:
            raise ValueError('行程日期应为连续1至14天')
        return self


class Action(Versioned):
    note: str = Field(default='', max_length=1000)
    confirmEndCurrent: bool = False


class ParseRequest(Strict):
    date: date
    text: str = Field(min_length=1, max_length=2000)


class AssistantMessage(Strict):
    role: Literal['user', 'assistant']
    content: str = Field(min_length=1, max_length=2000)


class AssistantRequest(Strict):
    date: date
    text: str = Field(min_length=1, max_length=2000)
    history: list[AssistantMessage] = Field(default_factory=list, max_length=20)


class GuideImportParseRequest(Strict):
    text: str = Field(min_length=6, max_length=8000)


class GuideImportApplyRequest(Versioned):
    mode: Literal['append', 'replace'] = 'append'
    days: list[dict] = Field(min_length=1, max_length=14)


class PackingListRequest(Strict):
    date: str | None = Field(default=None, max_length=20)


class SimulationRequest(Versioned):
    date: date
    scenario: Literal['DELAY', 'RAIN', 'QUEUE', 'REST', 'CUSTOM']
    parameters: dict = Field(default_factory=dict)

    @field_validator('parameters')
    @classmethod
    def short_parameters(cls, value):
        import json
        if len(json.dumps(value, ensure_ascii=False)) > 5000:
            raise ValueError('推演参数过长')
        return value


class AdoptRequest(Versioned):
    candidateId: str = Field(min_length=1, max_length=100)
    acknowledgedWarnings: list[str] = Field(default_factory=list, max_length=30)


class OpeningWindow(Strict):
    startAt: datetime
    endAt: datetime

    @model_validator(mode='after')
    def valid_window(self):
        if self.startAt.tzinfo is None or self.endAt.tzinfo is None or self.endAt <= self.startAt:
            raise ValueError('开放时间窗口必须带时区且结束晚于开始')
        return self


class PlaceInput(Strict):
    id: str | None = None
    name: str = Field(min_length=1, max_length=100)
    address: str = Field(default='', max_length=200)
    lat: float | None = Field(default=None, ge=-90, le=90)
    lon: float | None = Field(default=None, ge=-180, le=180)
    coordSystem: Literal['GCJ02', 'WGS84', 'BD09'] = 'GCJ02'
    indoor: bool | None = None
    openingWindows: list[OpeningWindow] | None = Field(default=None, max_length=30)

    @model_validator(mode='after')
    def coordinate_pair(self):
        if (self.lat is None) != (self.lon is None):
            raise ValueError('经纬度必须成对填写')
        return self


class StopInput(Strict):
    sourceType: Literal['USER'] = 'USER'
    title: str = Field(min_length=1, max_length=100)
    kind: Literal['ATTRACTION', 'MEAL', 'REST', 'PERFORMANCE', 'CUSTOM'] = 'ATTRACTION'
    place: PlaceInput | None = None
    plannedStartAt: datetime
    plannedEndAt: datetime
    durationMinutes: int = Field(ge=1, le=1440)
    minDurationMinutes: int = Field(default=15, ge=1, le=1440)
    mustKeep: bool = False
    timeLocked: bool = False
    arrivalDeadline: datetime | None = None
    arrivalBufferMinutes: int = Field(default=0, ge=0, le=180)
    estimatedCostCents: int | None = Field(default=None, ge=0, le=100000000)
    actualCostCents: int | None = Field(default=None, ge=0, le=100000000)
    paidCents: int = Field(default=0, ge=0, le=100000000)
    ticketState: Literal['UNKNOWN', 'USER_CONFIRMED', 'NOT_REQUIRED'] = 'UNKNOWN'
    notes: str = Field(default='', max_length=2000)

    @model_validator(mode='after')
    def check_timing(self):
        if self.plannedStartAt.tzinfo is None or self.plannedEndAt.tzinfo is None:
            raise ValueError('时间必须带时区')
        if self.plannedEndAt <= self.plannedStartAt or self.minDurationMinutes > self.durationMinutes:
            raise ValueError('结束时间或最短停留时长不正确')
        actual_minutes = (self.plannedEndAt - self.plannedStartAt).total_seconds() / 60
        if actual_minutes != self.durationMinutes:
            raise ValueError('活动时长必须与开始、结束时间一致')
        return self


class AddStop(Versioned):
    date: date
    stop: StopInput


class EditStop(Versioned):
    changes: dict


class Reorder(Versioned):
    date: date
    stopIds: list[str] = Field(min_length=1, max_length=20)

class Expense(Strict):
    category: Literal['交通','餐饮','门票','购物','其他']
    title: str = Field(min_length=1,max_length=80,pattern=r'\S')
    cents: int = Field(strict=True,gt=0,le=999999999)
    paid: bool


class Stay(Strict):
    title: str = Field(min_length=1,max_length=80,pattern=r'\S')
    address: str = Field(max_length=180)
    arrival: date
    departure: date
    cents: int = Field(strict=True,ge=0,le=999999999)
    paid: bool

    @model_validator(mode='after')
    def chronological(self):
        if not 1 <= (self.departure-self.arrival).days <= 365:
            raise ValueError('住宿须在 1 至 365 晚之间')
        return self


class Booking(Strict):
    title: str = Field(min_length=1,max_length=80,pattern=r'\S')
    visit: date
    remind: datetime
    done: bool

    @model_validator(mode='after')
    def chronological(self):
        if self.remind.tzinfo or self.remind.date() > self.visit:
            raise ValueError('提醒时间不能晚于到访日期')
        return self


class Organizer(Strict):
    version: int = Field(ge=0, default=0)
    budget: int = Field(strict=True,ge=0,le=9999999999,default=0)
    expenses: list[Expense] = Field(default_factory=list,max_length=300)
    stays: list[Stay] = Field(default_factory=list,max_length=60)
    bookings: list[Booking] = Field(default_factory=list,max_length=100)
