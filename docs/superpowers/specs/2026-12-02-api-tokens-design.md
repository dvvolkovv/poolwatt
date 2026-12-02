# Access tokens for people — ТЗ §15

Status: design, 2026-12-02. Related: ТЗ §15 «Авторизация: OAuth 2.0 для
пользователей, API-ключи с подписью HMAC для оборудования и партнёров»,
`docs/integration/api-catalogue.md` sections 0 and 1.18.

## What is missing

§15 names two kinds of credential. Equipment has its own: an asset key with an
HMAC signature (`AssetApiKey`, `equipment-signature.ts`). A **person** has
only an Auth.js cookie session. Anything that is not a browser — the iOS and
Android shells speak to the site, so they are fine, but CarPlay (§36–39), a
Telegram mini-app, a partner's own integration, a script a producer writes —
cannot sign in at all.

## Decision

**A personal access token, not an OAuth 2.0 authorization server.**

§15 says "OAuth 2.0", and the honest reading is: a bearer token in an
`Authorization` header, which is what every OAuth client ends up sending. What
we are *not* building yet is the authorization-code dance with third-party
client registration, consent screens and refresh-token rotation. That exists to
let **somebody else's** app act on a person's behalf, and nobody has asked for
one: the owner has no third-party integrator today, and a consent screen for an
app that does not exist is furniture. When one appears, the token store below is
what the code flow would mint into, so nothing has to be unpicked.

What ships:

- `POST /v1/auth/tokens` — a signed-in person mints a token with a name, a
  scope list and an optional expiry. The secret is shown once; only a SHA-256
  of it is stored, as with equipment keys and `ChargerOperatorApiKey`.
- `GET /v1/auth/tokens`, `DELETE /v1/auth/tokens/{id}` — see and revoke.
- `Authorization: Bearer pwt_user_…` accepted everywhere `sessionUser()` is
  accepted. One function changes, so no route can be forgotten.
- Scopes, because a token for a car dashboard has no business moving money:
  `read` (balances, points, own history), `charge` (start and stop a session),
  `trade` (orders), `book` (reservations), `staff` (work orders, warehouse,
  chat). A token carries a subset; a route asks for what it needs.
- A token never carries more than its holder: §47 staff rights and §20 tiers
  are still read from the person. A revoked token stops working at once because
  the hash lookup is per request — there is no session to outlive it.

## The second factor and a token

A token is minted by a signed-in person, and a staff member cannot sign in
without their second factor (§47), so the factor guards minting. A `staff`
scope is refused outright to somebody with no confirmed factor — otherwise a
token would be the way around §47, which is exactly what the eleven 403s in the
API were put there to stop.

## Rate and audit

Every mint, every revoke and every first use of a token writes an `AuditLog`
entry. `lastUsedAt` is stamped at most once a minute — a dashboard polling
every five seconds must not write to the database every time.

## Why not move the server actions to /v1 in the same step

The catalogue counts 49 action files against the `/v1` methods, and the
cabinets, the admin pages, bookings and voting live only as Next.js actions.
Moving them is mechanical but large, and it is pointless before anything can
authenticate without a cookie. Tokens first; the migration of actions follows
as its own block, method by method, each with its own test.

## Tests

- `token-service.test.ts` — mint and the secret shown once; the stored row is a
  hash; verify accepts the right secret and refuses a wrong, a revoked and an
  expired one; scopes are kept as given; `staff` is refused without a second
  factor; `lastUsedAt` is not written more than once a minute.
- `api-auth.test.ts` — `sessionUser()` accepts a bearer token, prefers an
  explicit token over a cookie, and refuses a token whose scope does not cover
  the route.
- e2e — mint a token in the cabinet, call `/v1/wallets/me` with it, revoke it,
  watch the same call answer 401.
