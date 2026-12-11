# Subscription & Billing Service — SDET Suite

Object-oriented test framework (TypeScript, Vitest, Supertest) validating a stateful subscription/billing
service at API, state-machine, persistence and payment-provider levels.
Strategy and design: [docs/TEST_STRATEGY.md](docs/TEST_STRATEGY.md).

## Run
```bash
npm install
npm test            # vitest run (74 tests)
npm run typecheck
```
No database setup is needed: the fixture uses an in-memory store, created fresh per test
(`TestEnvironment.create()`), which is also the seeding mechanism (customer `cust_001`).
Note: on Windows, run from a path without `&` for `npm run` scripts (or call `node node_modules/vitest/vitest.mjs run`).

## Layout
```
src/                       minimal service fixture (SUT)
  domain/stateMachine.ts   State pattern: explicit transition table
  domain/plans.ts          Strategy: plan price/trial rules
  payment/PaymentProvider  Adapter/DI seam (+ Notifier)
  persistence/Store.ts     Repository layer over in-memory tables
  api/                     Express routes, BillingService, HMAC verification
tests/
  support/                 TestEnvironment (Factory), ApiClient, WebhookSimulator,
                           FakePaymentProvider, DbVerifier (assertions over repositories)
  builders/                Builder pattern for requests and webhook payloads
  specs/                   api, lifecycle, webhooks, provider, e2e, stateMachine.unit
```

## Patterns actually used
State (transition table), Builder, Adapter/DI (`PaymentProvider`), Strategy (plans), Repository, Factory (`TestEnvironment`).

## Assumptions / tradeoffs / limitations
- Declines and timeouts on a charge both move the subscription to `past_due` (timeout is recorded with `failure_reason: timeout`); a real service might retry timeouts with the idempotency key instead.
- Cancel of a `past_due` subscription is rejected (409) because the lifecycle diagram does not list it.
- Trial expiry is triggered through `POST /subscriptions/:id/trial-end`, a stand-in for a scheduler.
- Parallel webhook tests run on a single-threaded in-memory store, so they prove idempotency logic, not DB-level isolation.
- Real-provider behaviour (network, signatures from the real vendor) is not covered.

## Red / Blue / Green
Docs first, then state-machine tests written before the transition table, then the service fixture to satisfy API/webhook
specs, then refactor into builders/verifiers (see commit history).
