# Hero photograph frontend report

## Files changed for this task

- `frontend/js/hero-image.js` (new): isolated controller, local-image and Pexels metadata validation, image load/decode handling, original-pattern preference, and hero-only rendering.
- `frontend/js/hero-image.test.mjs` (new): 12 focused tests covering controller lifecycle, transport contract, URL security, privacy attributes, fallback, preference isolation, and dashboard wiring.
- `frontend/js/actions.js`: imports and initializes the controller; clears its photo/context before trip changes, account changes, logout requests and authentication failure; starts background loading only after a current dashboard has finished rendering; binds update/restore controls.
- `frontend/integration.css`: local photograph layer, jade/white text-protection overlay, unobtrusive attribution/actions, mobile wrapping, keyboard focus and reduced-motion behavior.
- `docs/HERO_IMAGE_FRONTEND_REPORT.md` (new): this report.

Existing unrelated uncommitted changes in these or other files were retained. This task did not modify `frontend/index.html` or `frontend/js/render.js`.

## Behavior

After an authenticated trip load, GET reads only cached metadata. Only `NOT_SEARCHED` causes one automatic POST with `{expectedVersion, refresh:false}`. Manual “更新背景” uses `{expectedVersion, refresh:true}`. Repeated controller loads in the same view and duplicate pending requests are suppressed. Server caching remains authoritative across dashboard loads. No weather, guide or itinerary request is made by the hero controller.

An actual decorative `<img>` is created with `referrerPolicy="no-referrer"`, empty alt text and `aria-hidden`. It is attached only after load/decode succeeds. Its source must be the exact same-origin relative `/api/trips/{encoded current trip ID}/hero-image/file/{64 lowercase hex characters}` path with no query or fragment. Remote/absolute image URLs are rejected. Attribution permits only HTTPS `www.pexels.com/photo/...-numeric-id/` (or numeric-only photo pages) without credentials, ports, query or fragment, and the exact Pexels license URL. Subject text is rendered as text, never markup. Keys and arbitrary model CSS/HTML never enter the browser.

Account, trip, city, version and load epoch are captured for every operation and checked after metadata, search and image loading. Context invalidation aborts requests, clears the photo and attribution immediately, and prevents late responses or image decoding from restoring the old city. Logout clears the photo before waiting for its network request. A trip load also checks its starting account before rendering, preventing an old dashboard response from creating a hero context after account change.

“恢复底纹” cancels pending work and stores only a boolean preference scoped to account/trip/city. The preference survives version/date refreshes. Manual update re-enables photos. Storage failure falls back to an in-memory preference for the current page.

NOT_FOUND, provider/permission/version errors, invalid metadata and image failures keep the original SVG pattern. Their small local status does not block dashboard operations or leak upstream error text. Image load times out after 15 seconds; the entire hero operation has a 45-second bound.

The existing hero SVG and dark current-event card remain intact. The photo is confined to `#today`; its translucent gradient is strongest behind the left text. Attribution and two controls occupy a small final row inside the hero and wrap on mobile. Reduced-motion users receive no photo fade.

## Verification

- TDD RED: first ran 8 tests against the missing module and observed 8 expected missing-controller/validator assertion failures. Implemented the module, then observed 8/8 passing.
- Integration RED: added the dashboard-wiring test and observed its missing-import assertion failure. Added lifecycle/action integration, then observed 9/9 passing.
- Expanded loader/late-decode coverage after the initial controller pass.
- `node --test frontend/js/*.test.mjs`: **76 passed, 0 failed** (12 hero tests).
- `Get-ChildItem frontend/js -Filter *.js | ForEach-Object { node --check $_.FullName; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }`: **exit 0** for all frontend JavaScript files.

## Visual and integration limits

This frontend task did not read `.env`, invoke a paid provider, fetch a real city photograph, or run a live browser visual review. Automated image lifecycle tests use a small controlled Image substitute, not a browser decoder. CSS contrast, photo recognition/cropping, live authenticated JPEG loading, mobile appearance and screenshot comparison still need the coordinating task's browser/end-to-end verification against the completed backend. No historical screenshot is claimed as proof of the new photograph.
