# PLWT: on-chain token, non-custodial wallet, charging escrow, exchange listing

Status: design, 2026-12-04. Owner request of 2026-12-04 (voice): a token with
the ticker **PLWT**, 1 PLWT = 1 kWh, issued when somebody buys it from a
reseller or on the exchange; the client's balance lives in **their own**
wallet (we hold no keys, we mirror the balance over an API); charging is paid
by locking PLWT in a contract and getting the change back; and the exchange
lists the companies that bring their chargers in and lets them sell capacity
forward.

Related ТЗ sections: §5, §7, §13, §14, §16.1–§16.3, §16.11, §19, §24, §27,
§30, §42–§43, §46. Existing code this builds on: `src/lib/exchange/
token-registry.ts`, `wallet-service.ts`, `charge-session.ts`,
`payment-service.ts`, `matching.ts`, `listing-service.ts`, `screening.ts`,
`reconciliation-service.ts`, `gates.ts`.

## 0. What already exists, and what the request changes

Today the token is an **internal** registry entry: `EnergyToken` is a batch of
kWh pinned to one asset, zone and delivery interval, minted from a validated
meter reading (§16.2, one reading → exactly one batch), held by a `Wallet`
row whose `kwhBalance` is the cached sum of its batches. Charging authorises a
reserve on that wallet and burns batches on settlement, leaving a receipt
(§46). Nothing in the system touches a blockchain; there is not one crypto
dependency in `package.json`.

The request adds three things that do not exist, and they are independent of
each other:

1. **A client-held wallet.** The balance a driver sees is theirs on a chain,
   not ours in Postgres. We read it and show it in kWh. We never hold keys.
2. **An on-chain life for the token**: minted when bought, locked in escrow
   for a charging session, burned for the kWh delivered, change returned.
3. **Exchange listing of charging companies** with forward sale of capacity —
   which needs no chain at all and is blocked by nothing external.

The honest consequence: for a while Poolwatt has **two ledgers** for the same
kWh. The whole design below exists to keep them from disagreeing.

## 1. The invariant

> **A PLWT exists on chain only while an equal amount of kWh is locked in our
> registry as its backing.**

Formally: `totalSupply(PLWT) == Σ amountKwh of EnergyToken batches in status
BRIDGED`, and `escrowContractBalance == Σ open EscrowLock amounts`. Both are
checked by the daily reconciliation (§16.11) as two new checks next to the
existing five. A mismatch raises an operator alarm and is never fixed
automatically — same rule as every other reconciliation finding.

This invariant is what makes "1 PLWT = 1 kWh" a fact rather than a slogan. It
also decides the issuance question: PLWT is **not** pre-mined treasury sold for
money. It is minted at the moment real, metered, validated kWh leave a seller's
internal wallet, and burned when those kWh are consumed. Anything else makes
PLWT a prepayment claim on energy nobody has produced — which is e-money in all
but name, and which §24.2 of the ТЗ was written to avoid.

## 2. Three layers

```
  Layer 1  Registry (exists)       EnergyToken batches, internal Wallets
             │  mint on validated reading, burn on consumption
  Layer 2  Bridge (new)            BridgeOperation + vault wallet
             │  BRIDGED batches ⟷ on-chain PLWT mint/burn
  Layer 3  Mirror + escrow (new)   ChainWallet, ChainBalanceSnapshot,
                                   EscrowLock — read-only view of a wallet
                                   we do not control
```

### Layer 2 — the bridge

A single internal wallet, the **vault**, owns every batch whose kWh currently
lives on chain. New `EnergyTokenStatus.BRIDGED`, excluded from
`SPENDABLE_STATUSES`: a bridged batch is not spendable inside Poolwatt,
because its spendable form is the PLWT in the buyer's wallet.

- **Buy (mint).** The buyer's order matches on the book as it does today. In
  the same DB transaction the settlement moves the matched batches to the
  vault with status `BRIDGED` and writes a `BridgeOperation{direction: MINT,
  amountKwh, toAddress, status: PENDING, idempotencyKey}`. A worker pass
  submits the `mint` call, stores `txHash`, and on N confirmations flips the
  operation to `CONFIRMED`. A failed or expired submission reverses the batch
  move — never silently, always with an `AuditLog` entry.
- **Spend (burn).** PLWT comes back for one of two reasons: a charging session
  settled (§3 below) or a sale back on our book. Either way the contract burn
  event is the trigger: the worker matches the event to its `BridgeOperation
  {direction: BURN}` and releases the backing batches — burned with a receipt
  if energy was consumed, credited to the seller's internal wallet if it was a
  sale.
- **Idempotency.** Every bridge operation carries an `Idempotency-Key`, runs in
  one DB transaction, and writes `AuditLog`; the chain's own event identity
  (`txHash` + `logIndex`) is the second key, so a re-read of the same block
  cannot double-release a batch. A test for the concurrent case is required by
  the house rules and is part of the plan.

### Layer 3 — the mirror

`ChainWallet`: an address a signed-in user has proved they control. We store
the address, the chain id, a label, `verifiedAt`, and which one is primary. We
store no keys, no seed phrase, no provider token, and we never submit a
transaction on the user's behalf.

Balance reading is **server-side only**: a configured RPC / indexer endpoint,
cached in Redis for 15–30 s, republished on the existing §15 realtime bus so
the mirrored number ticks like the internal one. Reading it in the browser
would make the figure depend on whatever RPC the client happened to use, and
we could not audit a number we never saw. Every rendering of a mirrored
balance carries its own staleness: "по состоянию на 12:04, блок 7 112 884". If
the RPC fails, the last snapshot stays on screen, labelled stale — the same
honesty the offline screen already practises.

## 3. Charging against a wallet we do not control

Today: `quoteCharge` → reserve on the internal wallet → meter ticks → settle →
receipt. The on-chain path keeps every one of those steps and replaces the
reserve with a contract lock.

1. Driver picks a cap (10 / 20 / 50 kWh, as now) and sees the quote.
2. We hand the driver's wallet a prepared `lock(sessionHash, amount, network,
   expiry)` call. **The driver signs it.** We never hold the key, so we cannot
   and do not submit it for them.
3. The worker verifies the lock event against the session: amount, payer ==
   the linked address, recipient == the registered address of that charging
   network, `expiry` in the agreed window. Only then does the session become
   `AUTHORIZED`, with an `escrowRef` where `authorizedFiat` used to be.
4. Meter ticks exactly as today — the equipment reports with its own key and
   HMAC signature; no OCPP bridge is needed for this.
5. On close, `settle(sessionHash, deliveredKwh)` pays the network the delivered
   kWh and **returns the rest to the driver's own address**. The internal
   receipt (§46) prints the tx hash; the on-chain settle references the
   session hash. One settle per session, enforced by the contract.
6. **Nothing may trap a driver's tokens.** After `expiry` the driver can call
   `refund()` themselves, with no help from us. If Poolwatt is down, the money
   comes back anyway. This is a hard requirement on the contract, not a nice
   to have.

Who may call `settle` is an owner decision (question 5). The recommendation:
the station's network address during the session window, and a Poolwatt oracle
role as the fallback after it, with the contract enforcing that settle can
never exceed the lock and never pay anyone but the registered network.

Gas is the quiet killer here: a 3 kWh refund must not cost more than 3 kWh.
Hence the recommendation of a cheap EVM L2 and a sponsored paymaster, so the
driver needs no native coin at all and the gas cost is booked as part of the
platform fee the ТЗ already charges.

## 4. "DEX wallet" is not "DEX market"

The request used one word for two separate things, and they need separate
decisions.

- **A non-custodial wallet** (the user holds keys, we mirror the balance) is
  pure upside: no custody, no CASP custody licence, no honeypot. This is the
  design above, and it is recommended without reservation.
- **An AMM pool on a public DEX** sets the PLWT price by trading, and a traded
  price drifts away from the price of a kWh. Below the energy price, an
  arbitrageur buys PLWT cheap and drains the backing by redeeming it for real
  energy. Above it, drivers overpay for their own electricity. Either way the
  invariant of §1 is what gets destroyed.

Recommendation: **no AMM pool at launch.** PLWT is bought and bought back on
the Poolwatt book at the energy price, exactly as §24.2 of the ТЗ describes,
while the wallet holding it stays non-custodial. If the owner wants a public
pool later, the peg has to be defended by a mint/redeem of last resort at the
spot price inside a fee band — that is a separate project with its own legal
work.

The same reasoning drives the transfer-restriction question (question 1): a
token that only verified addresses may hold keeps the utility / limited-network
reading of §24.2 and MiCA defensible, and keeps energy claims out of the hands
of people who will never charge a car. It can always be relaxed; it cannot be
tightened after the fact.

## 5. Exchange listing of charging companies

This half needs no chain, and nothing outside blocks it. It reuses the
machinery that already lists producers.

1. **Application.** A new applicant type next to the producer one: legal
   entity, registry extract, VAT, director's identity, contacts — through the
   existing `listing-docs` upload with KYB and sanctions screening
   (`ScreeningCheck`), decided by an operator, answered by mail. Approval
   without clean KYB and screening is already impossible in code.
2. **Technical onboarding.** Every point and connector must report through the
   existing point API key with its HMAC signature, and must do so for a trial
   period without discrepancies before the company may sell anything — the
   same rule §4 states for producers' token issuance. Until it passes, the
   company is listed as "подключается", not as a seller.
3. **The listing card** at `/exchange/companies/<slug>`: networks, points on a
   map, zones, green share, kWh delivered in 24 h and lifetime, completed
   versus failed sessions and connector uptime from `ConnectorStatusLog`, the
   KYB badge, and the date it was listed. Any datum we do not have says so;
   nothing is invented.
4. **Spot sale** uses the existing book unchanged: `Order` already carries
   `intervalStart`, batches already back every sale.
5. **Forward capacity** is a new instrument and the one place where this half
   needs the owner. A company selling next week's capacity is selling energy
   that does not exist yet, so there is no batch to back it. It has to be
   backed by **collateral** the company posts plus a penalty rule for
   non-delivery, and the sale has to be physically settled into a charging
   session, never cash-settled — a cash-settled forward is a financial
   instrument under MiFID II and a different licence entirely. New objects:
   `CapacityOffer` (point group, delivery window, kWh, price, per-driver cap,
   collateral) and the voucher it becomes when bought, consumed by a session
   inside the window or settled against collateral if the company fails to
   deliver.

## 6. What the client sees

### Wallet (`/me/wallet`, `/{locale}/app/wallet`)

One headline number in kWh, because kWh is what the owner's customer
understands, with the token spelled underneath:

```
            128,400 кВт·ч
            = 128,400 PLWT

  В Poolwatt (куплено впрок, подарки)        34,000 кВт·ч
  В вашем кошельке 0x1f…9c                   92,400 PLWT   обновлено 12:04
  Заблокировано под зарядку на «Айнпарк»      2,000 PLWT   → сеанс
```

- **"Подключить кошелёк"** when none is linked, with two sentences on what
  linking does and what it does not: we see the balance, we cannot move it.
- After linking, a badge: signature verified, address shown abbreviated, and
  an explicit "ключи только у вас; вывести токены можете только вы".
- **History** is one feed: internal entries and on-chain transactions in the
  same list, each row saying where it happened and linking the tx.
- **"Купить кВт·ч"** keeps today's one-click buttons and gains a choice of
  destination: "в Poolwatt" (instant) or "в мой кошелёк" (a mint, a block or
  two, with a progress state and never a fake instant success).
- Closed gates say so plainly instead of showing a dead button.

### Exchange (`/exchange`)

- A **Компании** section: listed producers, charging networks and resellers in
  one table — type, zones, points, 24 h kWh, green share, forward offers,
  status badge; filters by zone, type and green source.
- A **company card** as described in §5.3, with its offer ladder and a
  "Листинг" call to action for companies that are not yet in.
- The **book** keeps the spot view and gains a forward view grouped by
  delivery window, each row showing the seller and its collateral badge.
- The **order ticket** chooses where the kWh land and where the money comes
  from: the Poolwatt balance (today's path) or the linked wallet (a signed
  transaction).

## 7. Data model additions

| Object | Purpose |
| --- | --- |
| `ChainWallet` | userId, address, chainId, label, isPrimary, verifiedAt |
| `ChainWalletChallenge` | nonce, address, expiresAt, usedAt — proof of control |
| `ChainBalanceSnapshot` | address, kwh, blockNumber, readAt — the mirrored figure and its staleness |
| `BridgeOperation` | direction MINT/BURN, amountKwh, address, batch refs, txHash, status, idempotencyKey |
| `EscrowLock` | sessionId, address, amountKwh, network address, lockTx, settleTx, expiresAt, status |
| `CapacityOffer` | point group, window, kWh, price, per-driver cap, collateral, penalty rule |
| `EnergyTokenStatus.BRIDGED` | a batch whose spendable form is on chain |

New gates in `src/lib/exchange/gates.ts`, all closed by default:
`plwtChainOpen()` (a chain and contract addresses exist), `plwtBridgeOpen()`
(minting is allowed), `plwtEscrowOpen()` (charging may be paid on chain),
`forwardCapacityOpen()` (collateral rules and the legal opinion exist). Closed
never means a dead end: the internal kWh balance, the exchange and charging all
keep working exactly as they do today.

## 8. Linking a wallet, step by step

1. "Подключить кошелёк" in the wallet page or the phone app.
2. A WalletConnect v2 session (QR on desktop, deep link on the phone) or a
   browser extension. The only capability we ask for is `personal_sign`.
3. The server issues a challenge: domain, address, nonce, issue and expiry
   time, in a human-readable message that says what signing proves.
4. The wallet signs; the server recovers the address from the signature and
   only then stores the `ChainWallet`. An address is **never** linked by any
   other means — not by email, not by a claim in a form. This is the same rule
   the Taler ID linking already follows, and for the same reason: these
   accounts hold energy and money.
5. Balance is read server-side, cached, pushed over the realtime bus.
6. Unlinking removes the address and moves nothing: the tokens were never ours.

## 9. Where the contracts live

A separate repository (`poolwatt-contracts`), Solidity with Foundry, testnet
first, three contracts: the PLWT token (with the transfer-restriction hook if
question 1 is answered that way), the escrow, and a minter role held by the
bridge. This repo holds only the ABIs and the addresses, the addresses only in
`.env.local`. An audit before any mainnet deployment is an owner item, not
something code can substitute for.

## 10. Sub-projects, in the recommended order

Each gets its own spec, plan and implementation cycle.

| # | Sub-project | Blocked by |
| --- | --- | --- |
| P4 | Exchange listing of charging companies, company cards, reliability stats | nothing — ours to do today |
| P1 | Wallet linking and the mirrored balance (read-only, testnet) | the chain decision (q. 1–2) |
| P2 | Registry ⟷ chain bridge, mint on purchase, burn on consumption, reconciliation | P1, q. 4 |
| P3 | Escrow contract and charging paid in PLWT | P1, P2, q. 5, audit |
| P5 | Forward capacity sale with collateral and penalties | P4, legal opinion (q. 7) |
| P6 | Resellers as a role: bulk purchase, their own listing, commission | P2, q. 6 |

P4 first because it depends on nobody outside, and because a charging company
cannot be found on the exchange today at all. P1 next on a testnet, where a
mistake costs nothing.

## 11. Open questions for the owner

Each has a recommendation; none of them is answered by code.

1. **Transfer restriction.** Permissioned token (only verified addresses may
   hold PLWT) or freely tradable? *Recommendation: permissioned at launch.*
2. **Chain and gas.** Which EVM L2, and does Poolwatt sponsor gas through a
   paymaster? *Recommendation: a cheap L2, Poolwatt-sponsored gas.*
3. **Public AMM pool** — yes or no? *Recommendation: no at launch; buy-back on
   our own book at the energy price (§24.2).*
4. **Backing of issuance.** Minted only against metered generation, or also
   from a treasury? *Recommendation: metered generation only.*
5. **Who settles an escrow:** the network, a Poolwatt oracle, or the driver?
   *Recommendation: the network during the window, our oracle as fallback,
   driver-initiated refund after expiry — always.*
6. **Resellers:** who are they legally, what is their status and commission?
7. **Forward capacity:** what collateral, what penalty, and is a legal opinion
   needed that a physically settled forward is not a MiFID II instrument?
8. **Contracts:** separate repo, testnet, audit — who pays for the audit and
   when?
9. **§24.2 of the ТЗ** forbids cashing the token out and allows buy-back only
   through the Poolwatt exchange. A freely tradable token on a public DEX
   cancels that clause. Does it stand?
10. **Decimals and ticker.** PLWT, 18 decimals on chain, displayed to three
    (0,001 kWh, as §16.1 requires). Confirm.
