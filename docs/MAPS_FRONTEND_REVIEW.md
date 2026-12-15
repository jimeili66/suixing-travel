# Real-map frontend review

Reviewed on 2026-11-13. Scope: maps.js, maps.test.mjs, the map-dialog/disposal wiring in actions.js, and map layout in integration.css. Source was inspected read-only; only this report was written. No credentials were accessed or used and no live provider requests were made.

## Verdict

**One Important correctness finding requires resolution: Baidu transit navigation steps lose the provider's segment order. No Critical findings identified.** A second issue involving invalid coordinate fragments was fixed during review and is confirmed resolved below. SDK loading, authentication integration, coordinate conversions and cancellation have no additional identified material defect in this review.

## Important: Baidu transit steps are reordered

Location at review time: `frontend/js/maps.js:108-121`, normalizeBaiduRoute.

The normalizer emits all getRoute(i) walking portions before all getLine(i) transit portions. A real walk-to-station, bus, walk-to-destination itinerary is therefore presented as walking to the station, walking from the arrival stop to the destination, and only then boarding the bus. More complex transfers are also reordered. The output is presented as an ordered navigation-step list, so grouping by transport type changes its meaning even though each fragment individually came from the provider.

Suggested fix: use TransitRoutePlan.getNumTotal()/getTotal(i) (and getTotalType where useful) to process the provider's ordered segments. Where those accessors are absent, use the provider's plain-text plan description rather than inventing an order from independent walking/transit arrays. Preserve independent path fragments and escape all returned labels/descriptions. Add a realistic walk → bus → walk → train → walk regression.

Official references: [Baidu reference documenting ordered TransitRoutePlan accessors](https://lbsyun.baidu.com/cms/jsapi/reference/jsapi_reference_3_0.html), [Baidu JSAPI 4.0 route guide using the same BMap service/result family](https://lbsyun.baidu.com/docs/jsapi?title=jsapi4%2Fguide%2Flbs%2Froute).

## Resolved during review: invalid path points previously joined unrelated neighbors

The original pathsFrom filtered invalid coordinates out of a provider path, so [valid A, invalid/missing point, valid B] became a line A→B that the provider had not supplied as a continuous fragment. The latest source now splits the path at invalid coordinates and preserves only fragments with at least two valid points. This prevents invented road bridges. I independently ran the map test file after that change: **15 tests passed in approximately 81 ms**, including the explicit missing-path-point regression. The parent reports the broader frontend suite at 24 passing tests (9 pre-existing + 15 maps).

## Inspected behavior

- Mounting renders local controls/checklists without loading a third-party SDK. SDK and itinerary requests follow the explicit load action; missing-key controls remain disabled and explain the necessary configuration.
- DEMO and MOCK coordinates are discarded before any conversion/provider operation. Names are resolved to candidates, and both endpoints require confirmation before route queries. LIVE coordinate inputs require finite values within range and an explicit supported system. Official AMap gps/baidu and BMap 1/3→5 conversion branches are used.
- Every itinerary row remains represented; unresolved intermediate rows block their neighboring legs instead of causing a shortcut across them. The automatic first-ten-leg budget is explicit, and deferred legs remain individually queryable.
- AMap loading uses its official 2.0 script, private-proxy serviceHost and required plugin callbacks. BMap loading uses its official 4.0 script and BMap namespace. AMap Driving uses its documented four-argument search form; other route services use their callback forms. BMap checks getStatus and reads getPlan/getPath with plain-text descriptions.
- User text and provider step descriptions are escaped before HTML insertion; markers interpolate only internally generated colors/numbers in custom markup. No private security code is embedded in the frontend loader.
- Modal replacement, close button, Escape/cancel and programmatic close invoke the disposer. Abort signals, timeouts and generation/disposed checks stop late callbacks from updating a closed dialog or creating a map after closure. Adapter destruction clears services and overlays and destroys the map when supported.
- Layout defines actual map container heights and a narrow-screen single-column fallback; no material CSS integration issue was identified from source inspection.

## Minor observations

- REMAINING currently slices from the current/next planned row and therefore includes later SKIPPED rows in navigation. ALL can reasonably show historical/skipped records, but labeling the other scope as current/remaining may suggest skipped destinations are excluded.
- AMap's selected-leg fit uses all current markers in setFitView, so selecting a single leg can retain the whole-day zoom rather than focus its two endpoints. Baidu's fit honors the passed endpoint points.

These are lower-impact UI behaviors; neither was treated as a blocker for this security/integration review. Real tile rendering, provider permissions/quotas and live SDK results were not tested because no real keys were provided. That absence is an integration limitation, not evidence of a code defect.
