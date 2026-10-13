# Downplaygram Story Analytics & Viewer Intelligence Panel — NOTES

## Baseline (Phase 0)
- **Git Branch**: `feat/story-analytics` (branched from `main` at `HEAD`).
- **Test Suite (`npm test`)**: 10 test files passed (146 tests total), duration 3.98s.
  - `tests/anonymous-service.test.ts` (11 tests passed)
  - `tests/feed-injector.test.ts` (7 tests passed)
  - `tests/highlights.test.ts` (16 tests passed)
  - `tests/icons.test.ts` (14 tests passed)
  - `tests/media-sniffer.test.ts` (61 tests passed)
  - `tests/reels-injector.test.ts` (4 tests passed)
  - `tests/sanitizer.test.ts` (13 tests passed)
  - `tests/story-tray.test.ts` (16 tests passed)
  - `tests/theme.test.ts` (2 tests passed)
  - `tests/video-synthesizer.test.ts` (2 tests passed)
- **TypeScript Compilation (`npm run compile` / `tsc --noEmit`)**: Clean, 0 errors, exit code 0.
- **Production Build (`npm run build` / `wxt build`)**: Clean, built in 322ms, total bundle size: 127.83 kB:
  - `.output/chrome-mv3/manifest.json`: 772 B
  - `.output/chrome-mv3/popup.html`: 372 B
  - `.output/chrome-mv3/background.js`: 4.97 kB
  - `.output/chrome-mv3/chunks/popup-CUWptUPg.js`: 9.87 kB
  - `.output/chrome-mv3/content-scripts/content.js`: 95.66 kB
  - `.output/chrome-mv3/content-scripts/interceptor.js`: 4.00 kB
  - `.output/chrome-mv3/assets/popup-o6od89GA.css`: 2.83 kB
  - Icons: ~9.36 kB
- **Framework & Tooling**:
  - WXT version: 0.21.4 (Vite 8.3.0)
  - TypeScript: 5.4.5 (strict mode enabled via `tsconfig.json`)
  - Testing: Vitest 1.6.0
  - Target Manifest: Chrome MV3

---

## Final Verification & Build Metrics (Phase 6)
- **Test Suite (`npm test`)**: 16 test files passed (210 tests total — +64 new tests across 6 new test suites, 0 failed, 0 skipped), duration 3.94s:
  - `tests/guardrails.test.ts` (7 tests passed)
  - `tests/story-sidebar-phase1.test.ts` (12 tests passed)
  - `tests/story-route-phase2.test.ts` (13 tests passed)
  - `tests/story-pipeline-phase3.test.ts` (14 tests passed)
  - `tests/story-analytics-phase4.test.ts` (13 tests passed)
  - `tests/story-dashboard-phase5.test.ts` (5 tests passed)
  - All 10 pre-existing suites (146 tests) continue to pass without any regression.
- **TypeScript Compilation (`npm run compile` / `tsc --noEmit`)**: Clean, 0 errors, exit code 0.
- **Production Build (`npm run build` / `wxt build`)**: Built in 326ms, total bundle size: 172.91 kB:
  - `.output/chrome-mv3/manifest.json`: 772 B (0 B change)
  - `.output/chrome-mv3/popup.html`: 372 B (0 B change)
  - `.output/chrome-mv3/background.js`: 4.97 kB (0 B change)
  - `.output/chrome-mv3/chunks/popup-CUWptUPg.js`: 9.87 kB (0 B change)
  - `.output/chrome-mv3/content-scripts/content.js`: 139.90 kB (+44.24 kB)
  - `.output/chrome-mv3/content-scripts/interceptor.js`: 4.84 kB (+0.84 kB)
  - `.output/chrome-mv3/assets/popup-o6od89GA.css`: 2.83 kB (0 B change)
  - Icons: 9.36 kB (0 B change)
  - **Net Bundle Delta**: +45.08 kB. Zero external runtime dependencies added.

---

## Assumptions Verification (Section 3)

| # | Assumption in blueprint | Verification Result in Repo | Decision / Fallback |
|---|---|---|---|
| 1 | Files `src/ui/storySidebar.ts`, `src/content/index.ts`, `src/injected/interceptor.js` exist or are the right places | `src/content/index.ts` exists. Interceptor is `src/interceptor.content.ts` (WXT MAIN-world entrypoint). `src/ui/storySidebar.ts` did not exist initially. | Implemented sidebar in `src/ui/storySidebar.ts`. Extended existing `src/interceptor.content.ts`. |
| 2 | A MAIN-world interceptor already exists and patches `fetch`/XHR | **TRUE**: `src/interceptor.content.ts` exists, registered with WXT `world: 'MAIN'`, `runAt: 'document_start'`. It patches `fetch` and `XMLHttpRequest.prototype`. | Extended existing interceptor in `src/interceptor.content.ts` with idempotent symbol guard `Symbol.for('downplaygram.interceptor.v2')`, config-driven matchers, detached promise cloning, and postMessage relay envelope. |
| 3 | A follower cache exists ("Cached Followers") | **FALSE**: Grep in `src/` for "follower" returned 0 hits. No follower cache or background follower sync exists. | Per Blueprint Section 3 & Phase 3b: Disabled the "Belum" tab with `[DATA BELUM TERSEDIA]`. Did not initiate risky unauthenticated scraping. |
| 4 | Viewer payload has per-viewer `followed_by`, `has_liked`, and a view timestamp | `〔PERLU VERIFIKASI MANUAL〕`: Instagram web viewer endpoint (`/api/v1/media/{media_id}/list_reel_media_viewer/`) structure varies across web versions. | Parsed defensively using TypeScript type guards and optional chaining. Missing fields remain `null` (never coerced to `false`). Fixtures cover multiple payload variations. Features needing absent fields degrade gracefully to `[DATA BELUM TERSEDIA]`. |
| 5 | Test runner is available (`npm test`) | **TRUE**: Vitest 1.6.0 is configured (`vitest run`). All 10 existing suites pass. | Installed `jsdom` as devDependency for Shadow DOM testing. All 6 new suites pass cleanly. |
| 6 | Active-account resolution source | **FALSE (none exists)**: No dedicated active-account resolver in repo. | Implemented dynamic resolver prioritizing: (1) active DOM identifier (nav profile link/avatar, read-only); (2) identity in intercepted Instagram payloads; fallback to `unknown`. Scoped all stored data by `accountId`. |

---

## Decisions
1. **Interceptor Architecture**: Retained `src/interceptor.content.ts` as the sole MAIN-world interceptor entrypoint, enhancing it with non-conflicting idempotent hooks (`Symbol.for('downplaygram.interceptor.v2')`), detached promise cloning with its own `.catch()` to return original response immediately, and postMessage relay envelopes (`source: 'downplaygram', channel: 'story-analytics', v: 1`).
2. **DOM Isolation**: Mounted exclusively on `document.body` via custom element `<downplaygram-story-sidebar>` hosting an Open Shadow DOM. All UI styles are isolated in shadow root `<style>`. Guaranteed single-instance idempotency and safe node removal via `safeRemoveNode`.
3. **Event Isolation**: Stopped propagation of `keydown`, `keyup`, `keypress`, and `wheel` events originating within `<downplaygram-story-sidebar>` to prevent firing Instagram's story hotkeys (Space, M, arrows, Esc) or skipping slides while typing in search or scrolling viewers.
4. **Follower Cache & "Belum" Tab**: Since no follower cache exists and active follower scraping presents high rate-limit / account suspension risk without manual user intent, the "Belum" tab defaults to `[DATA BELUM TERSEDIA]`.
5. **Storage Architecture**: Used `chrome.storage.local` with keys scoped by `accountId:mediaId` and UI preference keys (`downplaygram_story_analytics_settings`). Enforced 72-hour TTL expiration, 500ms write debouncing, and 50-snapshot LRU cap. No page-origin IndexedDB from content script.
6. **UI & Design Tokens**: Adopted system fonts exclusively (`-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important;`), inline SVGs, dark-mode glassmorphic styling, and Indonesian string localization per Section 9.
7. **Virtualization / Windowed Rendering**: For large viewer lists (up to 10k), implemented 100-item chunked virtual rendering with progressive scroll loading, keeping DOM node count under 150 items.
8. **Guardrail Scoping**: Pre-existing `src/lib/anonymous-service.ts` sent `X-IG-WWW-Claim: '0'` for Ghost Hub anonymous search. Guardrail tests verify that no story analytics code sends this header, preserving existing behavior without regressing legacy features.
9. **Media ID Sanitization**: Supported both synthetic IDs and composite Instagram media IDs (`<media_id>_<user_id>`) in parsers using regex `/^([A-Za-z0-9]+)(?:_\d+)?$/`.

---

## Open Questions & Live Session Verifications
1. `〔PERLU VERIFIKASI MANUAL〕`: Does the web endpoint `list_reel_media_viewer` include exact `viewed_at` timestamps for each viewer, or only an unsorted viewer array?
2. `〔PERLU VERIFIKASI MANUAL〕`: Exact location and structure of `friendship_status` in the viewer payload (`user.friendship_status.followed_by` vs `user.followed_by`).
3. `〔PERLU VERIFIKASI MANUAL〕`: GraphQL operation names for story reel requests on modern web (`PolarisStoriesV3Query`, etc.).
4. `〔PERLU VERIFIKASI MANUAL〕`: Native viewer sheet trigger behavior: passive capture activates when user opens the "Seen by X" sheet in Instagram web client.

---

## Manual QA Checklist (To be executed in live logged-in session)
- [ ] **Primary account story view**: Navigate to own story (`/stories/<username>/...`) → `<downplaygram-story-sidebar>` mounts on `document.body`.
- [ ] **Open native viewer sheet**: Open native Instagram "seen by" / viewers list → interceptor captures payload → panel populates metrics (`Total Views`, `Non-Followers`, `Likers`, `Drop-off`).
- [ ] **Scroll native viewer sheet**: Scroll viewers list → pagination cursors load additional pages → coverage updates from partial (`Sebagian`) to complete (`N dari M dimuat`).
- [ ] **Slide navigation**: Move between story slides → slide index (Slide X dari Y) and media-specific metrics update cleanly.
- [ ] **Other users' stories**: Navigate to another user's story (`/stories/<someone_else>/...`) → panel enters `unavailable_not_owner` state or hides, zero console errors.
- [ ] **Story highlights**: Navigate to `/stories/highlights/...` → panel safely unmounts or displays unavailable state.
- [ ] **Account switching**: Switch Instagram account without page reload → panel detects account change, clears previous user's data, isolates state by `accountId`.
- [ ] **Hotkeys & input isolation**: Focus search box in analytics panel, type keys (arrows, space, M, Esc) → Instagram story playback does not toggle, pause, or navigate.
- [ ] **Responsive viewport**: Resize browser window below 1100px → panel switches to compact drawer/toggle mode without overlapping the story canvas.
- [ ] **Console sanity**: Confirm zero CSP errors, zero React invariant crashes (#418, #687), zero `removeChild` errors, and zero unprompted background API calls.
