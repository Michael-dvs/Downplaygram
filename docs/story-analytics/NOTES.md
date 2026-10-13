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

## Assumptions Verification (Section 3)

| # | Assumption in blueprint | Verification Result in Repo | Decision / Fallback |
|---|---|---|---|
| 1 | Files `src/ui/storySidebar.ts`, `src/content/index.ts`, `src/injected/interceptor.js` exist or are the right places | `src/content/index.ts` exists. Interceptor is `src/interceptor.content.ts` (WXT MAIN-world entrypoint). `src/ui/storySidebar.ts` does not exist yet. | Implement sidebar in `src/ui/storySidebar.ts`. Extend existing `src/interceptor.content.ts`. |
| 2 | A MAIN-world interceptor already exists and patches `fetch`/XHR | **TRUE**: `src/interceptor.content.ts` exists, registered with WXT `world: 'MAIN'`, `runAt: 'document_start'`. It patches `fetch` and `XMLHttpRequest.prototype`. | Extend existing interceptor in `src/interceptor.content.ts` with idempotent symbol guard `Symbol.for('downplaygram.interceptor.v2')`, config-driven matchers, and postMessage relay envelope. |
| 3 | A follower cache exists ("Cached Followers") | **FALSE**: Grep in `src/` for "follower" returned 0 hits. No follower cache or background follower sync exists. | Per Blueprint Section 3 & Phase 3b: Disable the "Belum" tab with `[DATA BELUM TERSEDIA]` unless opted-in via guarded single-flight rate-limited sync, or retain `[DATA BELUM TERSEDIA]` until verified. |
| 4 | Viewer payload has per-viewer `followed_by`, `has_liked`, and a view timestamp | `〔PERLU VERIFIKASI MANUAL〕`: Instagram web viewer endpoint (`/api/v1/media/{media_id}/list_reel_media_viewer/`) structure varies across web versions. | Parse defensively using TypeScript type guards and optional chaining. Missing fields remain `null` (never coerced to `false`). Fixtures cover multiple payload variations. Features needing absent fields degrade gracefully to `[DATA BELUM TERSEDIA]`. |
| 5 | Test runner is available (`npm test`) | **TRUE**: Vitest 1.6.0 is configured (`vitest run`). All 10 existing suites pass. | Use existing Vitest configuration. Add unit tests for analytics, safe removal, lifecycle, and guardrails. |
| 6 | Active-account resolution source | **FALSE (none exists)**: No dedicated active-account resolver in repo. | Implement dynamic resolver prioritizing: (1) active DOM identifier (nav profile link/avatar, read-only); (2) identity in intercepted Instagram payloads; fallback to `unknown`. Scoped by `accountId`. |

---

## Decisions
1. **Interceptor Location**: Retain `src/interceptor.content.ts` as the sole MAIN-world interceptor entrypoint, enhancing it with non-conflicting idempotent hooks (`Symbol.for('downplaygram.interceptor.v2')`), detached promise cloning, and postMessage relay envelopes (`downplaygram / story-analytics / v1`).
2. **DOM Isolation**: Mount exclusively on `document.body` via custom element `<downplaygram-story-sidebar>` hosting an Open Shadow DOM. All UI styles are isolated in shadow root `<style>`.
3. **Follower Cache & "Belum" Tab**: Since no follower cache exists and active follower scraping presents high rate-limit risk without manual user intent, the "Belum" tab defaults to `[DATA BELUM TERSEDIA]`. An explicit manual sync option can be provided following Guardrail D constraints.
4. **Storage Architecture**: Use `chrome.storage.local` with keys scoped by `accountId:mediaId` and UI preference keys (`downplaygram_story_analytics_settings`). No page-origin IndexedDB from content script.
5. **UI & Design Tokens**: Adopt system fonts exclusively (`-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important;`), inline SVGs, dark-mode glassmorphic styling, and Indonesian string localization per Section 9.

---

## Open Questions
1. `〔PERLU VERIFIKASI MANUAL〕`: Does the web endpoint `list_reel_media_viewer` include exact `viewed_at` timestamps for each viewer, or only an unsorted viewer array?
2. `〔PERLU VERIFIKASI MANUAL〕`: Exact location and structure of `friendship_status` in the viewer payload (`user.friendship_status.followed_by` vs `user.followed_by`).
3. `〔PERLU VERIFIKASI MANUAL〕`: GraphQL operation names for story reel requests on modern web (`PolarisStoriesV3Query`, etc.).

---

## Manual QA Checklist (To be executed in live logged-in session)
- [ ] **Primary account story view**: Navigate to own story → `<downplaygram-story-sidebar>` mounts on `document.body`.
- [ ] **Open native viewer sheet**: Open native Instagram "seen by" / viewers list → interceptor captures payload → panel populates metrics.
- [ ] **Scroll native viewer sheet**: Scroll viewers list → pagination cursors load additional pages → coverage updates from partial to complete.
- [ ] **Slide navigation**: Move between story slides → slide index (Slide X dari Y) and media-specific metrics update.
- [ ] **Other users' stories**: Navigate to another user's story (`/stories/<username>/...`) → panel enters `unavailable_not_owner` state or hides, zero console errors.
- [ ] **Story highlights**: Navigate to `/stories/highlights/...` → panel safely unmounts or displays unavailable state.
- [ ] **Account switching**: Switch Instagram account without page reload → panel detects account change, clears previous user's data, isolates state by accountId.
- [ ] **Hotkeys & input isolation**: Focus search box in analytics panel, type keys (arrows, space, M, Esc) → Instagram story playback does not toggle, pause, or navigate.
- [ ] **Responsive viewport**: Resize browser window below 1100px → panel switches to compact drawer/toggle mode without overlapping the story canvas.
- [ ] **Console sanity**: Confirm zero CSP errors, zero React invariant crashes (#418, #687), zero `removeChild` errors, and zero unprompted background API calls.
