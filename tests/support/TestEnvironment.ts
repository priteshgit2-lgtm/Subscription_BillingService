import { createApp } from '../../src/api/routes';
import { BillingService } from '../../src/api/BillingService';
import { createRepositories } from '../../src/persistence/Store';
import { ApiClient, WebhookSimulator } from './ApiClient';
import { DbVerifier } from './DbVerifier';
import { FakeNotifier, FakePaymentProvider } from './FakePaymentProvider';
import { SubscriptionRequestBuilder } from '../builders/builders';

export const WEBHOOK_SECRET = 'whsec_test_secret';

// Factory: builds a fully isolated stack (fresh store, fake provider, app) per test.
export class TestEnvironment {
  readonly repos = createRepositories();
  readonly provider = new FakePaymentProvider();
  readonly notifier = new FakeNotifier();
  readonly client: ApiClient;
  readonly webhooks: WebhookSimulator;
  readonly db = new DbVerifier(this.repos);
  private tick = 0;

  private constructor() {
    // Deterministic, strictly increasing clock.
    const clock = () => new Date(Date.UTC(2026, 0, 1) + this.tick++ * 1000);
    const service = new BillingService(this.repos, this.provider, this.notifier, clock);
    const app = createApp(service, WEBHOOK_SECRET);
    this.client = new ApiClient(app);
    this.webhooks = new WebhookSimulator(this.client, WEBHOOK_SECRET);
    this.repos.customers.add({ id: 'cust_001', name: 'Test Customer' });
  }

  static create() { return new TestEnvironment(); }

  // Scenario shortcuts that reach a given lifecycle state through the real API.
  async givenTrialing() {
    const res = await this.client.createSubscription(SubscriptionRequestBuilder.aSubscription().onPlan('pro').build());
    expectStatus(res.status, 201);
    return res.body as { id: string };
  }
  async givenActive() {
    const res = await this.client.createSubscription(SubscriptionRequestBuilder.aSubscription().onPlan('basic').build());
    expectStatus(res.status, 201);
    return res.body as { id: string };
  }
  async givenPastDue() {
    const sub = await this.givenTrialing();
    this.provider.respondOnce('decline');
    await this.client.endTrial(sub.id);
    return sub;
  }
  async givenCanceled() {
    const sub = await this.givenTrialing();
    await this.client.cancel(sub.id);
    return sub;
  }
  resetProviderCalls() { this.provider.charge.mockClear(); }
}

function expectStatus(actual: number, expected: number) {
  if (actual !== expected) throw new Error(`Precondition failed: expected HTTP ${expected}, got ${actual}`);
}
