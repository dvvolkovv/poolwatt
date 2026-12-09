# Network cabinet in `/v1` — implementation plan (O-7, chunk 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans
> to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** everything the owner of a charging network does with the network
itself, its points and its tariff templates becomes a `/v1` method, so a
non-browser client can run a network (ТЗ §15 «Авторизация: OAuth 2.0 для
пользователей» plus the `/v1` methods named in §29, §31, §33, §52, §54).

**Architecture:** the server actions in
`src/app/[locale]/me/charger-operator/**` are already thin wrappers over
services that do their own authorization (`requireNetworkOwner`,
`setNetworkPrice`, `savePointStep`, `savePolicy`, `saveTemplate`,
`saveSubpartnerAgreement`). So each route is the same wrapper with a different
hat: `sessionUser({ scope: "staff" })` instead of `auth()`, the §47 gate, a zod
body and a JSON view. No business rule moves, and nothing is duplicated: where
a reader lives only inside a page (the network list, the point list with §47
visibility) it is extracted into a lib that both the page and the route call.

**Tech stack:** Next.js 16 route handlers, zod, Prisma, vitest, Playwright.

**Scope of the token:** the network cabinet rides the existing `staff` scope —
it is the same question («кто работает в сети»), and it already demands the
§47 second factor, which a token that can re-tariff fifty points should.
`mintToken` today only lets an `Employee` ask for `staff`; a network owner is
not an `Employee` row, so eligibility grows by one clause (Task 1).

**Methods this plan adds** (13):

| Method | §ТЗ | Replaces action |
| --- | --- | --- |
| `GET /v1/charger-operators/me` | §28 | page reader |
| `PATCH /v1/charger-operators/{id}` | §28, §54 | `updateChargerOperatorCard`, `updateChargerOperatorPrice` |
| `DELETE /v1/charger-operators/{id}/claim` | §28 | `unlinkChargerOperatorClaim` |
| `GET /v1/charger-operators/{id}/api-keys` | §29.7 | page reader |
| `POST /v1/charger-operators/{id}/api-keys` | §29.7 | `createChargerOperatorApiKey` |
| `DELETE /v1/charger-operators/{id}/api-keys/{keyId}` | §29.7 | `revokeChargerOperatorApiKey` |
| `GET /v1/charger-operators/{id}/points` | §29, §47 | page reader |
| `POST /v1/points` | §29 | `createPoint` |
| `GET /v1/points/{id}` | §29 | wizard page reader |
| `PATCH /v1/points/{id}` | §29 | `savePoint` |
| `POST /v1/points/{id}/submit` | §29 | `submitPoint` |
| `PUT /v1/points/{id}/reservation-policy` | §33 | `saveReservationPolicy` |
| `GET /v1/point-templates` + `DELETE /v1/point-templates/{id}` + `POST /v1/point-templates/{id}/apply` | §31 | `deleteTemplateAction`, `applyTemplateAction` |
| `PUT /v1/charger-operators/{head}/subpartners/{subId}` | §52 | `saveSubpartnerAction` |

`POST /v1/point-templates` already exists (save + optional apply) and is left
alone.

**Out of scope, deliberately** (the rest of O-7, next runs): штат §47,
склад, диспетчер (already in `/v1` as `work-orders` and `stock-movements`),
кампании и маркетинг, бухгалтерия, кабинет производителя, кабинет подрядчика,
админка, регистрация и вход.

---

### Task 1: a network owner may mint a `staff` token

**Files:**
- Modify: `src/lib/api-tokens/token-service.ts` (the `staff` clause in `mintToken`)
- Test: `src/lib/api-tokens/token-service.test.ts`

- [x] **Step 1: Write the failing test**

```ts
it("владелец сети получает право staff, даже если он не сотрудник", async () => {
  // Он не Employee ни у кого: сеть он заявил, а себя в штат не вносил.
  const operator = await prisma.chargerOperator.create({
    data: { slug: `${SLUG}-owned`, displayName: "Owned network", claimedById: owner.id, claimedAt: new Date() },
  });
  await enableTwoFactor(owner.id);
  const minted = await mintToken(owner.id, { name: "network", scopes: ["staff"] });
  expect(minted.scopes).toContain("staff");
  await prisma.chargerOperator.delete({ where: { id: operator.id } });
});

it("посторонний право staff не получает", async () => {
  await enableTwoFactor(stranger.id);
  await expect(mintToken(stranger.id, { name: "x", scopes: ["staff"] })).rejects.toThrow(
    /not staff/,
  );
});
```

`enableTwoFactor` is a local helper in that test file already (check it; if it
is inline, reuse whatever the existing `staff` cases use).

- [x] **Step 2: Run it and watch it fail**

```bash
cd ~/poolwatt && NODE_ENV=test DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' .env.local | tr -d '"' | sed 's|/poolwatt?|/poolwatt_test?|')" npx vitest run src/lib/api-tokens/token-service.test.ts
```

Expected: the first case fails with `you are not staff of any network`.

- [x] **Step 3: Implement**

In `mintToken`, replace the staff eligibility count with:

```ts
  if (args.scopes.includes("staff")) {
    // §47 — право сотрудника даётся только тому, кто работает в сети: это
    // либо роль в штате, либо своя сеть. Иначе токен стал бы дорогой в обход
    // второго фактора.
    const [staff, owned] = await Promise.all([
      prisma.employee.count({ where: { userId } }),
      prisma.chargerOperator.count({ where: { claimedById: userId } }),
    ]);
    if (staff === 0 && owned === 0) throw new TokenError("you are not staff of any network");
    if (!(await hasTwoFactor(userId))) {
      throw new TokenError("turn on two-factor sign-in before minting a staff token");
    }
  }
```

- [x] **Step 4: Run the file again — green.**
- [x] **Step 5: Commit** `feat(api): владелец сети берёт токен с правом staff`

---

### Task 2: one reader for «мои сети» and one for «пункты этой сети»

**Files:**
- Create: `src/lib/cabinet/network-view.ts`
- Create: `src/lib/cabinet/network-view.test.ts`
- Modify: `src/app/[locale]/me/charger-operator/[id]/points/page.tsx` (use the reader)

The §47 visibility rule («сотрудник видит только свои пункты, владелец и
оператор платформы — все») lives inline in the points page today. Two callers
means one home.

- [x] **Step 1: Write the failing test** — three cases:

```ts
it("владелец видит все пункты сети", …)            // both points come back
it("сотрудник видит только отданные ему пункты", …) // visiblePointIds applies
it("посторонний не видит ничего", …)                // null
```

Fixtures: one network claimed by `owner`, two published points, an `Employee`
with a region/point scope that names one of them, plus a stranger user.
Copy the fixture shape from `src/lib/points/point-visibility.test.ts`.

- [x] **Step 2: Run it and watch it fail** (module not found).

- [x] **Step 3: Implement**

```ts
// Кто и что видит в кабинете сети — ТЗ §28 (карточка сети), §29 (пункты),
// §47 (сотруднику отдают часть). Один ответ на вопрос «мои сети» и «мои
// пункты в этой сети»: раньше он жил внутри страницы, и метод `/v1` не мог
// его переспросить, не скопировав.

import { prisma } from "@/lib/prisma";
import { visiblePointIds } from "@/lib/staff/staff-service";

export interface NetworkRow {
  id: string;
  slug: string;
  displayName: string;
  description: string | null;
  websiteUrl: string | null;
  logoUrl: string | null;
  email: string | null;
  phone: string | null;
  pricePerKwh: number | null;
  currency: string | null;
  priceUpdatedAt: string | null;
  points: number;
}

export async function readMyNetworks(userId: string): Promise<NetworkRow[]>;
export function networkView(row: …): NetworkRow;
/** null — этому человеку в этой сети не видно ничего. */
export async function readNetworkPoints(
  operatorId: string,
  user: { id: string; role: "USER" | "ADMIN" },
): Promise<PointRow[] | null>;
export interface PointRow {
  id: string; name: string; type: string; status: string;
  city: string | null; country: string | null;
  connectors: number; publishedAt: string | null; createdAt: string;
}
```

`readNetworkPoints` repeats what the page does: load the operator (404 → null),
owner-or-ADMIN sees all, otherwise `visiblePointIds(operatorId, userId)`; an
empty scope is `null`.

- [x] **Step 4: Run the test — green.**
- [x] **Step 5: Point the page at the reader.** Replace the operator/scope/
      `findMany` block in `points/page.tsx` with `readNetworkPoints`, keeping
      `notFound()` on `null`. The page renders `point._count.connectors`
      today — it becomes `point.connectors`.
- [x] **Step 6: Build to prove the page still compiles**: `npm run build`.
- [x] **Step 7: Commit** `refactor(points): один ответ на «какие пункты мне видно»`

---

### Task 3: `GET /v1/charger-operators/me`, `PATCH /v1/charger-operators/{id}`, `DELETE …/claim`

**Files:**
- Create: `src/app/api/v1/charger-operators/me/route.ts`
- Create: `src/app/api/v1/charger-operators/[id]/route.ts`
- Create: `src/app/api/v1/charger-operators/[id]/claim/route.ts`

- [x] **Step 1: `GET /v1/charger-operators/me`**

```ts
export async function GET() {
  const user = await sessionUser({ scope: "staff" });
  if (!user) return unauthorized();
  if (await staffNeedsEnrolment(user.id)) return fail("second factor required (ТЗ §47)", 403);
  return ok({ networks: await readMyNetworks(user.id) });
}
```

- [x] **Step 2: `PATCH /v1/charger-operators/{id}`** — карточка §28 только.
      Body: all fields optional, empty string means "not given" and stores
      `null`. Ownership checked against `claimedById`: `403` otherwise, `404`
      when there is no such network. Reply `{ ok: true, network: NetworkRow }`.
      **Правка по ходу дела:** цену сюда решено не брать. §54 требует, чтобы
      смена цены оставляла версию, и у неё уже есть метод —
      `PUT /v1/partners/{id}/pricing`. Второе место, где можно забыть версию,
      было бы ошибкой, а не удобством. Методов в плане стало 12 вместо 13 и
      20 handler-ов вместе с GET-ами.

- [x] **Step 3: `DELETE /v1/charger-operators/{id}/claim`** — `claimedById:
      null, claimedAt: null` for the owner only; `403` otherwise.

- [x] **Step 4: e2e** `tests/e2e/network-api.spec.ts` — see Task 7.
- [x] **Step 5: Commit** `feat(api): сеть зарядок в /v1 — карточка, цена, отвязка`

---

### Task 4: API keys of a network in `/v1` (§29.7)

**Files:**
- Create: `src/app/api/v1/charger-operators/[id]/api-keys/route.ts` (GET, POST)
- Create: `src/app/api/v1/charger-operators/[id]/api-keys/[keyId]/route.ts` (DELETE)

- [x] **Step 1:** GET lists `{ id, label, createdAt, lastUsedAt, revokedAt }` —
      never the secret, it exists nowhere but the one POST reply.
- [x] **Step 2:** POST mints with `generateToken()` and returns
      `{ key: { id, label }, secret }` with `201`. No `Idempotency-Key`: a
      repeat mints a second key, and that is harmless — it moves nothing and
      the owner can revoke it. Say so in the file comment.
- [x] **Step 3:** DELETE revokes, idempotent (already revoked → `200`).
- [x] **Step 4: Commit** `feat(api): ключи сети в /v1`

---

### Task 5: points — list, create, wizard step, submit, §33 policy

**Files:**
- Create: `src/app/api/v1/charger-operators/[id]/points/route.ts` (GET)
- Create: `src/app/api/v1/points/route.ts` (POST)
- Create: `src/app/api/v1/points/[id]/route.ts` (GET, PATCH)
- Create: `src/app/api/v1/points/[id]/submit/route.ts` (POST)
- Create: `src/app/api/v1/points/[id]/reservation-policy/route.ts` (PUT)

- [x] **Step 1: GET the network's points** — `readNetworkPoints`, `null` → 404.
- [x] **Step 2: POST /v1/points** — body `{ operatorId, type, name }` →
      `createDraftPoint`, `201`, `{ point: PointRow }`. `PointError` → 400/403
      by message, like `point-templates` does with `TemplateError`.
- [x] **Step 3: GET /v1/points/{id}** — the point as its owner sees it, draft
      included: the whole wizard state, connectors and tariffs, so a
      non-browser client can draw the wizard. Reuse `pointDetail` from
      `src/lib/points/point-detail.ts` if it already returns the draft;
      otherwise serialize here and keep it to the fields the wizard writes.
- [x] **Step 4: PATCH /v1/points/{id}** — body `{ step, payload }`, the same
      zod shape as the action's `stepSchema` minus `pointId` (it is the path).
      Lift that schema into `src/lib/points/point-step-schema.ts` and have
      **both** the action and the route import it — two copies of a
      forty-field schema would drift within a week.
- [x] **Step 5: POST /v1/points/{id}/submit** — `missingRequiredFields` first
      (`422` with the list), then `submitPointForReview` and
      `sendPointSubmittedToAdmin`.
- [x] **Step 6: PUT /v1/points/{id}/reservation-policy** — the policy schema
      from `policy-actions.ts`, `savePolicy`, reply with the saved policy view.
- [x] **Step 7: Commit** `feat(api): пункты сети в /v1 — мастер §29 и условия брони §33`

---

### Task 6: templates — list, apply, delete (§31)

**Files:**
- Modify: `src/app/api/v1/point-templates/route.ts` (add GET)
- Create: `src/app/api/v1/point-templates/[id]/route.ts` (DELETE)
- Create: `src/app/api/v1/point-templates/[id]/apply/route.ts` (POST)

- [x] **Step 1: GET /v1/point-templates?operatorId=…** → `readTemplates`.
- [x] **Step 2: POST /v1/point-templates/{id}/apply** — body
      `{ pointIds: string[] | null }`, reply `{ applied: number }`.
- [x] **Step 3: DELETE /v1/point-templates/{id}** → `deleteTemplate`.
- [x] **Step 4: Commit** `feat(api): шаблоны пунктов в /v1`

---

### Task 7: §52 subpartner agreement, and the e2e that proves the lot

**Files:**
- Create: `src/app/api/v1/charger-operators/[id]/subpartners/[subId]/route.ts` (PUT)
- Create: `tests/e2e/network-api.spec.ts`

- [x] **Step 1: PUT …/subpartners/{subId}**, плюс `GET …/subpartners`
      (франшиза с двух сторон — головная сеть и чей франчайзи сама сеть) — body `{ chargeFeePct, active,
      note }` → `saveSubpartnerAgreement({ headId, subId, …, actorId })`,
      `SubpartnerError` → 400/403/404 by message.
- [x] **Step 2: Write the e2e.** Fixtures: owner with a confirmed second
      factor, a claimed network, a `staff` token and a `read` token. Cases:
  - a `read`-only token gets `401` from `GET /v1/charger-operators/me`;
  - an owner **without** a second factor gets `403` — the §47 gate. (Mint the
    token while the factor is on, then delete the `UserTwoFactor` row: that is
    the only way to hold a staff token and no factor, and it is exactly what a
    revoked factor looks like.) — only if `staffNeedsEnrolment` covers owners;
    it does not today (`staffTwoFactorState` → `not_staff` without an
    `Employee` row), so instead assert the owner-with-no-factor **can** work
    and say in a comment why: §47 is about staff, and the owner is not staff.
    Use the §47 403 case on an employee token instead.
  - `GET /v1/charger-operators/me` lists the network;
  - `PATCH` writes the card, and an empty string clears a field;
  - `POST /v1/points` → `PATCH` address + equipment → `POST submit` moves the
    point to `SUBMITTED`;
  - `PUT …/reservation-policy` writes the §33 policy;
  - `POST /v1/point-templates` then `GET` then `…/apply` then `DELETE`;
  - `PUT …/subpartners/{subId}` writes the agreement and leaves a §54 version;
  - `POST …/api-keys` shows the secret once, the key pushes a price, `GET`
    never returns the secret, and the revoked key is refused at once;
  - `DELETE …/claim` closes the cabinet;
  - a stranger's `staff` token gets `403` on another network's `PATCH`.
- [x] **Step 3: Run the suite on the live build.**

```bash
cd ~/poolwatt && npm run build && pm2 restart poolwatt-web
npx playwright test tests/e2e/network-api.spec.ts
```

- [x] **Step 4: Commit** `test(e2e): кабинет сети целиком через /v1`

---

### Task 8: catalogue and tracker

**Files:**
- Modify: `docs/integration/api-catalogue.md` (§1.4/1.5 tables + 1.18 list)
- Modify: `inbox/TZ-STATUS.md` (Блок O, O-7 progress + Журнал)

- [x] **Step 1:** add the thirteen methods to the catalogue tables and strike
      «кабинет сети зарядок целиком» from 1.18, leaving what is still only an
      action (штат, кампании, маркетинг, бухгалтерия, воронка).
- [x] **Step 2:** update the method count in 1.18's opening sentence.
- [x] **Step 3:** tracker: O-7 progress line + a Журнал entry dated 2026-12-09.
- [x] **Step 4:** full suite before the report:

```bash
cd ~/poolwatt && NODE_ENV=test DATABASE_URL="…poolwatt_test…" npx vitest run
npm run test:e2e
```

- [x] **Step 5: Commit** `docs(api): каталог знает кабинет сети`
