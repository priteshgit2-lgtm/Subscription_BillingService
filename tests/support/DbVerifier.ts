import { expect } from 'vitest';
import { Repositories } from '../../src/persistence/Store';

// Verification layer: all persistence checks go through repositories, never raw tables.
export class DbVerifier {
  constructor(private repos: Repositories) {}

  subscription(id: string) {
    const row = this.repos.subscriptions.find(id);
    expect(row, `subscription ${id} should be persisted`).toBeDefined();
    return row!;
  }
  invoices(id: string) { return this.repos.invoices.forSubscription(id); }
  audit(id: string) { return this.repos.audit.forSubscription(id); }
  webhookEvents() { return this.repos.webhookEvents.all(); }
  subscriptionCount() { return this.repos.subscriptions.count(); }
  invoiceCount() { return this.repos.invoices.all().length; }

  assertMatchesApi(apiBody: { id: string; status: string; plan: string; price_cents: number }) {
    const row = this.subscription(apiBody.id);
    expect({ status: row.status, plan: row.plan, price: row.price_cents })
      .toEqual({ status: apiBody.status, plan: apiBody.plan, price: apiBody.price_cents });
  }

  // Cross-record business invariants that must hold at every point in the lifecycle.
  assertConsistent(id: string) {
    const sub = this.subscription(id);
    const invoices = this.invoices(id);
    const audit = this.audit(id);

    if (sub.status === 'active') {
      expect(invoices.some((i) => i.status === 'paid' || i.status === 'refunded'),
        'active requires a successful payment record').toBe(true);
    }
    const ids = invoices.map((i) => i.id);
    expect(new Set(ids).size, 'no duplicate invoices').toBe(ids.length);
    const events = this.webhookEvents().map((e) => e.event_id);
    expect(new Set(events).size, 'no duplicate webhook events').toBe(events.length);

    expect(audit.at(-1)?.to, 'last audit entry matches status').toBe(sub.status);
    const canceledAt = audit.findIndex((a) => a.to === 'canceled');
    if (canceledAt >= 0) expect(audit.length - 1, 'canceled is terminal').toBe(canceledAt);
    for (let i = 1; i < audit.length; i++) {
      expect(audit[i].from, 'audit chain is contiguous').toBe(audit[i - 1].to);
      expect(audit[i].at >= audit[i - 1].at, 'audit timestamps monotonic').toBe(true);
    }
    expect(sub.updated_at >= sub.created_at).toBe(true);
  }
}
