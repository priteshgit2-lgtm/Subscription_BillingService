import { beforeEach, describe, expect, it } from 'vitest';
import { TestEnvironment } from '../support/TestEnvironment';
import { SubscriptionRequestBuilder as Req, WebhookPayloadBuilder as Hook } from '../builders/builders';

describe('Mock payment provider interaction', () => {
  let env: TestEnvironment;
  beforeEach(() => { env = TestEnvironment.create(); });

  it('charges exactly once with the correct amount, customer, method and idempotency key', async () => {
    const res = await env.client.createSubscription(Req.aSubscription().onPlan('basic').build());

    expect(env.provider.callCount).toBe(1);
    expect(env.provider.calls[0]).toEqual({
      customerId: 'cust_001',
      paymentMethodId: 'pm_test_visa_4242',
      amount: 1900,
      currency: 'USD',
      idempotencyKey: expect.stringMatching(new RegExp(`^${res.body.id}:inv_`)),
    });
    const invoice = env.db.invoices(res.body.id)[0];
    expect(env.provider.calls[0].idempotencyKey).toBe(`${res.body.id}:${invoice.id}`);
    expect(invoice.provider_reference).toBe('ch_1');
  });

  it('does not charge when creating a trial subscription', async () => {
    await env.givenTrialing();
    expect(env.provider.charge).not.toHaveBeenCalled();
  });

  it('charges once at trial end using the pro price', async () => {
    const sub = await env.givenTrialing();
    await env.client.endTrial(sub.id);

    expect(env.provider.callCount).toBe(1);
    expect(env.provider.calls[0]).toMatchObject({ amount: 4900, customerId: 'cust_001', paymentMethodId: 'pm_test_visa_4242' });
  });

  describe('outcomes at creation (basic plan)', () => {
    it('success -> active with a paid invoice', async () => {
      env.provider.alwaysRespond('success');
      const res = await env.client.createSubscription(Req.aSubscription().onPlan('basic').build());

      expect(res.body.status).toBe('active');
      expect(env.db.invoices(res.body.id)).toEqual([expect.objectContaining({ status: 'paid', failure_reason: null })]);
      expect(env.notifier.count(res.body.id, 'activated')).toBe(1);
    });

    it('decline -> past_due (not active, not canceled), failure recorded, no paid invoice', async () => {
      env.provider.alwaysRespond('decline');
      const res = await env.client.createSubscription(Req.aSubscription().onPlan('basic').build());

      expect(res.status).toBe(201);
      expect(res.body.status).toBe('past_due');
      const invoices = env.db.invoices(res.body.id);
      expect(invoices).toEqual([expect.objectContaining({ status: 'failed', failure_reason: 'card_declined' })]);
      expect(invoices.some((i) => i.status === 'paid')).toBe(false);
      expect(env.notifier.count(res.body.id, 'past_due')).toBe(1);
      env.db.assertMatchesApi(res.body);
      env.db.assertConsistent(res.body.id);
    });

    it('timeout -> past_due with failure reason "timeout" and exactly one provider attempt', async () => {
      env.provider.alwaysRespond('timeout');
      const res = await env.client.createSubscription(Req.aSubscription().onPlan('basic').build());

      expect(res.body.status).toBe('past_due');
      expect(env.provider.callCount).toBe(1);
      expect(env.db.invoices(res.body.id)).toEqual([expect.objectContaining({ status: 'failed', failure_reason: 'timeout', provider_reference: null })]);
      env.db.assertConsistent(res.body.id);
    });
  });

  describe('outcomes at trial end (pro plan)', () => {
    it.each([
      ['success', 'active', 'paid'],
      ['decline', 'past_due', 'failed'],
      ['timeout', 'past_due', 'failed'],
    ] as const)('%s -> %s with a %s invoice', async (outcome, status, invoiceStatus) => {
      const sub = await env.givenTrialing();
      env.provider.respondOnce(outcome);
      const res = await env.client.endTrial(sub.id);

      expect(res.body.status).toBe(status);
      expect(env.db.invoices(sub.id)).toEqual([expect.objectContaining({ status: invoiceStatus })]);
      expect(env.provider.callCount).toBe(1);
      env.db.assertConsistent(sub.id);
    });
  });

  describe('no provider call when no charge is required', () => {
    it('rejected creation (unknown plan / customer / bad method)', async () => {
      await env.client.createSubscription(Req.aSubscription().onPlan('nope').build());
      await env.client.createSubscription(Req.aSubscription().forCustomer('ghost').onPlan('basic').build());
      await env.client.createSubscription(Req.aSubscription().withPaymentMethod('x').onPlan('basic').build());
      expect(env.provider.charge).not.toHaveBeenCalled();
    });

    it('webhook delivery, replay and cancellation never call the provider', async () => {
      const sub = await env.givenTrialing();
      const evt = Hook.succeeded().forSubscription(sub.id).build();
      await env.webhooks.deliver(evt);
      await env.webhooks.deliver(evt);
      await env.client.cancel(sub.id);
      expect(env.provider.charge).not.toHaveBeenCalled();
    });

    it('failed trial-end on a non-trialing subscription does not charge', async () => {
      const sub = await env.givenCanceled();
      await env.client.endTrial(sub.id);
      expect(env.provider.charge).not.toHaveBeenCalled();
    });
  });
});
