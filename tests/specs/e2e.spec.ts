import { beforeEach, describe, expect, it } from 'vitest';
import { TestEnvironment } from '../support/TestEnvironment';
import { SubscriptionRequestBuilder as Req, WebhookPayloadBuilder as Hook } from '../builders/builders';

describe('End-to-end flows (API/webhook -> service -> DB -> provider)', () => {
  let env: TestEnvironment;
  beforeEach(() => { env = TestEnvironment.create(); });

  it('happy path: create pro trial -> trial ends -> renewal webhook -> cancel', async () => {
    const created = await env.client.createSubscription(Req.aSubscription().onPlan('pro').build());
    const id = created.body.id;
    env.db.assertConsistent(id);

    const ended = await env.client.endTrial(id);
    env.db.assertMatchesApi(ended.body);
    env.db.assertConsistent(id);

    await env.webhooks.deliver(Hook.succeeded().forSubscription(id).forInvoice('inv_m2').build());
    expect(env.db.invoices(id).filter((i) => i.status === 'paid')).toHaveLength(2);

    const canceled = await env.client.cancel(id);
    env.db.assertMatchesApi(canceled.body);
    env.db.assertConsistent(id);

    expect(env.db.audit(id).map((a) => a.to)).toEqual(['trialing', 'active', 'canceled']);
    expect(env.provider.callCount).toBe(1);
  });

  it('dunning path: decline -> failed retries -> auto-cancel, then late success is ignored', async () => {
    const sub = await env.givenTrialing();
    env.provider.respondOnce('decline');
    await env.client.endTrial(sub.id);
    await env.webhooks.deliver(Hook.failed().forSubscription(sub.id).build());
    await env.webhooks.deliver(Hook.failed().forSubscription(sub.id).build());
    const late = await env.webhooks.deliver(Hook.succeeded().forSubscription(sub.id).build());

    expect(late.body.outcome).toBe('ignored');
    const api = await env.client.getSubscription(sub.id);
    expect(api.body.status).toBe('canceled');
    env.db.assertMatchesApi(api.body);
    expect(env.db.audit(sub.id).map((a) => a.to)).toEqual(['trialing', 'past_due', 'canceled']);
    expect(env.db.invoices(sub.id).filter((i) => i.status === 'failed')).toHaveLength(3);
    expect(env.db.invoices(sub.id).some((i) => i.status === 'paid')).toBe(false);
    env.db.assertConsistent(sub.id);
  });

  it('recovery path: past_due -> retry succeeds -> active again, later failure sends it back', async () => {
    const sub = await env.givenPastDue();
    await env.webhooks.deliver(Hook.succeeded().forSubscription(sub.id).forInvoice('inv_retry').build());
    expect((await env.client.getSubscription(sub.id)).body.status).toBe('active');
    await env.webhooks.deliver(Hook.failed().forSubscription(sub.id).forInvoice('inv_next').build());

    expect((await env.client.getSubscription(sub.id)).body.status).toBe('past_due');
    expect(env.db.audit(sub.id).map((a) => a.to)).toEqual(['trialing', 'past_due', 'active', 'past_due']);
    expect(env.notifier.count(sub.id, 'past_due')).toBe(2);
    env.db.assertConsistent(sub.id);
  });

  it('isolation: each test starts from an empty store', () => {
    expect(env.db.subscriptionCount()).toBe(0);
    expect(env.db.invoiceCount()).toBe(0);
    expect(env.db.webhookEvents()).toHaveLength(0);
    expect(env.provider.callCount).toBe(0);
  });
});
