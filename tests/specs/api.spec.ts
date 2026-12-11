import { beforeEach, describe, expect, it } from 'vitest';
import { TestEnvironment } from '../support/TestEnvironment';
import { SubscriptionRequestBuilder as Req, WebhookPayloadBuilder as Hook } from '../builders/builders';

describe('API contract & validation', () => {
  let env: TestEnvironment;
  beforeEach(() => { env = TestEnvironment.create(); });

  describe('POST /subscriptions', () => {
    it('creates a pro subscription in trialing with the plan trial window and no charge', async () => {
      const res = await env.client.createSubscription(Req.aSubscription().onPlan('pro').build());

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        customer_id: 'cust_001', plan: 'pro', status: 'trialing', price_cents: 4900, currency: 'USD',
      });
      expect(res.body.id).toMatch(/^sub_/);
      const trialMs = Date.parse(res.body.trial_ends_at) - Date.parse(res.body.created_at);
      expect(trialMs / 86_400_000).toBe(14);
      expect(env.provider.callCount).toBe(0);
      env.db.assertMatchesApi(res.body);
    });

    it('creates a basic subscription and charges immediately, ending up active', async () => {
      const res = await env.client.createSubscription(Req.aSubscription().onPlan('basic').build());

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ plan: 'basic', status: 'active', price_cents: 1900, trial_ends_at: null });
      env.db.assertMatchesApi(res.body);
    });

    it.each(['customer_id', 'plan', 'payment_method_id'])('rejects a request missing %s', async (field) => {
      const res = await env.client.createSubscription(Req.aSubscription().without(field).build());

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('validation_error');
      expect(env.db.subscriptionCount()).toBe(0);
      expect(env.provider.callCount).toBe(0);
    });

    it('rejects an unknown plan with no persistence and no provider call', async () => {
      const res = await env.client.createSubscription(Req.aSubscription().onPlan('platinum').build());

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_plan');
      expect(env.db.subscriptionCount()).toBe(0);
      expect(env.provider.callCount).toBe(0);
    });

    it('rejects an unknown customer', async () => {
      const res = await env.client.createSubscription(Req.aSubscription().forCustomer('cust_nope').build());

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('customer_not_found');
      expect(env.db.subscriptionCount()).toBe(0);
      expect(env.provider.callCount).toBe(0);
    });

    it('rejects an invalid payment method id', async () => {
      const res = await env.client.createSubscription(Req.aSubscription().withPaymentMethod('card_123').build());

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_payment_method');
      expect(env.db.subscriptionCount()).toBe(0);
    });
  });

  describe('GET /subscriptions/:id', () => {
    it('returns the created subscription', async () => {
      const sub = await env.givenTrialing();
      const res = await env.client.getSubscription(sub.id);

      expect(res.status).toBe(200);
      expect(res.body).toEqual(expect.objectContaining({ id: sub.id, status: 'trialing', plan: 'pro' }));
    });

    it('returns 404 for an unknown id', async () => {
      const res = await env.client.getSubscription('sub_missing');
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('subscription_not_found');
    });
  });

  describe('POST /subscriptions/:id/cancel', () => {
    it('cancels and persists the change', async () => {
      const sub = await env.givenTrialing();
      const res = await env.client.cancel(sub.id);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('canceled');
      env.db.assertMatchesApi(res.body);
    });

    it('rejects canceling an already-canceled subscription with 409 and no extra audit entry', async () => {
      const sub = await env.givenCanceled();
      const auditBefore = env.db.audit(sub.id).length;
      const res = await env.client.cancel(sub.id);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('invalid_transition');
      expect(env.db.audit(sub.id)).toHaveLength(auditBefore);
      expect(env.provider.callCount).toBe(0);
    });

    it('returns 404 for an unknown subscription', async () => {
      expect((await env.client.cancel('sub_missing')).status).toBe(404);
    });
  });

  describe('POST /webhooks/payment-provider request handling', () => {
    it('accepts a correctly signed webhook', async () => {
      const sub = await env.givenTrialing();
      const res = await env.webhooks.deliver(Hook.succeeded().forSubscription(sub.id).build());

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ duplicate: false, outcome: 'applied' });
    });

    it('rejects a forged signature with 401 and persists nothing', async () => {
      const sub = await env.givenTrialing();
      const res = await env.webhooks.deliverWithBadSignature(Hook.succeeded().forSubscription(sub.id).build());

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('invalid_signature');
      expect(env.db.webhookEvents()).toHaveLength(0);
      expect(env.db.subscription(sub.id).status).toBe('trialing');
    });

    it('rejects a missing signature header with 401', async () => {
      const sub = await env.givenTrialing();
      const res = await env.webhooks.deliverUnsigned(Hook.succeeded().forSubscription(sub.id).build());
      expect(res.status).toBe(401);
      expect(env.db.webhookEvents()).toHaveLength(0);
    });

    it('rejects a signed but non-JSON body with 400', async () => {
      const res = await env.webhooks.deliverSignedMalformedJson();
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('malformed_payload');
    });

    it.each(['event_id', 'type', 'subscription_id', 'invoice_id', 'amount', 'currency'])(
      'rejects a signed payload missing %s with 400 and no side effects', async (field) => {
        const sub = await env.givenTrialing();
        const res = await env.webhooks.deliver(Hook.succeeded().forSubscription(sub.id).without(field).build());

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('malformed_payload');
        expect(env.db.webhookEvents()).toHaveLength(0);
        expect(env.db.invoices(sub.id)).toHaveLength(0);
      });

    it('rejects an unsupported event type and a non-positive amount', async () => {
      const sub = await env.givenTrialing();
      const bad1 = Hook.succeeded().forSubscription(sub.id).build() as any;
      bad1.type = 'payment.exploded';
      expect((await env.webhooks.deliver(bad1)).status).toBe(400);
      expect((await env.webhooks.deliver(Hook.succeeded().forSubscription(sub.id).withAmount(-5).build())).status).toBe(400);
    });

    it('returns 404 for an event referencing an unknown subscription', async () => {
      const res = await env.webhooks.deliver(Hook.succeeded().forSubscription('sub_missing').build());
      expect(res.status).toBe(404);
      expect(env.db.webhookEvents()).toHaveLength(0);
    });
  });
});
