# Mobile app on three tabs — implementation plan

> **For agentic workers:** steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** rebuild the §22 phone shell to the colour mockup the owner approved
(`docs/superpowers/specs/assets/2026-12-06-mobile-three-tabs-mockup.html`):
three tabs at the bottom (Главная, Зарядка, Биржа), the profile behind the
avatar circle in the header, the wallet folded into the home screen, every
destination a tile — and ship the result to TestFlight.

**Architecture:** the shell stays a Next.js section under `/[locale]/app`
served to the Capacitor shells. What a screen *shows* is decided by pure
modules under `src/lib/mobile/` (unit-tested), what it *reads* stays the
existing readers (`readShellContext`, `readWallets`, `readWalletHistory`,
`readOrderBook`, …) — no new domain logic, no new tables.

**Tech stack:** Next.js 16 App Router, next-intl v4, Tailwind v4, vitest,
Playwright (`*.mobile.spec.ts` project), Capacitor + fastlane for iOS.

---

### Task 1: three tabs, profile out of the bar

**Files:**
- Modify: `src/lib/mobile/tabs.ts`, `src/lib/mobile/tabs.test.ts`
- Modify: `src/components/mobile/tab-bar.tsx`

- [ ] Step 1: rewrite the `visibleTabs` cases in `tabs.test.ts`: every visitor
      and every account gets exactly `["home", "charge", "exchange"]`; the bar
      never holds the wallet, the hub or the profile.
- [ ] Step 2: run `npx vitest run src/lib/mobile/tabs.test.ts` — expect FAIL.
- [ ] Step 3: narrow `MobileTab` to `"home" | "charge" | "exchange"`, cut
      `TAB_HREF` to those three, point the glyphs at ⌂ ⌁ ⇅ in `tab-bar.tsx`.
- [ ] Step 4: run the test — expect PASS. `npx tsc --noEmit` for the fallout.
- [ ] Step 5: commit.

### Task 2: the header with the avatar, and the profile board module

**Files:**
- Create: `src/lib/mobile/profile-board.ts`, `src/lib/mobile/profile-board.test.ts`
- Create: `src/components/mobile/app-header.tsx`
- Modify: `src/components/mobile/screen.tsx` (a `TabScreen` variant)

- [ ] Step 1: write `profile-board.test.ts` — `profileGroups(caps)` returns the
      mockup's groups in order (`account`, `documents`, `money`, `business`,
      `work`, `support`), the `work` group only for a staff member, the operator
      panel first of all, and every gated tile (`identity`, `crypto`, `iban`,
      `card`) marked `gated` with the reason key.
- [ ] Step 2: run it — expect FAIL (module missing).
- [ ] Step 3: write `profile-board.ts`: `ProfileTile {key, glyph, href, gated?}`
      and `profileGroups(caps, env)` reading `ibansOpen` for the account tile.
- [ ] Step 4: run — PASS.
- [ ] Step 5: `app-header.tsx` — avatar circle (first letter, link to
      `/app/profile`), §20 chip, red dot when `unread > 0`; `TabScreen` renders
      the header, an optional `h1` and the padding that clears the bar.
- [ ] Step 6: commit.

### Task 3: the profile screen is the board

**Files:**
- Modify: `src/app/[locale]/app/profile/page.tsx`
- Modify: `src/app/[locale]/app/more/page.tsx` (redirect to the profile)
- Modify: the e2e specs that open `/app/more`

- [ ] Step 1: extend `tests/e2e/mobile-shell.mobile.spec.ts` — the avatar opens
      the profile, the profile lists the account group and the sign-out tile,
      a gated tile is dimmed and says what it waits for.
- [ ] Step 2: run `npx playwright test mobile-shell` — expect FAIL.
- [ ] Step 3: render the groups with `MobileBoard`/`MobileTile`; `/app/more`
      becomes a permanent redirect to `/app/profile`.
- [ ] Step 4: re-point `/app/more` in the other mobile specs to `/app/profile`;
      run them — PASS.
- [ ] Step 5: commit.

### Task 4: the charge tab — QR, what to find, what is near

**Files:**
- Create: `src/lib/mobile/charge-board.ts`, `src/lib/mobile/charge-board.test.ts`
- Modify: `src/app/[locale]/app/charge/page.tsx`
- Modify: `src/components/mobile/charge-entry.tsx`

- [ ] Step 1: `charge-board.test.ts` — `chargeTiles(caps)` gives map, route,
      bookings, favorites, roaming, complaint in that order; a visitor gets
      only map and route.
- [ ] Step 2: run — FAIL. Step 3: write the module. Step 4: run — PASS.
- [ ] Step 5: the page: two big tiles (scan / type a code), the board, then the
      nearby list; the live session still displaces everything.
- [ ] Step 6: e2e in `tests/e2e/mobile-charge.mobile.spec.ts` for the board, no
      overflow at 360 and 412 (`tests/e2e/overflow.ts`). Commit.

### Task 5: the home screen holds the wallet

**Files:**
- Modify: `src/app/[locale]/app/page.tsx`
- Modify: `src/app/[locale]/app/wallet/page.tsx` (redirect, keeps receipts)
- Create: `src/components/mobile/zone-strip.tsx`
- Modify: `tests/e2e/mobile-wallet.mobile.spec.ts`

- [ ] Step 1: re-point `mobile-wallet.mobile.spec.ts` at `/ru/app` (balance,
      buy-ahead, the history filters, the receipt row) and add the zone strip
      and the gifts/receipts tiles.
- [ ] Step 2: run — FAIL.
- [ ] Step 3: move the wallet body into the home page: balance, buy-ahead
      quotes, zone strip (spot per zone + Green Index), gifts and receipts
      tiles, history with filters at `?kind=`; `/app/wallet` redirects to
      `/app` keeping the query.
- [ ] Step 4: run — PASS. Commit.

### Task 6: the exchange tab for everyone

**Files:**
- Modify: `src/app/[locale]/app/exchange/page.tsx`
- Modify: `tests/e2e/mobile-exchange.mobile.spec.ts`

- [ ] Step 1: e2e — a visitor sees the zone strip and the book but no ticket; a
      prosumer sees the "моя станция" line; the listing tiles are dimmed.
- [ ] Step 2: run — FAIL.
- [ ] Step 3: drop the redirect, guard the signed-in reads, add the zone strip,
      the station line and the dim listing tiles.
- [ ] Step 4: run — PASS. Commit.

### Task 7: a complaint needs a point

**Files:**
- Create: `src/lib/points/recent-points.ts` + test
- Create: `src/app/[locale]/app/complaint/page.tsx`

- [ ] Step 1: test `readRecentChargedPoints(userId)` — the points this person
      charged at, newest first, each point once.
- [ ] Step 2: run — FAIL. Step 3: write it. Step 4: run — PASS.
- [ ] Step 5: the screen lists them, each row linking to `/c/{id}/report`, plus
      a tile to the map. Commit.

### Task 8: words

**Files:** `messages/en.json`, `messages/ru.json`, `messages/sk.json`, then
`npx tsx scripts/translate-messages.ts`

- [ ] Step 1: add every new key to en/ru/sk.
- [ ] Step 2: run the dictionary completeness test.
- [ ] Step 3: run the translation script for the other 27 languages. Commit.

### Task 9: green, built, shipped

- [ ] Step 1: `NODE_ENV=test DATABASE_URL=…poolwatt_test npx vitest run`.
- [ ] Step 2: `npm run build && pm2 restart poolwatt-web`.
- [ ] Step 3: `npm run test:e2e`.
- [ ] Step 4: `/home/dv/bin/mac-ios --lane release_testflight`.
- [ ] Step 5: check `internalBuildState=IN_BETA_TESTING` on the Mac.
- [ ] Step 6: commit, push, update `inbox/TZ-STATUS.md`, report to the owner.
