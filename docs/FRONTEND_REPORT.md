# Frontend REST integration

The original visual shell, CSS, SVG illustrations and responsive layout remain in `frontend/index.html`. The snapshot's inline fake interaction script and `data-act` / `data-result` fake outcomes have been removed. `frontend/integration.css` supplies only dialog, pending, accessible form and binding styles. The page hides the original sample values until the first synchronous initialization renders a truthful empty/loading state.

## Implemented

- Explicit login, registration, logout and isolated demo choices. No silent demo login or frontend role chooser for live accounts.
- Same-origin REST wrapper with `credentials: include`, user CSRF token from `/auth/me` / successful authentication, JSON envelopes, visible network / validation / permission / version errors. Multipart uses the browser's content boundary.
- Trip list, create, date selection and dashboard binding; dashboard time uses server `asOf` in Asia/Shanghai and DEMO time is explicitly marked.
- Stop create/edit, future reorder, actual start/complete and skip/end-current with confirmation and reason. Writes refresh the dashboard; progress actions do not claim future rescheduling.
- Trip preferences and optional personal default saving.
- Four scenario previews and rule parsing for custom descriptions; candidate metrics, timeline, diffs, conflicts and per-warning acknowledgement. Only OWNER can use the adoption control when API metadata supplies `trip.role`. Formal itinerary remains unchanged until server adoption succeeds.
- Revision list/details and confirmed restore, exportable plain itinerary text.
- Private ticket metadata / authenticated view link / PNG JPEG PDF multipart upload (5 MB client limit; server is authoritative). No generated QR code or official-validity claim.
- Explicit external navigation links and labelled fixed schematic full-screen dialog; no live location claim.
- LIVE trip traffic lookup requires a confirmation explaining that adjacent place coordinates will be sent to the configured 高德 service. DEMO shows an explicit explanation and sends no fake coordinates. Unavailable-provider responses remain actual errors; only successful API responses trigger refresh/success status.
- Payment hero separates locked recorded payments from total recorded payments; condition timestamp captions identify user/demo/provider provenance. Delayed current stops distinguish planned duration from forecast total duration.
- Optional LLM parsing is labelled separately from the rule planner; a configured model is not presented as replacing the deterministic planner.
- Unknown costs / routes / temperature / rainfall / crowd display as unknown. Static fake weather graph and source claims are replaced at render time.
- Native accessible labelled `<dialog>`, Escape/close behavior, form labels, live status/error messages, safe escaping of all inserted user text, and usable small-screen dialog sizing.

## Verification performed

- `node --check frontend/js/api.js` — pass.
- `node --check frontend/js/render.js` — pass.
- `node --check frontend/js/actions.js` — pass.
- `node --test frontend/js/api.test.mjs frontend/js/render.test.mjs` — 9 tests pass. Covers session/CSRF handling, explicit 409 failure, multipart content type, HTML injection escaping, unknown vs zero metrics, Shanghai timestamp conversion, locked vs total payments, condition timestamp provenance and delayed-stop duration labels.
- Static inspection confirms only one module script in HTML and no remaining `data-act` / `data-result` handlers.
- Root integration verified the owner browser workflow against the running service at `http://127.0.0.1:8001`.

## Scope and limitations

- Node module verification is recorded above; root additionally verified the owner workflow in the browser. This follow-up's LIVE provider traffic lookup has syntax verification; it has not been exercised with a real paid provider key.
- Map is a retained fixed West Lake schematic, independent of the chosen trip. It is visibly labelled and does not represent real tracks.
- Browser does not obtain provider secrets or call paid weather/map/LLM services. Available conditions and planning outcomes come from the backend.
- Existing completed/skipped stop records are read-only in the UI. The backend remains authoritative for permissions, version conflicts, temporal validation, file signatures, restoration and candidate adoption.
- Static files expect `/js/*.js` and `/integration.css` at the same origin as `/api`.
