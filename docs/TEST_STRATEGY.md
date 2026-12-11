# Test Strategy — Subscription & Billing Service

> Written before the implementation (documentation-first).

## 1. Assumptions about the System Under Test (SUT)
Option 3 (hybrid): a small TypeScript/Express service fixture in `src/` with an in-memory,
queryable store, plus a mocked payment provider. The fixture only exists to give the tests
something real to validate; the deliverable is the test framework in `tests/`.

- `POST /subscriptions` `{customer_id, plan, payment_method_id}` -> 201. `basic` is charged immediately
  (`active`); `pro` starts `trialing` (14-day trial, no charge until trial ends).
- `GET /subscriptions/:id`, `POST /subscriptions/:id/cancel`.
- `POST /webhooks/payment-provider` with `X-Provider-Signature` = hex HMAC-SHA256 of the raw body.
- `POST /subscriptions/:id/trial-end` is a test hook standing in for a scheduler (charges the provider).
- Retries: 3 failed charges (`payment.failed` webhooks) while `past_due` -> `canceled`.
- Prices (cents, USD): basic 1900, pro 4900.

## 2. Scope and test levels
| Level | Covered |
|---|---|
| API contract | status codes, payload shape, validation errors, signature / malformed webhook handling |
| State machine | every valid transition + invalid ones (API and webhook driven) |
| Persistence | subscriptions, invoices, webhook_events, audit_log via repository |
| Provider integration | call count/args for success, decline, timeout; no calls on rejected paths |
| E2E | request/webhook -> service -> DB -> provider interaction |
| Bonus | parallel webhook delivery |

Out of scope: UI, real provider, performance, proration/tax/multi-currency.

## 3. Real vs. test double
- Real: HTTP layer (Supertest against the Express app), service logic, state machine, store, HMAC verification.
- Doubles: `PaymentProvider` (`FakePaymentProvider`: configurable success/decline/timeout, records calls),
  `WebhookSimulator` (signs/forges payloads), injected clock.
- Why: the provider is the only external dependency; everything else is deterministic and cheap.

## 4. Design patterns (and the problem each solves)
| Pattern | Where | Problem solved |
|---|---|---|
| State (transition table) | `src/domain/stateMachine.ts` | status only changes via `transition()`; illegal moves throw |
| Builder | `tests/builders/*` | scenarios read as intent |
| Adapter / DI seam | `PaymentProvider` interface | fake swapped for real provider |
| Strategy | `src/domain/plans.ts` | per-plan price/trial rules without branching |
| Repository | `src/persistence/Store.ts`, used by `tests/support/DbVerifier` | tests never query raw tables |
| Factory | `tests/support/TestEnvironment` | one place builds app+store+fake per test (isolation) |

## 5. API contracts
Errors are `{error: {code, message}}`: 400 validation, 404 unknown subscription/customer,
409 invalid transition (cancel of canceled), 401 bad signature, 400 malformed webhook.

## 6. Database entities and invariants
Entities: `subscriptions`, `invoices`, `webhook_events`, `audit_log`.
Invariants asserted by `DbVerifier.assertConsistent`:
1. `active` => at least one `paid` invoice.
2. `canceled` is terminal (no audit transition out of it).
3. No duplicate invoice ids; no duplicate webhook event ids.
4. Persisted status equals API-visible status.
5. Last audit entry `to` equals current status.
Isolation: each test builds a fresh in-memory store, so there is no stale data.

## 7. Webhook / idempotency strategy
`webhook_events` is keyed by `event_id`. A duplicate returns 200 `{duplicate:true}` and causes no
invoice, transition, notification or provider call. Out-of-order events (`failed` after `succeeded`
for the same invoice; anything after `canceled`) are ignored safely and recorded as `ignored`.

## 8. Known limitations
In-memory store (no real transaction isolation); scheduler replaced by a test hook; fixed test HMAC secret.
