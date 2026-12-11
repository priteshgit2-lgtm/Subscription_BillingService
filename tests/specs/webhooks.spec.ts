import { beforeEach, describe, expect, it } from 'vitest';
import { TestEnvironment } from '../support/TestEnvironment';
import { WebhookPayloadBuilder as Hook } from '../builders/builders';

describe('Webhook idempotency, ordering and concurrency', () => {
  let env: TestEnvironment;
  beforeEach(() => { env = TestEnvironment.create(); });

  it('duplicate event_id: transition, invoice and notification happen exactly once', async () => {
    const sub = await env.givenTrialing();
    const evt = Hook.succeeded().forSubscription(sub.id).forInvoice('inv_x').withEventId('evt_dup').build();

    const first = await env.webhooks.deliver(evt);
    const second = await env.webhooks.deliver(evt);

    expect(first.body).toEqual({ duplicate: false, outcome: 'applied' });
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ duplicate: true, outcome: 'applied' });
    expect(env.db.invoices(sub.id)).toHaveLength(1);
    expect(env.db.audit(sub.id).filter((a) => a.to === 'active')).toHaveLength(1);
    expect(env.notifier.count(sub.id, 'activated')).toBe(1);
    expect(env.provider.callCount).toBe(0);
    const events = env.db.webhookEvents();
    expect(events).toEqual([expect.objectContaining({ event_id: 'evt_dup', received_count: 2 })]);
    env.db.assertConsistent(sub.id);
  });

  it('duplicate failed event does not double-count retry attempts', async () => {
    const sub = await env.givenPastDue();
    const evt = Hook.failed().forSubscription(sub.id).withEventId('evt_f').build();

    await env.webhooks.deliver(evt);
    await env.webhooks.deliver(evt);
    await env.webhooks.deliver(evt);

    expect(env.db.subscription(sub.id)).toMatchObject({ status: 'past_due', failed_attempts: 2 });
    expect(env.db.invoices(sub.id).filter((i) => i.status === 'failed')).toHaveLength(2);
  });

  it('duplicate delivery of an ignored event stays ignored and creates nothing', async () => {
    const sub = await env.givenCanceled();
    const evt = Hook.succeeded().forSubscription(sub.id).build();

    await env.webhooks.deliver(evt);
    const again = await env.webhooks.deliver(evt);

    expect(again.body).toEqual({ duplicate: true, outcome: 'ignored' });
    expect(env.db.invoices(sub.id)).toHaveLength(0);
  });

  it('out of order: payment.failed after payment.succeeded for the same invoice does not regress active', async () => {
    const sub = await env.givenTrialing();
    const invoice = 'inv_shared';
    await env.webhooks.deliver(Hook.succeeded().forSubscription(sub.id).forInvoice(invoice).build());
    const late = await env.webhooks.deliver(Hook.failed().forSubscription(sub.id).forInvoice(invoice).build());

    expect(late.body).toEqual({ duplicate: false, outcome: 'ignored' });
    expect(env.db.subscription(sub.id).status).toBe('active');
    expect(env.db.invoices(sub.id)).toEqual([expect.objectContaining({ id: invoice, status: 'paid' })]);
    expect(env.notifier.count(sub.id, 'past_due')).toBe(0);
    env.db.assertConsistent(sub.id);
  });

  it('out of order: payment.succeeded arriving after payment.failed for the same invoice recovers the invoice', async () => {
    const sub = await env.givenActive();
    await env.webhooks.deliver(Hook.failed().forSubscription(sub.id).forInvoice('inv_r').build());
    expect(env.db.subscription(sub.id).status).toBe('past_due');
    await env.webhooks.deliver(Hook.succeeded().forSubscription(sub.id).forInvoice('inv_r').build());

    expect(env.db.subscription(sub.id).status).toBe('active');
    expect(env.db.invoices(sub.id).filter((i) => i.id === 'inv_r')).toEqual([expect.objectContaining({ status: 'paid' })]);
    env.db.assertConsistent(sub.id);
  });

  it('recurring success on an active subscription records the invoice without a transition', async () => {
    const sub = await env.givenActive();
    const auditBefore = env.db.audit(sub.id).length;
    await env.webhooks.deliver(Hook.succeeded().forSubscription(sub.id).forInvoice('inv_renewal').withAmount(1900).build());

    expect(env.db.invoices(sub.id)).toHaveLength(2);
    expect(env.db.audit(sub.id)).toHaveLength(auditBefore);
  });

  it('payment.refunded marks the invoice refunded without changing the subscription state', async () => {
    const sub = await env.givenTrialing();
    await env.webhooks.deliver(Hook.succeeded().forSubscription(sub.id).forInvoice('inv_ref').build());
    await env.webhooks.deliver(Hook.refunded().forSubscription(sub.id).forInvoice('inv_ref').build());

    expect(env.db.invoices(sub.id)).toEqual([expect.objectContaining({ id: 'inv_ref', status: 'refunded' })]);
    expect(env.db.subscription(sub.id).status).toBe('active');
    env.db.assertConsistent(sub.id);
  });

  it('payment.refunded for an unknown invoice is ignored', async () => {
    const sub = await env.givenActive();
    const res = await env.webhooks.deliver(Hook.refunded().forSubscription(sub.id).forInvoice('inv_none').build());
    expect(res.body.outcome).toBe('ignored');
  });

  it('bonus: parallel delivery of the same event applies it exactly once', async () => {
    const sub = await env.givenTrialing();
    const evt = Hook.succeeded().forSubscription(sub.id).withEventId('evt_race').build();

    const results = await Promise.all(Array.from({ length: 5 }, () => env.webhooks.deliver(evt)));

    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => !r.body.duplicate)).toHaveLength(1);
    expect(env.db.invoices(sub.id)).toHaveLength(1);
    expect(env.db.audit(sub.id).filter((a) => a.to === 'active')).toHaveLength(1);
    env.db.assertConsistent(sub.id);
  });

  it('bonus: racing success and failure for different invoices keeps state consistent', async () => {
    const sub = await env.givenTrialing();
    await Promise.all([
      env.webhooks.deliver(Hook.succeeded().forSubscription(sub.id).forInvoice('inv_a').build()),
      env.webhooks.deliver(Hook.failed().forSubscription(sub.id).forInvoice('inv_b').build()),
    ]);

    expect(['active', 'past_due']).toContain(env.db.subscription(sub.id).status);
    env.db.assertConsistent(sub.id);
  });
});
