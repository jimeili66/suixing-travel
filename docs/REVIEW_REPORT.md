# Independent implementation review

Review date: 2026-11-13. Reviewed the initial source directly because this new project has no baseline commit. Scope: application/store/database/schemas/planner/security, the frontend API bindings, and the approved CONTRACT.md and IMPLEMENTATION_PLAN.md. This report describes the source at review time; implementation fixes may follow separately.

## Final verdict

**No remaining Critical or Important findings identified in the reviewed scope.** All six initial findings and three follow-up findings have been addressed in the inspected source. This verdict supersedes the historical review stages below.

Final focused re-review on 2026-11-13 confirmed:

- `providers.py:129-132` preserves missing transit walking as null and rejects negative walking/cost values; the new MockTransport regression covers these cases.
- `planner.py:667-681` evaluates whole-day active adjacency walking, including completed/in-progress incoming legs, handles missing/conflicting facts, and avoids counting identical duplicate facts twice. Three new regressions cover the daily cap, unknown historical walking, and duplicate/unrelated cached routes.
- `application.py:523-535` detects place changes before actual-record overlay and invalidates affected snapshot routes before strict restoration validation. The API regression constructs an old PROVIDER route with a changed actual endpoint and verifies restore returns 422.

The parent reports the final backend suite passed **86 tests in 4.46 s** and frontend suite passed **9 tests**. This final review inspected the changed implementations and targeted regressions without rerunning those suites. The parent also reports successful main browser flow and history verification. Optional paid/external provider calls remain unverified against real services; only mocked adapter responses were exercised. That integration limitation is not an unresolved code finding.

## Intermediate re-review: fixes and optional adapters (historical record)

Re-reviewed the amended application.py, schemas.py, database.py, providers.py, and planner.validate_restoration on 2026-11-13. The parent reports 81 backend tests (21 API, 56 planner, 4 provider) and 9 frontend tests passing, plus the main browser flow and history verified. These suites were not rerun independently. Actual paid/external-provider requests were not exercised; provider tests use MockTransport.

The six original findings below have substantive fixes: demo principals now derive from an unguessable browser cookie; omitted relational stops are archived and filtered from reads; restore has an actual/current-time feasibility pass and immutable-history comparison; explicit nulls on required fields are rejected; history returns the metadata wrapper; opening windows are typed, timezone-aware intervals. The remaining restoration refinements below extend original finding 3.

**Intermediate verdict at that stage: three Important follow-up findings required fixes and targeted verification. No Critical findings.** All three were subsequently resolved, as documented in the final verdict above.

### R1. Transit provider invents zero walking when that fact is missing

Location: `backend/app/providers.py:129-130`.

For TRANSIT, absent walking_distance becomes 0. The adapter marks the resulting route PROVIDER, and this invented known zero can suppress unknown-data handling or make a walking-limit calculation appear satisfied. Negative walking_distance and transit cost are also not rejected even though negative duration/distance are. Missing cost already correctly remains null; this finding concerns missing walking and invalid negative subfields.

Suggested fix: preserve absent walking as null, validate present walking/cost as nonnegative, and return honest unknown values or an unknown route when the upstream payload is unusable. Add MockTransport cases for absent walking and negative walking/cost.

### R2. Restore walking limit excludes distance already traveled

Location: `backend/app/planner.py:669-673`.

The validator compares maxWalkMeters only with future_legs. The dashboard and normal simulation use the whole day's route walking, so restoration can accept a daily total above the configured limit after part of that allowance has already been spent. Independently reproduced with the seed: the day has 2,200 m total, setting maxWalkMeters to 1,800 m still makes validate_restoration(trip, deepcopy(trip)) return an empty error list because only the 1,200 m future segment is checked. This was a pure in-memory reproduction; no project/source file was changed.

Suggested fix: use the same whole-day active route walking metric as the dashboard/planner, preserving historical route facts, and reject unknown distance when it prevents proving the total. Add the seed regression above.

### R3. Actual-record overlay can make a historical provider route stale

Location: `backend/app/application.py:523-530`; `backend/app/planner.py:638-646`.

Consider an old snapshot with a PROVIDER route A(place X) to B. The user subsequently edits A to place Y, which correctly invalidates the current routes, and then starts A. Restoring the old snapshot preserves actual A(place Y), but leaves the snapshot's X-to-B route intact. Strict restore accepts the PROVIDER source without checking its endpoint place provenance; only MOCK routes get endpoint-coordinate checks. An unrelated old route can therefore prove a future deadline reachable when it is not.

Suggested fix: when merging current actual records into a snapshot, invalidate any adjacent restored leg whose endpoint place changed relative to the snapshot; strict restoration must then reject it as unknown. Alternatively persist and validate endpoint fingerprints on every route. Add an API regression covering old provider route, changed location, actual start, and restore rejection without a version change.

## Initial review verdict (historical record)

**Changes required before considering the implementation complete.** Six Important findings affect private-data isolation, restore correctness, validation, and access to the history UI. No Critical finding was identified. The existing test results supplied by the parent (14 API, 41 planner, and 6 frontend tests passing) do not cover these cases. No unchanged test suites were rerun. Findings below are based on direct control/data-flow inspection; an attempted isolated HTTP reproduction encountered the local Python environment issue and is not counted as successful runtime verification.

## Important findings

### 1. Public demo login shares private tickets and mutable trips across browsers

Location: `backend/app/application.py:203-214` (shared demo principal); `backend/app/application.py:545-548` (uploads accept that principal); `backend/app/application.py:576` (downloads authorize membership).

Every anonymous browser choosing the same persona is logged in as the same persisted `demo_owner` or `demo_other` user. A second browser can list the first browser's trips, replace their plans, and download their uploaded tickets using normal authorized endpoints. Creating a LIVE trip while logged into demo also puts its data under this publicly obtainable identity. The UI calls these tickets private and says they are for the person uploading them, so presenting a global demo account as an isolated user is a material privacy defect even with production demo login disabled.

Suggested fix: create an unguessable, browser/session-scoped demo principal and seed its own trip. Re-entering demo may reuse only the existing authenticated demo principal for that browser. Keep anonymous users from selecting another browser's demo identity. Alternatively make a shared demo strictly read-only and prohibit private uploads and LIVE-trip creation there.

Suggested regression: use two independent cookie jars, both choosing owner; verify their user/trip IDs differ and browser B receives 404 for A's trip and actual ticket download. Also verify demo re-entry does not expose any LIVE trip belonging to another browser.

### 2. Restore omits stops in its response but leaves them in the persisted itinerary

Location: `backend/app/database.py:178-184` (`store_document`); related read path `backend/app/database.py:163`.

`store_document` upserts incoming stops, but unlike its leg handling it never removes or excludes existing stop rows absent from the incoming document. Add a stop on an initially empty day, then restore the initial revision: the restore response and new revision snapshot show no stop, while the next GET reads the still-present row back. Restoring before an inserted REST stop has the same issue. This can resurrect a future stop, produce duplicate positions, retain stale arrangements after a successful restore, and leave the saved snapshot inconsistent with the actual itinerary at the same version.

Suggested fix: synchronize the set of visible stops as well as their values. If ticket foreign keys require historical stop rows to survive, add an explicit inactive/archive flag and filter it on all itinerary reads; ensure reintroduced snapshot stops become active. Apply the synchronization within the existing CAS transaction.

Suggested regression: add a stop and a REST proposal, restore versions before each addition, and assert restore response, persisted GET, and revision snapshot have the identical stop ID/order set; preserve historical ticket assets according to the chosen retention policy.

### 3. Restore does not validate future timing against preserved actual progress or unknown facts

Location: `backend/app/application.py:502-520`; `backend/app/planner.py:548-560`.

Restore overlays current actual records onto an old snapshot, then calls only `validate_trip`. That validator checks the next future stop against the predecessor's **plannedEndAt**, not its preserved actualEndAt/forecastEndAt or current time. It also accepts missing route duration and never verifies opening windows. Thus after actual progress has run late, an old plan can be restored even when its locked arrival can no longer be reached; a snapshot containing unverified routes/opening hours can be restored without acknowledgement. This violates the explicit restore contract to preserve actual history while rejecting impossible or unknown-unacknowledged future restorations. Historical orders are also renumbered wholesale at lines 516-518 rather than explicitly held immutable.

Suggested fix: validate the proposed restored future with a dedicated current-time/actual-based feasibility pass. Keep the persisted completed/in-progress records, including order, exact. Reject hard contradictions and unknown required route/opening facts because this restore request has no warning acknowledgement field. Do not silently recalculate an alternative plan under the guise of restoring a chosen snapshot.

Suggested regression: complete a predecessor after its old planned end, then restore a snapshot whose locked deadline was reachable only using that old planned end; expect 422 and no new revision/version. Cover missing route/opening facts and exact preservation of actual stop order.

### 4. Explicit null values can corrupt required preferences and trip metadata

Location: `backend/app/schemas.py:27-33`, `backend/app/schemas.py:56-59`; persistence at `backend/app/application.py:240-242`, `259-263`, `277-287`.

Fields such as maxWalkMeters, travelModes, pace, restMinutes, title, contextMode and status accept explicit JSON null. The handlers use exclude_unset rather than rejecting null and persist these values without domain validation. For example `{expectedVersion: N, maxWalkMeters: null}` succeeds, but a later simulation reaches `metrics['walkMeters'] > prefs['maxWalkMeters']` at planner.py:288, raising TypeError. A null personal default can also contaminate every subsequently created trip. Null title makes export fail when joining its lines. These are valid HTTP requests according to the current schemas, so this is reachable persistent state corruption rather than an internal-only malformed document.

Suggested fix: distinguish an omitted optional patch property from a domain value that may legitimately be null. Reject explicit null for required domain fields; preserve null only for budgetCents and other contractually nullable fields. Validate effective merged preferences and trip documents before persisting.

Suggested regression: required preference and metadata null payloads return 422 without changing version/defaults; budgetCents:null still succeeds; creating and simulating a trip from personal defaults remains valid.

### 5. History details and restore UI always fail because response shapes disagree

Location: `backend/app/application.py:494`; consumer `frontend/js/actions.js:215-216`; approved response in `docs/CONTRACT.md`.

The API returns `{id, version, displayLabel, ..., snapshot}` while the frontend destructures `{metadata, snapshot}` and immediately reads `metadata.displayLabel`. Since metadata is undefined, clicking any history revision fails with a JavaScript TypeError and the user never reaches the restore form. Existing list-history coverage does not exercise the detail contract.

Suggested fix: return the contracted `{metadata: revision_view(revision), snapshot: revision.snapshot}` shape, and keep the frontend bound to that same structure. Add a response-contract assertion and a UI history-detail test.

### 6. Opening-window payloads are accepted without schema validation and later crash planning

Location: `backend/app/schemas.py:99` (`openingWindows: list[dict] | None`); consumers `backend/app/planner.py:239`, `267-280`.

An editable place can persist `openingWindows: [{}]`, missing endpoints, non-string endpoints, inverted windows, or timezone-less times. `validate_trip` does not inspect these values at all. The stop create/edit call can therefore succeed, and a subsequent simulation indexes `w['startAt']` or invokes `_dt` on an incompatible value, raising KeyError/AttributeError instead of returning a useful validation response. A user-entered field can leave all future planning for that day broken until manually repaired.

Suggested fix: use a typed OpeningWindow input with timezone-aware startAt/endAt and startAt < endAt; serialize to the established transport format. Validate windows when validating stored documents too, and ensure malformed inputs produce 422 rather than being saved.

Suggested regression: missing endpoint, invalid endpoint type, missing timezone and inverted interval are rejected on both add and edit without version changes; valid multiple windows continue to work.

## Reviewed safeguards with no additional material finding

- Trip/member lookup scopes private reads; ordinary unrelated users get 404 and role-gated mutations use explicit OWNER/EDITOR checks.
- Private files are not publicly mounted, use server-generated storage names, verify size/type/signature, and require scoped authenticated download. The demo shared-identity exception is finding 1.
- Session tokens are random and stored as SHA256; passwords use Argon2; cookies are HttpOnly/SameSite and secure in production. Writes check CSRF and supplied Origin.
- Trip adoption uses a conditional version UPDATE, a unique trip/version revision, and one commit including adoption state. Repeated adoption additionally checks the current adopted version. No independent lost-update flaw was found in that path.
- Rule proposals preserve actual status/start/end/order before adoption and identify unknown routes rather than inventing new adjacency timings. Optional weather and schematic-map limitations are explicit. The separate route-refresh work in progress was outside this review.

## Initial-review follow-up (historical record)

The parent was notified of all six findings during review. Verify the final fixes with targeted regressions and the integrated browser workflow before changing this verdict; the report itself does not claim those fixes have landed or passed.
