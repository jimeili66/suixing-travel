# Interactive itinerary maps

## Changes

- Clicking 高德导航 / 百度路线 opens an in-page map dialog. The original dashboard's layout and schematic illustration remain intact. The dialog uses the page's existing colors, typography and native accessible close/Escape behavior; mobile switches to a vertical layout.
- All itinerary stops remain numbered in their original order. The map offers full-day or current-and-remaining scope, and walking / transit / driving mode selection. Completed and skipped points are gray, current points green, future points orange.
- Before opt-in, only local itinerary text and authenticated same-origin configuration are displayed. The official external SDK and place/coordinate queries begin only after clicking “加载地图与路线”. No GPS is requested.
- Missing credentials show the backend's missing-field checklist, configuration instructions and all itinerary waypoints. Saving configuration can be followed by “重新检查配置”; replacing a key already loaded in this page requires a full refresh. No backend secrets or `.env` files were read by this implementation task.
- DEMO / MOCK coordinates are excluded from provider inputs. Canonical place names (or titles) and city are resolved by the selected provider. Every name-derived candidate requires explicit user confirmation before adjacent routes can use it. Search names can be edited and retried inside the map without changing the saved trip; generic activities are not silently mapped to a guessed restaurant or attraction.
- LIVE saved coordinates require a valid range and an identified coordinate system. AMap uses GCJ02 and its official `convertFrom` for WGS84 / BD09 inputs. BMap uses BD09 and official `Convertor` for WGS84 / GCJ02 inputs. Conversion failure falls back to a name-derived candidate requiring confirmation, never a mismatched coordinate system.
- Adjacent pairs are queried sequentially, with at most the first ten legs queried automatically per planning action. Remaining pairs remain visible and can be queried individually. Unresolved or unconfirmed intermediate points block their adjacent pairs; no shortcut pair is created.
- Intentionally skipped stops are retained as labelled gray history markers in the all-day view, excluded from the remaining view, and excluded from route destinations in either scope. Retained neighbors can connect across an intentionally skipped stop; unresolved retained stops still block both adjacent legs.
- Only geometry actually returned by the provider is drawn through SDK polylines. Separate route fragments and gaps stay separate; no invented straight-line road joins are drawn. Selecting a successful leg shows its provider path and text-only steps. Provider failure, missing geometry and missing steps are explicit.
- BMap transit details traverse official `getNumTotal` / `getTotal` / `getTotalType` segments in travel order, so walking, transit and final walking remain interleaved. If ordered traversal is unavailable, the UI explicitly shows labelled walking/transit groups without presenting them as chronological step-by-step navigation. AMap selected-leg viewport fitting uses only the requested endpoint markers and selected route.
- Route results are labelled as current query estimates, not a forecast of traffic on the trip's future date or a guaranteed arrival time. Viewing maps does not persist route or itinerary mutations.
- Official SDK loaders are singleton per provider, have a timeout and allow retry after failure. Dialog close, Escape and dialog replacement dispose the map, abort local pending tasks and remove session listeners. Late callbacks cannot update a disposed session.

## Files

- `frontend/js/maps.js`: pure waypoint/leg preparation, official SDK loading, AMap/BMap adapters and opt-in map session UI.
- `frontend/js/maps.test.mjs`: helper, loader, adapter callback and minimal UI-session tests.
- `frontend/js/actions.js`: map entry points and disposable dialog binding only.
- `frontend/integration.css`: map dialog, map canvas, waypoint/leg lists, steps and mobile layout.

## Verification

- `node --check frontend/js/maps.js` — pass.
- `node --check frontend/js/actions.js` — pass.
- `node --test frontend/js/maps.test.mjs` — 20 map tests pass.
- `node --test frontend/js/api.test.mjs frontend/js/render.test.mjs frontend/js/maps.test.mjs` — all 29 frontend tests pass.
- Coverage includes DEMO/MOCK exclusion, invalid coordinate rejection, stable numbering and missing-intermediate blocking, ten-leg budget, cancellation and timeouts, official loader URLs/namespaces, proxy-only AMap security configuration, SDK retry, route geometry gaps, real callback normalization, coordinate-system conversion, no external load before opt-in, candidate confirmations, edited-name retry and closing during SDK load.
- The initial map tests were written and run before `maps.js` existed. A separate geometry-gap regression was observed failing and then fixed; the final suite above passes.
- Review follow-up regressions were run failing before the corrections: interleaved BMap transit order, fallback grouped-detail labels, skipped-stop navigation exclusion and AMap selected-leg fit. All pass in the final suite.

## Limits

- No real browser SDK credential was available during this frontend implementation. SDK adapters were verified using controlled SDK callback mocks; map tiles, provider authentication, domain whitelists, real geocoder quality and live route availability require valid browser keys for final provider verification.
- The root integration agent is performing browser QA for the missing-key UI. This report does not claim real provider success.
- SDK modules are fetched only from the official service domains after opt-in. There are no npm dependencies or general-purpose CDN libraries.
- Name geocoding can return broad or ambiguous locations. Candidates remain visibly marked and require user confirmation; users can refine the query name/address. Confirmation is local to the map session and does not write coordinates back to the trip.

## Official references consulted

- [AMap JSAPI 2.0 reference](https://a.amap.com/jsapi/static/doc/index.html): geocoding, POI lookup, coordinate conversion, driving, walking and transit services.
- [Baidu JSAPI 4.0 routing](https://lbsyun.baidu.com/docs/jsapi?title=jsapi4%2Fguide%2Flbs%2Froute), [geocoding](https://lbsyun.baidu.com/docs/jsapi?title=jsapi4%2Fguide%2Flbs%2Fgeocoord) and [upgrade namespace compatibility](https://lbs.baidu.com/docs/jsapi?title=jsapi4%2Fupgrade).
- [BMap4 TransitRoutePlan ordered traversal](https://lbs.baidu.com/jsapi/refdoc/v4/classes/BMap.TransitRoutePlan.html) and [TransitPlanType values](https://lbs.baidu.com/jsapi/refdoc/v4/enums/BMap.TransitPlanType.html).
