# Rest of the network cabinet in `/v1` — implementation plan (O-7, chunk 3)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans
> to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax.

**Goal:** the four areas of the charging-network cabinet that chunk 2 left
behind — staff §47 with crews §48, campaigns §42/§45, marketing content §41,
accounting §46/§54 and the construction funnel §50 — become `/v1` methods, so
an ERP, a till or a partner integration runs a network without a browser
(ТЗ §15 «Авторизация: OAuth 2.0 для пользователей»).

**Architecture:** same as chunk 2. The server actions under
`src/app/[locale]/me/charger-operator/**` are thin wrappers over services that
do their own authorization (`requireNetworkOwner`, `createCampaign`,
`submitContent`, `saveOperatorAccounting`, the lead service). Each route is the
same wrapper with a different hat: `staffUser()` instead of `auth()`, a zod
body, a JSON view, `domainError()` for the service's own exception. No business
rule moves. Where a reader lives only inside a page, it moves into a lib that
both the page and the route call.

**Tech stack:** Next.js 16 route handlers, zod, Prisma, vitest, Playwright.

**Idempotency:** none of these methods moves money or kWh — a repeated call
makes a second draft lead or a second campaign, and the owner deletes it. The
campaign budget is a promise of kWh, not a movement; grants are made by the
charging flow, which has its own key.

## Methods this plan adds

| Method | §ТЗ | Replaces action |
| --- | --- | --- |
| `GET /v1/charger-operators/{id}/employees` | §47 | staff page reader |
| `POST /v1/charger-operators/{id}/employees` | §47 | `inviteStaff` |
| `PATCH /v1/employees/{employeeId}` | §47, §48 | `updateStaffScope`, `saveEmployeeRegions` |
| `DELETE /v1/employees/{employeeId}` | §47 | `dismissStaff` |
| `GET /v1/charger-operators/{id}/crews` | §48 | `readCrews` in the page |
| `POST /v1/charger-operators/{id}/crews` | §48 | `addCrew` |
| `PATCH /v1/crews/{crewId}` | §48 | `saveCrewRegions` |
| `DELETE /v1/crews/{crewId}` | §48 | `dropCrew` |
| `PUT /v1/crews/{crewId}/members/{employeeId}` | §48 | `addMember` |
| `DELETE /v1/crews/{crewId}/members/{employeeId}` | §48 | `dropMember` |
| `GET /v1/campaigns?operatorId=` | §42, §45 | campaigns page reader |
| `POST /v1/campaigns` | §42 | `createCampaignAction` |
| `PATCH /v1/campaigns/{id}` | §42 | `setCampaignStatusAction`, `setCampaignBudgetAction` |
| `GET /v1/marketing/content?operatorId=` | §41 | marketing page reader |
| `POST /v1/marketing/content` | §41 | `submitContentAction` |
| `DELETE /v1/marketing/content/{id}` | §41 | `deleteContentAction` |
| `PUT /v1/charger-operators/{id}/widget-schedule` | §41 | `saveScheduleAction` |
| `GET /v1/charger-operators/{id}/accounting` | §46, §54 | accounting page reader |
| `PUT /v1/charger-operators/{id}/accounting` | §46 | `saveOperatorAccounting` |
| `POST /v1/receipt-claims` | §46 | `fileReceiptClaimAction` |
| `POST /v1/pipeline/{leadId}/notes` | §50 | `noteLeadAction` |
| `PATCH /v1/pipeline/{leadId}` | §50 | `moveLeadAction`, `updateLeadAction`, `lostLeadAction`, `reopenLeadAction` |
| `DELETE /v1/pipeline/{leadId}` | §50 | `deleteLeadAction` |

`GET /v1/pipeline` and `POST /v1/pipeline` already exist (chunk 1 of §50), so
the funnel only grows the per-lead half.

## Tasks

### Task 1 — staff §47 in `/v1`

- [x] Failing test: `src/lib/staff/staff-view.test.ts` — the staff reader the
      page uses, extracted, returns null for a stranger's network.
- [x] `src/lib/staff/staff-view.ts`: `readStaff(operatorId, userId)` →
      employees with role, permissions, point scope, regions; plus the roles
      and the point list the editor needs. Page switches to it.
- [x] Routes: `GET`/`POST /v1/charger-operators/{id}/employees`,
      `PATCH`/`DELETE /v1/employees/{employeeId}`.
- [x] Unit tests for the view; e2e in `tests/e2e/staff-api.spec.ts`.

### Task 2 — crews §48 in `/v1`

- [x] Routes: `GET`/`POST /v1/charger-operators/{id}/crews`,
      `PATCH`/`DELETE /v1/crews/{crewId}`,
      `PUT`/`DELETE /v1/crews/{crewId}/members/{employeeId}`.
- [x] e2e: a crew is created, gets a region, takes a lead, loses a member.

### Task 3 — campaigns §42/§45 in `/v1`

- [x] Failing test for the campaign list view (`readCampaigns`), extracted
      from the page if it is inline there.
- [x] Routes: `GET`/`POST /v1/campaigns`, `PATCH /v1/campaigns/{id}`.
- [x] e2e: a campaign is created as a draft, activated, topped up.

### Task 4 — marketing content §41 in `/v1`

- [x] Routes: `GET`/`POST /v1/marketing/content`,
      `DELETE /v1/marketing/content/{id}`,
      `PUT /v1/charger-operators/{id}/widget-schedule`.
- [x] e2e: content is submitted for moderation and withdrawn.

### Task 5 — accounting §46/§54 in `/v1`

- [x] Routes: `GET`/`PUT /v1/charger-operators/{id}/accounting`,
      `POST /v1/receipt-claims`.
- [x] e2e: requisites are saved and read back; a claim is filed.

### Task 6 — construction funnel §50 in `/v1`

- [x] Routes: `PATCH`/`DELETE /v1/pipeline/{leadId}`,
      `POST /v1/pipeline/{leadId}/notes`.
- [x] e2e: a lead moves a stage, takes a note, is lost and reopened.

### Task 7 — catalogue and tracker

- [x] `docs/integration/api-catalogue.md`: new section 1.20 for staff, crews,
      campaigns, marketing, accounting and the funnel; 1.18 recount.
- [x] `inbox/TZ-STATUS.md`: O-7 progress, journal entry.
- [x] Full suite + e2e on the live build before the report.

### Beyond the plan, done in the same run

The owner said "выполняй всё, дальше всё по очереди", so three more areas of
O-7 went the same way:

- [x] Task 8 — producer cabinet: sale rules §30, meter key revoke, alert
      clearing US-29, notification thresholds §30, widget panels §30/§31,
      producer card §12 (`src/lib/producers/producer-card.ts`).
- [x] Task 9 — build requests §50 and claims from both sides
      (`src/lib/build/request-service.ts`, `src/lib/build/match-service.ts`).
- [x] Task 10 — contractor cabinet (`src/lib/contractors/contractor-service.ts`);
      the field set, written twice with a "keep in sync" note, became one.

Left for the next run: the platform admin area, and sign-in / registration in
`/v1` — the latter needs a design decision first (a password endpoint is a new
door: rate limiting, lockout, the §47 second factor as a step).
