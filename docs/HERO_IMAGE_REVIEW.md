# Hero image review

Reviewed the new hero-image service, API integration, controller, action wiring, styles, and focused tests. No provider requests were made and no implementation files were changed.

## Finding

- **P2 — Windows readers make refresh/eviction fail and can leave untracked image files.** `backend/app/hero_images.py:95,103–108`: `FileResponse` streams a normal open file, which Windows protects against replacement/deletion. If an image is being served while a refresh selects the same image, `temporary_photo.replace(photo_path)` raises `PermissionError`; a different image fails when cleanup unlinks the previous photo. These errors escape as HTTP 500. During eviction the JSON is removed first, so a locked JPG remains without a record and is never included in future 128-record eviction scans. Reproduced locally with a generated cache record and an open `rb` handle: `_store` raised `PermissionError` / WinError 32, although the new JSON had already become current. Skip writing existing immutable content, defer busy-file deletion without failing a successful store, and sweep generated orphan files after readers release them. Add Windows-compatible coverage for both refresh and eviction with an open reader.

## Other observations

Root follow-up: the reported Windows conflict was reproduced by two failing regression tests, then fixed with immutable-file reuse and deferred orphan cleanup. Refresh and eviction with an open reader now pass; full backend suite165 and frontend76 pass.

The reviewed flow ties accepted photo pages to actual completed DeepSeek search sources, constructs a fixed Pexels CDN destination, validates/decode-checks bounded JPEG data, and returns authenticated local image URLs. The browser waits for decoding and suppresses stale account/trip/city/version/load responses. No additional actionable security or privacy issue was identified in these paths.
