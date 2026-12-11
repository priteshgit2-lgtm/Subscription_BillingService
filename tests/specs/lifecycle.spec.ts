import { beforeEach, describe, expect, it } from 'vitest';
import { TestEnvironment } from '../support/TestEnvironment';
import { WebhookPayloadBuilder as Hook } from '../builders/builders';

describe('Subscription lifecycle (state machine via API + webhooks)', () => {
  let env: TestEnvironment;
  beforeEach(() => { env = TestEnvironment.create(); });

  async function status(id: string) { return (await env.client.getSubscription(id)).body.status; }

  describe('valid transitions', () => {
    it('trialing -> active: trial ends and first charge succeeds', async () => {
      const sub = await env.givenTrialing();
      const res = await env.client.endTrial(sub.id);

      expect(res.body.status).toBe('active');
      expect(env.db.invoices(sub.id)).toEqual([expect.objectContaining({ status: 'paid', amount: 4900 })]);
      env.db.assertMatchesApi(res.body);
      env.db.assertConsistent(sub.id);
    });

    it('trialing -> past_due: trial ends and first charge is declined', async () => {
      const sub = await env.givenTrialing();
      env.provider.respondOnce('decline');
      const res = await env.client.endTrial(sub.id);

      expect(res.body.status).toBe('past_due');
      expect(env.db.invoices(sub.id)).toEqual([expect.objectContaining({ status: 'failed', failure_reason: 'card_declined' })]);
      env.db.assertConsistent(sub.id);
    });

    it('trialing -> active via payment.succeeded webhook', async () => {
      const sub = await env.givenTrialing();
      await env.webhooks.deliver(Hook.succeeded().forSubscription(sub.id).build());
      expect(await status(sub.id)).toBe('active');
      env.db.assertConsistent(sub.id);
    });

    it('active -> past_due: recurring charge fails (webhook)', async () => {
      const sub = await env.givenActive();
      await env.webhooks.deliver(Hook.failed().forSubscription(sub.id).withAmount(1900).build());

      expect(await status(sub.id)).toBe('past_due');
      env.db.assertConsistent(sub.id);
    });

    it('past_due -> active: retry charge succeeds (webhook)', async () => {
      const sub = await env.givenPastDue();
      await env.webhooks.deliver(Hook.succeeded().forSubscription(sub.id).build());

      expect(await status(sub.id)).toBe('active');
      expect(env.db.subscription(sub.id).failed_attempts).toBe(0);
      env.db.assertConsistent(sub.id);
    });

    it('past_due -> canceled: retries exhausted after three failed attempts', async () => {
      const sub = await env.givenPastDue(); // attempt 1 (the declined first charge)
      await env.webhooks.deliver(Hook.failed().forSubscription(sub.id).build());
      expect(await status(sub.id)).toBe('past_due');
      await env.webhooks.deliver(Hook.failed().forSubscription(sub.id).build());

      expect(await status(sub.id)).toBe('canceled');
      expect(env.notifier.count(sub.id, 'canceled')).toBe(1);
      env.db.assertConsistent(sub.id);
    });

    it('active -> canceled via API', async () => {
      const sub = await env.givenActive();
      expect((await env.client.cancel(sub.id)).body.status).toBe('canceled');
      env.db.assertConsistent(sub.id);
    });

    it('trialing -> canceled via API', async () => {
      const sub = await env.givenTrialing();
      expect((await env.client.cancel(sub.id)).body.status).toBe('canceled');
      env.db.assertConsistent(sub.id);
    });
  });

  describe('invalid transitions are impossible', () => {
    it('canceled -> active: a stray payment.succeeded webhook does not reactivate', async () => {
      const sub = await env.givenCanceled();
      const invoicesBefore = env.db.invoices(sub.id).length;
      const res = await env.webhooks.deliver(Hook.succeeded().forSubscription(sub.id).build());

      expect(res.body).toEqual({ duplicate: false, outcome: 'ignored' });
      expect(await status(sub.id)).toBe('canceled');
      expect(env.db.invoices(sub.id)).toHaveLength(invoicesBefore);
      env.db.assertConsistent(sub.id);
    });

    it('canceled -> past_due: a stray payment.failed webhook is ignored', async () => {
      const sub = await env.givenCanceled();
      await env.webhooks.deliver(Hook.failed().forSubscription(sub.id).build());
      expect(await status(sub.id)).toBe('canceled');
    });

    it('canceled subscription cannot have its trial ended', async () => {
      const sub = await env.givenCanceled();
      const res = await env.client.endTrial(sub.id);
      expect(res.status).toBe(409);
      expect(env.provider.callCount).toBe(0);
    });

    it('active subscription cannot re-enter trial or be trial-ended', async () => {
      const sub = await env.givenActive();
      env.resetProviderCalls();
      expect((await env.client.endTrial(sub.id)).status).toBe(409);
      expect(env.provider.callCount).toBe(0);
      expect(await status(sub.id)).toBe('active');
    });

    it('past_due cannot be canceled directly via API (not in the lifecycle)', async () => {
      const sub = await env.givenPastDue();
      expect((await env.client.cancel(sub.id)).status).toBe(409);
      expect(await status(sub.id)).toBe('past_due');
    });
  });

  describe('plan-specific behaviour', () => {
    it('applies the plan price consistently at creation and billing', async () => {
      const pro = await env.givenTrialing();
      await env.client.endTrial(pro.id);
      const basic = await env.givenActive();

      expect(env.provider.calls.map((c) => c.amount)).toEqual([4900, 1900]);
      expect(env.db.invoices(pro.id)[0].amount).toBe(4900);
      expect(env.db.invoices(basic.id)[0].amount).toBe(1900);
    });
  });
});
