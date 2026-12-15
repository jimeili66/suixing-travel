# Real-map backend review

Reviewed on 2026-11-13. Scope: `backend/app/maps_api.py`, its installation and Referrer-Policy change in application.py, and map capabilities in providers.py. Source and fake-key/MockTransport tests were inspected read-only; only this report was written. No credentials were inspected, modified, or used. No live map/provider calls or unchanged test reruns were performed.

## Verdict

**No Critical or Important security/correctness findings identified in the reviewed backend.** This is a backend review; frontend SDK initialization and real provider authorization/SDK traffic remain integration checks, since the frontend was still being implemented and private credentials were not configured.

The parent reports the four map tests passing and the final full backend suite at **90 tests passing in approximately 5 s**. Map tests cover authenticated config, security-code omission, authenticated proxy, fixed-target/query restrictions, jscode injection, and the HTML referrer policy.

## Inspected safeguards

- Config and proxy both depend on current_user, so anonymous access fails before provider forwarding. Intentionally public browser SDK keys are returned only from authenticated config; security code is not part of that response or public capabilities.
- The proxy accepts only fixed allowlisted relative paths and forwards to fixed HTTPS hosts. The map-style endpoint has its separate official target. Query parameters cannot choose a URL/host/redirect, supply their own security code, or override the configured browser key. Redirect following is disabled and non-200 upstream responses are replaced with generic failures.
- The private code is injected only into the upstream query. Raw occurrences in upstream response bytes are redacted; upstream headers, redirect locations and error bodies are not passed through. HTTP failures return generic messages instead of exception/request details.
- JSONP callback syntax, request-query size, response size, accepted media types, timeouts and per-user request rate are bounded. Cookies or authorization headers from the incoming request are not forwarded upstream. Response bodies are decoded by httpx before being returned, and stale content-encoding/content-length headers are not copied.
- Map settings accept only the three expected names and constrained key characters. Missing or malformed config produces unavailable capabilities/503 with field names rather than secret values. Hot-reading the ignored .env supports the requested later private configuration.
- strict-origin-when-cross-origin preserves the origin needed for provider domain restrictions without sending the full application path/query to cross-origin SDK loads.

## SDK compatibility boundary

The serviceHost prefix and the special v4/map/styles target match the official [AMap JavaScript API 2.0 security-proxy instructions](https://lbs.amap.com/api/javascript-api-v2/guide/abc/jscode). Fixed-path allowlisting is compatible with the listed search/geocode/direction APIs, but it is deliberately narrower than a generic AMap proxy.

The initial allowlist omitted `v3/assistant/coordinate/convert`. After the parent confirmed that the frontend uses official AMap.convertFrom for GPS/Baidu inputs, that endpoint was added and its presence was verified in source. This compatibility issue is resolved. Overseas vector-map proxying remains outside the current China-trip scope. Verify the final frontend's actual request set using fake credentials/MockTransport where possible before claiming real SDK integration is validated.

No actual provider authorization, quota, tile rendering or live SDK compatibility was established by this review. Those limits do not change the reviewed security verdict.
