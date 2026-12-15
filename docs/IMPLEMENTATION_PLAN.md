# 随行智旅 backend implementation plan

> Use independent task ownership and test-first implementation. Detailed shared interfaces are in CONTRACT.md.

**Goal:** Turn the existing HTML prototype into a persistent authenticated itinerary application with real rule-based adjustment, explicit adoption, history and private tickets.

**Architecture:** SQLAlchemy relational records serialize the planner's shared Trip document. A pure planning engine validates and constructs candidates; API CAS commits adopted changes; existing HTML binds to same-origin REST. SQLite for local use; server-only optional external providers. No hosted deployment requested.

## Constraints
- Preserve original HTML visual layout and source backup.
- Trip timestamps ISO, Asia/Shanghai display, cents/meters/minutes integers.
- Never silently replace missing external facts with fabricated data.
- Existing completed/in-progress actual records immutable under simulation/history restore.
- No itinerary change from preview; adopt via owner, version compare and transaction.
- Users and uploaded files isolated; credentials hashed and HttpOnly session; CSRF on writes.

## Tasks
- [x] Root: scaffold isolated folder, local Python environment, migrations and shared contract.
- [x] Planner task: failing tests, seed, date arithmetic, dashboard, scenario parser, bounded candidates, hard constraints and unknown-data handling.
- [x] Frontend task: keep original design, bind REST, dialogs, scenario preview/apply, progress, preferences, ticket and history.
- [x] Root backend task: failing API tests; models, account/session, scoped CRUD, CAS, private files, provider capabilities and API documentation.
- [x] Integrate modules and run full isolated test suite including permission, persistence and concurrency cases.
- [x] Request independent code review; fix material findings and repeat affected verification.
- [x] Start local service, test HTTP and browser workflow; provide working URL, source path and launch instructions.

## Verification commands
`.venv/Scripts/python -m pytest backend/tests -q`
`.venv/Scripts/python -m compileall -q backend`
`node --check frontend/js/api.js` (and render/actions).
HTTP health + explicit demo login + dashboard + simulation + adoption + persistence.
Browser: login, delay30, compare, apply, refresh, completion, ticket empty/error, mobile overflow.
