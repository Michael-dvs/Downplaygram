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

## Final Verification & Build Metrics (Phases 1-6 + Follower Baseline Sync & Avatar Hardening)
- **Test Suite (`npm test`)**: **17 test files passed (215 tests total — +69 new tests across 7 new test suites, 0 failed, 0 skipped)**:
  - `tests/follower-sync.test.ts` (4 tests passed)
  - `tests/guardrails.test.ts` (7 tests passed)
  - `tests/story-analytics-phase4.test.ts` (14 tests passed)
  - `tests/story-sidebar-phase1.test.ts` (12 tests passed)
  - `tests/story-route-phase2.test.ts` (13 tests passed)
  - `tests/story-pipeline-phase3.test.ts` (14 tests passed)
  - `tests/story-dashboard-phase5.test.ts` (5 tests passed)
  - All 10 pre-existing suites (146 tests) continue to pass without any regression.
- **TypeScript Compilation (`npm run compile` / `tsc --noEmit`)**: Clean, 0 errors, exit code 0.
- **Production Build (`npm run build` / `wxt build`)**: Clean build in 328ms, total bundle size: 181.66 kB:
  - `.output/chrome-mv3/manifest.json`: 772 B (0 B change)
  - `.output/chrome-mv3/popup.html`: 372 B (0 B change)
  - `.output/chrome-mv3/background.js`: 4.97 kB (0 B change)
  - `.output/chrome-mv3/chunks/popup-CUWptUPg.js`: 9.87 kB (0 B change)
  - `.output/chrome-mv3/content-scripts/content.js`: 148.65 kB
  - `.output/chrome-mv3/content-scripts/interceptor.js`: 4.84 kB
  - `.output/chrome-mv3/assets/popup-o6od89GA.css`: 2.83 kB (0 B change)
  - Icons: 9.36 kB (0 B change)
  - **Net Bundle Delta**: +53.83 kB (zero external runtime dependencies added).

---

## Assumptions & Solution Verification

| # | Item | Status | Resolution in Codebase |
|---|---|---|---|
| 1 | Safe Follower Baseline Sync Engine | **IMPLEMENTED** | `src/services/followerSync.ts` fetches `/api/v1/friendships/{active_user_id}/followers/` with pagination, 1.5s-2.5s jitter, single-flight locking, 15-min cooldown on 429, and caches to `chrome.storage.local` under `cached_followers_${active_user_id}`. |
| 2 | Unviewed ("Belum") & Non-Followers Calculation | **IMPLEMENTED** | `computeStoryAnalytics` in `src/analytics/storyAnalytics.ts` cross-references `followerCache.ids` and `followerCache.users` to calculate unviewed accounts (`cachedFollowers.filter(f => !viewerPks.has(f.pk))`) and non-followers (`!followerCache.ids.has(viewer.id)`). |
| 3 | Follower Sync UI Action | **IMPLEMENTED** | Added `[ 🔄 Sinkronkan Followers (N) ]` button in sidebar dashboard with live progress indicator (`Menyinkronkan: X/Y...`) and dynamic analytics recalculation. |
| 4 | Avatar CORP Blocked (`ERR_BLOCKED_BY_RESPONSE.NotSameOrigin`) | **RESOLVED** | Removed any `crossorigin` attributes. Added `referrerPolicy = 'no-referrer'` and `referrerpolicy="no-referrer"` before `img.src` is set, with graceful fallback to `<div class="dpg-initials-avatar avatar-fallback">`. |
| 5 | Complete Google Fonts / Mulish Purge | **VERIFIED** | Scanned all files across `src/` and built outputs. Zero occurrences of `fonts.googleapis.com` or `Mulish`. Strict OS-native system font stack enforced: `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important;`. |

---

## Decisions
1. **Follower Baseline Sync Architecture**: Built `src/services/followerSync.ts` strictly obeying Guardrail 4.D. Single-flight promise caching prevents race conditions; 1500ms–2500ms jitter between pages prevents bursting; immediate abort on HTTP 429/5xx stores a 15-minute cooldown timestamp in `chrome.storage.local`.
2. **Follower Data Scoping**: Cached under `cached_followers_${userId}` alongside `last_synced_at` and `total_count`. Loaded dynamically on sidebar initialization so subsequent story views immediately diff against the cached baseline without re-fetching.
3. **Avatar CORP Security**: Instagram's CDN (`fbcdn.net`) blocks cross-origin requests when Origin/Referer headers are included. Setting `referrerpolicy="no-referrer"` explicitly on the `<img>` tag and omitting `crossorigin` attributes instructs Chrome to omit referrer and origin, bypassing CORP restrictions while maintaining initials fallback.
4. **Guardrail-Compliant Identity Resolution**: Did not use `document.cookie` regex for identity resolution. Identity is resolved via intercepted story payloads (`setActiveAccountFromPayload`) and nav profile DOM link/avatar, with on-demand profile info query if numeric ID is missing during sync.
5. **DOM Isolation & Event Protection**: Retained Open Shadow DOM `<downplaygram-story-sidebar>` mounted on `document.body` with event isolation for `keydown`, `keyup`, `keypress`, and `wheel`.

---

## Manual QA Checklist (To be executed in live logged-in session)
- [ ] **Load Unpacked Extension**: Reload extension in Chrome `chrome://extensions`.
- [ ] **Open Own Story**: Open story at `instagram.com/stories/<own_username>/...` → verify sidebar mounts on the right.
- [ ] **Avatar Rendering**: Open viewer sheet → verify avatars render cleanly without `ERR_BLOCKED_BY_RESPONSE.NotSameOrigin` in DevTools console.
- [ ] **Initial Circle Fallback**: For viewers without avatars (or if image fails), verify initial circle (`avatar-fallback`) displays cleanly.
- [ ] **Click "Sinkronkan Followers"**: Click `[ 🔄 Sinkronkan Followers ]` → verify button disables, shows progress (*"Menyinkronkan: 100/410..."*), and finishes with *"Tersinkron (410)"*.
- [ ] **"Belum" Tab**: Verify "Belum" tab displays the remaining followers who haven't viewed the story (e.g. ~292 accounts) with full username, name, and profile pictures.
- [ ] **"Non-Followers" Metric**: Verify "Non-Followers" card and tab show the count of viewers who do not belong to the user's follower list.
- [ ] **CSP Verification**: Check browser console for network/CSP warnings; verify zero requests to `fonts.googleapis.com`.
