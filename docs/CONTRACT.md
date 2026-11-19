# 随行智旅 implementation contract

Authoritative interface for the planner, API and plain-JS frontend. JSON property names are camelCase. Success `{data: value}`; failure `{error:{code,message,fieldErrors,requestId}}`. IDs are strings. UTC ISO timestamp transport; UI timezone Asia/Shanghai. Money integer cents, distance integer meters, duration integer minutes. User-provided text must be escaped. The core app works without a CDN; real maps load official provider SDKs only after user opt-in. Server API secrets and AMap securityJsCode never enter browser configuration; browser Key/AK necessarily goes to its official SDK.

## Trip document (pure Python planner input and API response)

`{id,title,city,adcode,contextMode:LOCAL|VISITOR,timezone,startDate,endDate,status:ACTIVE|DRAFT|COMPLETED|ARCHIVED,version:int,displayLabel,dataMode:DEMO|LIVE,demoNow:ISO|null,preferences:{maxWalkMeters:int,budgetCents:int|null,pace:RELAXED|NORMAL|COMPACT,travelModes:[WALK|TRANSIT|DRIVE],restMinutes:int,arrivalBufferMinutes:int},days:[Day]}`.

Day: `{id,date,startAt,endAt,startLocation,endLocation,stops:[Stop],legs:[Leg]}`. start/end location can be null or `{name,lat,lon,coordSystem:GCJ02|WGS84}`. All demo time arithmetic uses `demoNow` (2026-11-13T06:15:00Z = 14:15 Shanghai). LIVE uses server UTC time. Changing an action's actual time in DEMO must remain within its day.

Stop: `{id,title,kind:ATTRACTION|MEAL|REST|PERFORMANCE|CUSTOM,order:int,place:{id,name,address,lat,lon,coordSystem,indoor:bool|null,openingWindows:[{startAt,endAt}]|null},plannedStartAt,plannedEndAt,forecastEndAt:ISO|null,actualStartAt:ISO|null,actualEndAt:ISO|null,durationMinutes,minDurationMinutes,status:PLANNED|IN_PROGRESS|COMPLETED|SKIPPED,mustKeep:bool,timeLocked:bool,arrivalDeadline:ISO|null,arrivalBufferMinutes:int,estimatedCostCents:int|null,actualCostCents:int|null,paidCents:int,ticketState:UNKNOWN|USER_CONFIRMED|NOT_REQUIRED,notes,sourceType:MOCK|USER|PROVIDER|ESTIMATE|UNKNOWN}`. Stop paidCents is user-recorded, not payment verification. Stop order is authoritative; completed order cannot change. Only actual IN_PROGRESS may be completed. A manual skip of IN_PROGRESS becomes COMPLETED with actualEnd and termination notes, preserving visit history.

Leg: `{id,fromStopId,toStopId,mode:WALK|TRANSIT|DRIVE,distanceMeters:int|null,durationMinutes:int|null,walkingMeters:int|null,estimatedCostCents:int|null,sourceType,fetchedAt,provider,polyline?:string|null}`. Road legs between newly adjacent stops are unknown unless a provider or same mock fixture supplies one. Never reuse old endpoint timings as if still valid.

## Planner module: backend/app/planner.py

Exports `build_dashboard(trip:dict, date:str, now:datetime|None=None, revisions:list|None=None, conditions:dict|None=None)->dict`; `simulate(trip:dict,date:str,scenario:str,parameters:dict,now:datetime|None=None)->dict`; `parse_change(text:str,trip:dict,date:str)->dict`; `validate_trip(trip:dict)->list[dict]`; `effective_now(trip,now=None)->datetime`.

build_dashboard keys: `{trip:{all metadata excluding days},day:{id,date,dayNumber,totalDays,startAt,endAt},summary:{walkMeters,walkLimitMeters,forecastCostCents,paidCents,remainingCostCents,lockedPaidCents,lockedCount,slackMinutes,hasUnknownCosts,hasUnknownRoutes},current:Stop|null,next:Stop|null,stops,legs,conditions,recentRevisions,asOf,warnings:[{code,message}],capabilities:{weather,map,llm,tickets}}`. Durations and metrics unknown => null, never invented. Current remainingMinutes optional computed with max(0, ceil(forecastEnd - now)); delayFlag if elapsed.

simulate keys: `{baseTripVersion,date,scenario,status:READY|NEEDS_INPUT|NO_SOLUTION,normalizedParameters,questions:[],candidates:[{id,label,feasibility:FEASIBLE|CONDITIONAL|INFEASIBLE,day:Day,diff:[{type,stopId,title,description}],metrics:{walkMeters,forecastCostCents,finishAt,slackMinutes},warnings:[{code,message}],conflicts:[{code,message}],explanation}],conflicts,mode:RULE}`. Only deterministic real rule computations. IDs can be UUID strings. All candidates must preserve immutable actual records. Supports DELAY {minutes,targetStopId?}, QUEUE {minutes,targetStopId}, RAIN {}, REST {minutes,targetStopId?}, CUSTOM {text}. Normalize CUSTOM through parse_change; ambiguous => NEEDS_INPUT no adoption. Try minimal changes then optional stop shortening/removal. If necessary can return one or zero candidates. Cannot return FEASIBLE with unknown new route/opening windows. Hard schedule contradictions => no adoptable candidate. Manual rain remains USER report; nothing asserts show is weather safe.

parse_change -> `{status:READY|NEEDS_INPUT,scenario,parameters,questions,mode:RULE,summary}`. Explicit negative values and overlarge durations rejected. No model configured => honest rule mode. Demo seed source MOCK should remain marked.

Seed module `backend/app/seed.py`: `demo_trip(owner_name='李明')->dict` with 5 days 2026-11-11..15; fully populated Nov13 five stops (museum completed09:30-11:30, meal completed12:00-13:15, silk IN_PROGRESS13:45-15:30, Leifeng PLANNED16:15-18:00, performance PLANNED locked19:30-21:00 with arrivalDeadline19:10); now14:15 =>75m remaining. Every paid/route fact marked MOCK. Route endpoint fixture provider optional deterministic only for this demo. Other days can be empty, editor can add items. No fabricated official ticket or data provider access.

## HTTP API

- GET /api/health -> {status:'ok'}
- GET /api/capabilities -> {demoEnabled,weather,map,llm,registrationEnabled}; capability status objects {available,mode,reason}.
- POST /api/auth/register {username,password,displayName}; creates session. POST /api/auth/login {username,password}; POST /api/auth/logout; GET /api/auth/me -> user {id,username,displayName,csrfToken}. Send X-CSRF-Token for authenticated writes; credentials include. Auth writes validate Origin when present. No frontend role chooser in LIVE. Login/register exempt csrf token but strict origin.
- POST /api/auth/demo {persona?:'owner'|'other'} only if DEMO_ENABLED. Creates isolated demo data if missing, sets session. For anonymous frontend offer “进入演示” or login modal, do not silently authenticate.
- GET /api/trips -> array Trip summary; POST /api/trips {title,city,adcode?,contextMode,startDate,endDate,preferences?} -> Trip (creates all dates, <=14). GET /api/trips/{id} -> Trip.
- PATCH /api/trips/{id} {expectedVersion,title?,contextMode?,status?}; metadata + history, validates constraints.
- GET /api/trips/{id}/days/{date}/dashboard -> planner shape above.
- PATCH /api/trips/{id}/preferences {expectedVersion,maxWalkMeters?,budgetCents?,pace?,travelModes?,restMinutes?,arrivalBufferMinutes?}-> Trip.
- POST /api/trips/{id}/stops {expectedVersion,date,stop: editable Stop fields}; server supplies id,order,actual=null,status=PLANNED. PATCH /api/trips/{id}/stops/{sid} {expectedVersion,changes:{editable fields}}. POST /api/trips/{id}/reorder {expectedVersion,date,stopIds:[...]}; preserve completed and in-progress positions.
- POST /api/trips/{id}/stops/{sid}/start {expectedVersion}; /complete {expectedVersion,note?}; /skip {expectedVersion,note,confirmEndCurrent?:true}. /skip blocked mustKeep/timeLocked. Complete current server effectiveNow.
- POST /api/trips/{id}/changes/parse {date,text} -> parse_change.
- POST /api/trips/{id}/simulations {date,expectedVersion,scenario,parameters:{...}} -> saved Simulation includes id, tripId, state:READY|ADOPTED|STALE, creation, plus pure planner result. Side-effect free wrt trip version. GET /api/trips/{id}/simulations/{simid}.
- POST /api/trips/{id}/simulations/{simid}/apply {candidateId,expectedVersion,acknowledgedWarnings:[codes]}; returns {trip,revision,simulation}. Only OWNER, conditionally feasible requires acknowledgements, idempotent repeat same adoption returns existing outcome only if current version still equals adoptedVersion. Transaction CAS and version revision UNIQUE.
- GET /api/trips/{id}/revisions -> [{id,version,displayLabel,reason,actor,createdAt,changes:[...]}]; GET /api/trips/{id}/revisions/{rid} -> {metadata,snapshot}. POST /api/trips/{id}/revisions/{rid}/restore {expectedVersion} -> Trip, preserves actual completed/in-progress history; validates future schedule and refuses impossible/unknown-unacknowledged restorations.
- GET /api/trips/{id}/conditions?date=... -> provenance annotated {weather:{temperatureC,description,rainProbability,sourceType,fetchedAt,reportedAt,status},crowd:{value,sourceType,status},warnings:[]}. No weather key=>UNAVAILABLE, never mock for LIVE.
- POST /api/trips/{id}/days/{date}/refresh-routes {expectedVersion} -> Trip. Explicit LIVE-only user request, <=10adjacent route queries, no fabricated times. Missing key503. DEMO coordinates never forwarded to real providers. Future route estimates do not guarantee future traffic.
- GET /api/trips/{id}/navigation-link?provider=amap|baidu&stopId=... -> {url,provider,sourceType}; official formatted link with correct coords, or 422 if coordinates absent. DEMO target must be described as demo not live tracking.
- POST /api/trips/{id}/stops/{sid}/ticket multipart file; GET same -> metadata {id,name,contentType,size,url} or null; GET /api/tickets/{id}/file authenticated private download; upload max5MB PNG JPEG PDF, content signature validated and no public mounting.
- GET /api/preferences; PATCH /api/preferences (personal defaults).
- GET /api/trips/{id}/export -> {text:string}.

All Trip-changing writes return 409 on version conflict; 401 not authenticated; 404 private resource missing; 403 role denial; 422 validation;503 unavailable provider. Authenticated writes need CSRF; allowed origins explicit default 127.0.0.1:8000 and 8765. Cookies session HttpOnly, SameSite=lax, Secure in production. Session value SHA256 persisted; password Argon2. SQLite foreign keys and CAS transactions, never third-party HTTP during DB write tx.

## Frontend binding contract

### Planning-only interface

- Current UI removes financial figures, ticket management, budget/cost/payment form fields, revision/history panel and footer/repeated MOCK disclaimer. Walking, stop count and slack replace monetary summary. Internal versions, legacy endpoints/fields and stored records remain compatible.
- Stop/preference edits omit monetary and ticket fields, relying on existing backend merge semantics. Exact seeded payment disclaimer is omitted in cards/edit textarea and preserved in storage on unrelated edits; genuine user notes remain editable.
- planningWarnings filters MOCK_DATA/UNKNOWN_COST/BUDGET_EXCEEDED/PREPAID_STOP_REMOVED, keeps route/time/opening warnings and removes cost wording from terminal-route notice. Adoption sends hidden original warning codes only after explicit generic plan consent, preserving server confirmation contract.
- AI guide/day itinerary contexts omit budget and cost fields; prompts focus on place/order/time/walking/transport/weather. Photos, introduction dialogs, source verification and real-map consent behavior remain available. This presentation contract supersedes older payment/history UI descriptions below.

### Clickable place introductions

- POST /api/trips/{id}/stops/{sid}/introduction {expectedVersion,refresh?:false}: session, membership, CSRF and existing stop required; version checked before and after external call. All member roles may read. No trip mutation. External queries limited4/user/minute; cached opens do not consume lookup quota.
- Backend resolves city, actual place.name (or title) and kind from the trip. Only these plus queryDate are sent to existing official DeepSeek web-search API; no notes, coordinates, tickets or account fields. Response includes status AVAILABLE|NOT_FOUND,tripId,stopId,baseVersion,city,placeName,summary,highlights,visitTips,sources,notice,generatedAt,cached,reason?.
- JSON/plain-text limits and selected place identity validated. HTTPS citations must occur in actual completed search sources and have valid public domain labels; IPs, credentials, nonstandard ports, private/special DNS suffixes rejected. No arbitrary source URL fetching or proxy. AI content is advisory with explicit source/date and latest-announcement notice.
- City/place/kind cache persisted privately24h for available results and10min for NOT_FOUND, max128. Explicit refresh bypasses negative cache. Formal stop titles are accessible dialog buttons for every status; unsaved proposals remain plain text. Dialog close/context/account/version/date changes abort and suppress stale requests;60s client timeout has visible retry. Dynamic content escaped and citations use safe HTTPS links with noopener/noreferrer.

### DeepSeek destination photograph background

- GET /api/trips/{id}/hero-image?date=YYYY-MM-DD reads cached metadata only. POST /api/trips/{id}/hero-image/search {expectedVersion,date?,refresh?:false} searches after membership/session/CSRF and version validation before and after the provider request; limited to3/user/minute. Server resolves the selected day's next PLANNED stop after current, else current, else last non-skipped stop. Empty days do not search. Default date is effective today if in trip, otherwise first day. Only city and actual place name (title if no place) sent; no trip mutation.
- Uses official deepseek_web_search; selected Pexels photo page must match an actual completed search source. Numeric photo IDs construct a fixed images.pexels.com CDN URL; no arbitrary URLs/redirects. JPEG body <=5MB, fully decoded, dimensions/pixels/aspect checked. Landscape preferred, acceptable portrait cropped as fallback.
- Successful city+destination metadata cached24h; no-result cached10min; up to128 records. Old city-only results are not reused for a destination. Generated orphan JPEG cleanup retries busy Windows files without failing refresh. GET /api/trips/{id}/hero-image/file/{imageId}?date=YYYY-MM-DD serves authenticated, selected-date destination-bound same-origin JPEG; private cache files are not publicly mounted. Metadata includes destination,stopId,date.
- Frontend loads cached photos automatically, searches once when not cached, decodes before applying, and clears/suppresses stale account/trip/city/date/destination/stopId/version/load responses. Restore-pattern preference scoped to account/trip/city/destination; Pexels source and license attribution. Failed exact-place lookup keeps original artwork without generic city replacement; existing weather/itinerary behavior independent.

### Saved AI results

- GET /api/trips/{id}/days/{date}/ai-guide and /ai-itinerary read persisted content only. Optional expectedVersion query validates the current trip version. Return {status:AVAILABLE,result} or {status:NOT_GENERATED,result:null}; both require current trip membership. No external requests or trip changes.
- POST ai-guide/ai-itinerary accept {expectedVersion,refresh?:false}. A saved matching result returns before key checks or generation rate limits. Only refresh:true or a cache miss generates new content. Identical overlapping requests share a generation lock and recheck membership/version after waiting and after the model call.
- Guide and proposal records persist under data/saved-ai, keyed by trip,date,version,type. Proposals remain separate from formal stops until explicit adoption; adoption carries the generated guide forward to the resulting version. Earlier database proposals can also be recovered without generating again. Saved weather older than 10 minutes is removed from the displayed saved guide while static content remains.
- Verified successful weather queries also persist under data/weather-search for the existing 10-minute TTL, isolated by city,date,forecast-only. Cached source proofs are revalidated and expired records never supply current conditions.

### Read-only time preview

- POST /api/trips/{id}/time-preview {expectedVersion,at} accepts a timezone-aware timestamp on a trip date (Shanghai calendar). Session, membership, CSRF and version required. Projects PLANNED start/end times onto a copied dashboard, including previously completed stops; never saves progress, changes versions or calls weather/AI generation. Start inclusive, end exclusive; gaps and empty days are explicit via preview.phase.
- POST /api/trips/{id}/time-preview/weather accepts the same body, rate limit 4/user/minute. Searches verified daily forecasts for the selected date using actual publication freshness. Uses isolated city/date/forecast-only cache; does not substitute current observations or another date. Rechecks version after lookup. Unverified/unavailable data returns unknown weather; forecast is explicitly daily, never hourly simulated fact.
- Clickable hero clock sets fixed simulation time; header clock stays real Shanghai time. Return to live restores the official dashboard. Changing trip/account/date or returning to live aborts/discards late preview results. Preview hides formal progress controls and does not generate stops.

### Inline AI day itinerary

- POST /api/trips/{id}/days/{date}/ai-itinerary {expectedVersion}, OWNER/EDITOR, session+CSRF, limit4/user/minute shared with ai-guide, version checked before/after generation. Empty days generate 2–8 server-scheduled PLANNED AI-source suggestions; existing days preserve original stops/times/progress and add advice. Response adds stops,legs,isProposal,proposalId? to existing guide metadata. No automatic formal trip mutation.
- Empty proposals stored as Simulation.data.kind=AI_ITINERARY and bound to trip/date/base version. POST /api/trips/{id}/days/{date}/ai-itinerary/{proposalId}/apply {expectedVersion} is OWNER only; adopts server-stored fields only, rechecks still-empty and CAS, writes revision, idempotent until later trip changes. Generic simulation apply rejects this proposal kind422.
- Models provide place suggestions and visit durations, not clock times/coords/prices/paid or booked claims. Server assigns IDs and exact proposed times within day window, preserving 30min explicit transport buffers; real leg duration/distance/cost remain null. Model text/address is validated and rendered as escaped text.
- AI攻略 renders read-only proposal cards inline with explicit save action; AI天气分析 retains ai-guide and never generates new stops. Weather unknown/failed lookup clears displayed old weather and uses exact text “未查找到天气”. Weather and plan generations have separate identity/epoch protections.

### DeepSeek AI guide (2026-11-14)

- POST /api/trips/{id}/days/{date}/weather-search {expectedVersion} requires membership/session/CSRF, checks version before and after search, limit4/user/minute. Returns conditions. Searches actual Shanghai today, independent of fixed DEMO progress date. Weather fields additionally city,date,conditionType,lowC,highC,observedAt,reportedAtKind,sources,notice,appliesToItineraryDate. FORECAST.temperatureC=null; OBSERVATION requires recent source-correlated observation evidence.
- Search enables deepseek_web_search in a separate official chat request. Only text response format is supported with web tools; JSON text is validated locally. Actual server_tool_calls sources must contain the chosen official HTTPS URL, city, recent source timestamp and matching full date/day segment. Forecast range and description must match source evidence; observation clock/keyword/temperature must belong to the same observation record, excluding forecast clauses.
- Cache is per normalized city/real date for10 minutes, max128 entries with copied results. Dashboard GET only reads cache (or optional existing AMAP fallback), never calls model search. Guide generation first searches/reuses weather, gracefully records unknown weather on unverifiable search failure; invalid Key/balance errors remain actionable.
- actualTimeLocal in guide context is reality's clock; currentTimeLocal is itinerary progress, possibly fixed DEMO. Weather explanations should use absolute dates and never infer the actual day from demo progress.

- POST /api/trips/{id}/days/{date}/ai-guide {expectedVersion} requires membership, session and CSRF. Returns advisory {provider,model,generatedAt,tripId,date,baseVersion,dataMode,notice,weather,weatherAdvice,summary,timeline,tips,warnings}. Does not change trips or revisions. Limited to4 generations/user/minute.
- Timeline fields are server-owned: stopId,title,plannedStartAt,plannedEndAt,forecastEndAt,status,timeLocked,mustKeep,arrivalDeadline,arrivalBufferMinutes,advice. Clock times are shown from these fields in Asia/Shanghai; model prose cannot contain concrete clock times. Model context converts all itinerary times to explicit+08:00 Local fields and includes effective current time/remaining minutes.
- Weather facts come from existing conditions adapter; UNKNOWN and MOCK stay explicit. DeepSeek only writes plain advisory text; no exact coordinates, private notes/tickets or account data sent. Fixed official HTTPS endpoint, server-only DEEPSEEK_API_KEY, configurable DEEPSEEK_MODEL (default deepseek-flash).
- 503 DEEPSEEK_NOT_CONFIGURED/AUTH_FAILED/BALANCE_LOW/RATE_LIMITED, 504 TIMEOUT, 502 UNAVAILABLE/INVALID_RESPONSE; messages sanitized. Stale versions rejected409 both before and after model call.
- User-facing navigation now exposes AMap only; legacy Baidu adapter/API compatibility is not exposed by the UI. AI攻略 and AI天气分析 share an abortable, version/date-scoped cache and never automatically adopt model content as itinerary changes.

### Real-map update

- GET /api/maps/config?provider=amap|baidu requires login. Returns {provider,available,missingFields,browserKey,securityProxyPath,sdkVersion,reason}. No securityJsCode returned. Missing config is an explicit unavailable state.
- AMap2 uses serviceHost same-origin /_AMapService; fixed allowed paths only, authenticated, rate-limited, fixed restapi.amap.com/webapi.amap.com targets, no redirects/custom URL, backend injects jscode and does not relay it.
- Baidu uses browser JSAPI4.0 (BMap) with browser AK. Both SDKs lazy-loaded only after explicit consent to send day place names/actual coordinates to selected provider. No GPS request.
- High-level provider buttons now open real-map-capable dialogs. Markers preserve itinerary order and progress, map draws only route paths returned by provider, missing/unconfirmed intermediate points cannot be bypassed. Up to10segments initially; remaining segments remain individually queryable.
- DEMO never forwards saved MOCK coordinates, resolves place names against provider and asks confirmation; map-only candidate selection does not mutate formal trip. LIVE coordinate systems converted via official SDK.
- Missing key, bad origin permissions, SDK timeout, unresolved names, and routing failures stay visible errors; no fabricated tiles, roads or successful navigation claims.

Keep visual design. Existing snapshot E:/codex2/travel-backend-review/frontend-index.snapshot.html will be copied to frontend/index.html. Replace inline demo event script, use frontend/js/api.js, render.js, actions.js plus integration.css. No frontend package manager. Show actual pending/error states; do not fallback to static fake success. Root index served same-origin on8000.

Minimal modals for login/register/demo explicit choice, trip selection/create, date selection, preferences, editing, ticket upload, simulation comparison/apply, revisions and restore. Use <dialog> accessible labels; safe escaped user text. Each event mutation refreshes dashboard. Simulation keeps formal timeline untouched until Apply; current complete/skip records actual progress immediately but does not reorder future automatically. Map remains labelled schematic without SDK. Unknown crowd/rain probability blank; no “零风险” or “官方有效票码”. Main clock and remainder use dashboard asOf and DEMO label. No real multi-device group UI falsely claimed.
# 交通时间补全

`POST /api/trips/{trip_id}/days/{day_date}/travel-times`

请求 `{ "expectedVersion": 1 }`，返回 `{ tripId, date, baseVersion, legs }`。此接口检查访问权限和查询前后的版本，读取高德 POI 与路线缓存；不改变正式行程、不调用 AI。`legs.durationMinutes` 为供应商方案的总分钟数，`bufferMinutes` 为单独预留；未知时长仍为 null，默认临时预留 30 分钟。`endpointSource: NAME_MATCH` 表示以城市内匹配名称查询的候选位置进行预估，没有修改正式地点坐标。

AI 新行程在生成地点后查询交通，下一站开始时间不早于上一站结束加交通分钟数及缓冲。超出当天范围时缩短参观或减少末尾地点，无法容纳至少两个地点时报 `AI_TRAVEL_TOO_LONG`。现有行程查询交通不会自动修改用户已设置的活动时段。

## 设置未来出行时间

`POST /api/trips/{trip_id}/reschedule` 请求 `{ "expectedVersion": 1, "departureAt": "2030-03-01T09:00:00+08:00", "dailyEndTime": "21:30" }`。限所有者、编辑者；出发时刻必须带时区且严格晚于服务器当前时刻，每日结束必须晚于开始。新建1至14天的未来计划副本，并返回 `{trip, sourceTripId, verifiedFuture, futureStartAt, serverNow}`；保留原行程及实际记录。新计划平移景点、清除实际游玩及支付记录，不复制 DEMO 坐标或模拟路线。每日时段容纳不下景点时返回422，不截断节点。该操作不调用 AI。
