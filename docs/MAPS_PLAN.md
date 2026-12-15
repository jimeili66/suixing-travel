# Real SDK map dialogs

Goal: retain the application UI, replace the AMap/Baidu external-link-only actions with optional real interactive SDK map dialogs, itinerary markers, bounded route queries and navigation details.

- [ ] Authenticated browser SDK configuration, environment-only secrets, fixed-destination AMap security proxy.
- [ ] Plain-JS map lifecycle, opt-in provider loading, waypoint resolution, ordered route overlays and steps, failure and missing-key states.
- [ ] DEMO ignores mocked coordinates and resolves names against providers with explicit candidate confirmation; LIVE coordinate systems converted.
- [ ] Test public-vs-secret configuration, authentication, proxy destination restrictions, route/waypoint mapping, partial failures and disposal.
- [ ] Add provider application instructions and local config fields; user supplies credentials privately in .env.
- [ ] Integrate and browser-test absent-key behavior; live map verification depends on actual keys and provider permissions.

No automatic GPS collection, no silent itinerary modification. Browser Key/AK is necessarily sent to the official SDK; AMap securityJsCode remains server-side. No open-ended proxy or arbitrary remote URL.
