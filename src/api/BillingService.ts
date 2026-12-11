import { getPlan, MAX_FAILED_ATTEMPTS } from '../domain/plans';
import { InvalidTransitionError, LifecycleEvent, transition } from '../domain/stateMachine';
import { Notifier, PaymentProvider, ProviderTimeoutError, noopNotifier } from '../payment/PaymentProvider';
import { Repositories, SubscriptionRow } from '../persistence/Store';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export interface WebhookPayload {
  event_id: string;
  type: 'payment.succeeded' | 'payment.failed' | 'payment.refunded';
  subscription_id: string;
  invoice_id: string;
  amount: number;
  currency: string;
}

const WEBHOOK_TYPES = ['payment.succeeded', 'payment.failed', 'payment.refunded'];
const DAY_MS = 86_400_000;

export class BillingService {
  constructor(
    private repos: Repositories,
    private provider: PaymentProvider,
    private notifier: Notifier = noopNotifier,
    private now: () => Date = () => new Date(),
  ) {}

  async createSubscription(body: any) {
    const b = body ?? {};
    for (const f of ['customer_id', 'plan', 'payment_method_id']) {
      if (typeof b[f] !== 'string' || b[f].trim() === '') {
        throw new ApiError(400, 'validation_error', `${f} is required`);
      }
    }
    const plan = getPlan(b.plan);
    if (!plan) throw new ApiError(400, 'invalid_plan', `Unknown plan ${b.plan}`);
    if (!b.payment_method_id.startsWith('pm_')) {
      throw new ApiError(400, 'invalid_payment_method', 'payment_method_id must start with pm_');
    }
    if (!this.repos.customers.exists(b.customer_id)) {
      throw new ApiError(404, 'customer_not_found', `Unknown customer ${b.customer_id}`);
    }

    const ts = this.now();
    const sub: SubscriptionRow = {
      id: this.repos.store.nextId('sub'),
      customer_id: b.customer_id,
      plan: plan.name,
      payment_method_id: b.payment_method_id,
      status: 'trialing',
      price_cents: plan.priceCents,
      trial_ends_at: plan.trialDays > 0 ? new Date(ts.getTime() + plan.trialDays * DAY_MS).toISOString() : null,
      failed_attempts: 0,
      created_at: ts.toISOString(),
      updated_at: ts.toISOString(),
    };
    this.repos.subscriptions.insert(sub);
    this.repos.audit.append({ subscription_id: sub.id, from: null, to: 'trialing', trigger: 'created', at: ts.toISOString() });

    if (plan.trialDays === 0) await this.chargeFirstInvoice(sub.id);
    return this.view(this.repos.subscriptions.find(sub.id)!);
  }

  getSubscription(id: string) {
    return this.view(this.require(id));
  }

  cancel(id: string) {
    const sub = this.require(id);
    try {
      this.apply(sub, 'cancel');
    } catch (e) {
      if (e instanceof InvalidTransitionError) {
        throw new ApiError(409, 'invalid_transition', `Cannot cancel a ${sub.status} subscription`);
      }
      throw e;
    }
    return this.view(this.repos.subscriptions.find(id)!);
  }

  // Stand-in for the scheduler: the trial period has elapsed.
  async endTrial(id: string) {
    const sub = this.require(id);
    if (sub.status !== 'trialing') {
      throw new ApiError(409, 'invalid_transition', `Cannot end trial of a ${sub.status} subscription`);
    }
    await this.chargeFirstInvoice(id);
    return this.view(this.repos.subscriptions.find(id)!);
  }

  handleWebhook(p: any): { duplicate: boolean; outcome: 'applied' | 'ignored' } {
    this.validateWebhook(p);
    const existing = this.repos.webhookEvents.find(p.event_id);
    if (existing) {
      existing.received_count += 1;
      return { duplicate: true, outcome: existing.outcome };
    }
    const sub = this.repos.subscriptions.find(p.subscription_id);
    if (!sub) throw new ApiError(404, 'subscription_not_found', `Unknown subscription ${p.subscription_id}`);

    const applied = this.applyWebhook(sub, p as WebhookPayload);
    this.repos.webhookEvents.insert({
      event_id: p.event_id,
      type: p.type,
      subscription_id: p.subscription_id,
      outcome: applied ? 'applied' : 'ignored',
      received_count: 1,
      first_received_at: this.now().toISOString(),
    });
    return { duplicate: false, outcome: applied ? 'applied' : 'ignored' };
  }

  private validateWebhook(p: any) {
    const bad = (m: string) => new ApiError(400, 'malformed_payload', m);
    if (!p || typeof p !== 'object') throw bad('payload must be an object');
    for (const f of ['event_id', 'subscription_id', 'invoice_id', 'currency']) {
      if (typeof p[f] !== 'string' || !p[f]) throw bad(`${f} is required`);
    }
    if (!WEBHOOK_TYPES.includes(p.type)) throw bad(`unsupported type ${p.type}`);
    if (!Number.isInteger(p.amount) || p.amount <= 0) throw bad('amount must be a positive integer');
  }

  // Returns true when the event changed state/records; false when safely ignored.
  private applyWebhook(sub: SubscriptionRow, p: WebhookPayload): boolean {
    if (sub.status === 'canceled') return false;
    const invoice = this.repos.invoices.find(sub.id, p.invoice_id);
    const base = {
      id: p.invoice_id, subscription_id: sub.id, amount: p.amount, currency: p.currency,
      provider_reference: p.event_id, source: 'webhook' as const, created_at: this.now().toISOString(),
    };

    if (p.type === 'payment.refunded') {
      if (invoice?.status !== 'paid') return false;
      invoice.status = 'refunded';
      return true;
    }

    if (p.type === 'payment.succeeded') {
      if (invoice?.status === 'paid' || invoice?.status === 'refunded') return false;
      if (invoice?.status === 'failed') invoice.status = 'paid';
      else this.repos.invoices.insert({ ...base, status: 'paid', failure_reason: null });
      if (sub.status === 'trialing') this.apply(sub, 'trial_charge_succeeded');
      else if (sub.status === 'past_due') this.apply(sub, 'retry_charge_succeeded');
      return true;
    }

    // payment.failed: a failure that arrives after success for the same invoice must not regress.
    if (invoice) return false;
    this.repos.invoices.insert({ ...base, status: 'failed', failure_reason: 'provider_reported_failure' });
    this.registerFailure(sub);
    return true;
  }

  private registerFailure(sub: SubscriptionRow) {
    if (sub.status === 'trialing') this.apply(sub, 'trial_charge_failed');
    else if (sub.status === 'active') this.apply(sub, 'recurring_charge_failed');
    else if (sub.status === 'past_due') {
      sub.failed_attempts += 1;
      this.repos.subscriptions.save(sub);
      if (sub.failed_attempts >= MAX_FAILED_ATTEMPTS) this.apply(sub, 'retries_exhausted');
    }
  }

  private async chargeFirstInvoice(subId: string) {
    const sub = this.repos.subscriptions.find(subId)!;
    const invoiceId = this.repos.store.nextId('inv');
    const base = {
      id: invoiceId, subscription_id: sub.id, amount: sub.price_cents, currency: 'USD',
      source: 'api' as const, created_at: this.now().toISOString(),
    };
    try {
      const res = await this.provider.charge({
        customerId: sub.customer_id,
        paymentMethodId: sub.payment_method_id,
        amount: sub.price_cents,
        currency: 'USD',
        idempotencyKey: `${sub.id}:${invoiceId}`,
      });
      if (res.status === 'succeeded') {
        this.repos.invoices.insert({ ...base, status: 'paid', provider_reference: res.reference, failure_reason: null });
        this.apply(this.repos.subscriptions.find(subId)!, 'trial_charge_succeeded');
      } else {
        this.repos.invoices.insert({ ...base, status: 'failed', provider_reference: res.reference, failure_reason: res.declineReason ?? 'declined' });
        this.apply(this.repos.subscriptions.find(subId)!, 'trial_charge_failed');
      }
    } catch (e) {
      if (!(e instanceof ProviderTimeoutError)) throw e;
      this.repos.invoices.insert({ ...base, status: 'failed', provider_reference: null, failure_reason: 'timeout' });
      this.apply(this.repos.subscriptions.find(subId)!, 'trial_charge_failed');
    }
  }

  private apply(sub: SubscriptionRow, event: LifecycleEvent) {
    const from = sub.status;
    sub.status = transition(from, event);
    if (sub.status === 'past_due' && from !== 'past_due') sub.failed_attempts = 1;
    if (sub.status === 'active') sub.failed_attempts = 0;
    sub.updated_at = this.now().toISOString();
    this.repos.subscriptions.save(sub);
    this.repos.audit.append({ subscription_id: sub.id, from, to: sub.status, trigger: event, at: sub.updated_at });
    if (sub.status === 'active') this.notifier.notify(sub.id, 'activated');
    if (sub.status === 'past_due') this.notifier.notify(sub.id, 'past_due');
    if (sub.status === 'canceled') this.notifier.notify(sub.id, 'canceled');
  }

  private require(id: string): SubscriptionRow {
    const sub = this.repos.subscriptions.find(id);
    if (!sub) throw new ApiError(404, 'subscription_not_found', `Unknown subscription ${id}`);
    return sub;
  }

  private view(s: SubscriptionRow) {
    return {
      id: s.id,
      customer_id: s.customer_id,
      plan: s.plan,
      status: s.status,
      price_cents: s.price_cents,
      currency: 'USD',
      trial_ends_at: s.trial_ends_at,
      created_at: s.created_at,
    };
  }
}
