import { Status, LifecycleEvent } from '../domain/stateMachine';
import { PlanName } from '../domain/plans';

export interface Customer { id: string; name: string }

export interface SubscriptionRow {
  id: string;
  customer_id: string;
  plan: PlanName;
  payment_method_id: string;
  status: Status;
  price_cents: number;
  trial_ends_at: string | null;
  failed_attempts: number;
  created_at: string;
  updated_at: string;
}

export interface InvoiceRow {
  id: string;
  subscription_id: string;
  amount: number;
  currency: string;
  status: 'paid' | 'failed' | 'refunded';
  provider_reference: string | null;
  failure_reason: string | null;
  source: 'api' | 'webhook';
  created_at: string;
}

export interface WebhookEventRow {
  event_id: string;
  type: string;
  subscription_id: string;
  outcome: 'applied' | 'ignored';
  received_count: number;
  first_received_at: string;
}

export interface AuditRow {
  subscription_id: string;
  from: Status | null;
  to: Status;
  trigger: LifecycleEvent | 'created';
  at: string;
}

// Repository layer: all persistence access goes through these classes.
export class Store {
  customers = new Map<string, Customer>();
  subscriptions = new Map<string, SubscriptionRow>();
  invoices: InvoiceRow[] = [];
  webhookEvents = new Map<string, WebhookEventRow>();
  audit: AuditRow[] = [];
  private seq = 0;

  nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${String(this.seq).padStart(3, '0')}`;
  }
}

export class CustomerRepository {
  constructor(private s: Store) {}
  add(c: Customer) { this.s.customers.set(c.id, c); }
  exists(id: string) { return this.s.customers.has(id); }
}

export class SubscriptionRepository {
  constructor(private s: Store) {}
  insert(row: SubscriptionRow) { this.s.subscriptions.set(row.id, row); }
  find(id: string): SubscriptionRow | undefined {
    const r = this.s.subscriptions.get(id);
    return r && { ...r };
  }
  save(row: SubscriptionRow) { this.s.subscriptions.set(row.id, { ...row }); }
  all(): SubscriptionRow[] { return [...this.s.subscriptions.values()].map((r) => ({ ...r })); }
  count() { return this.s.subscriptions.size; }
}

export class InvoiceRepository {
  constructor(private s: Store) {}
  insert(row: InvoiceRow) { this.s.invoices.push(row); }
  find(subscriptionId: string, id: string): InvoiceRow | undefined {
    return this.s.invoices.find((i) => i.subscription_id === subscriptionId && i.id === id);
  }
  forSubscription(subscriptionId: string): InvoiceRow[] {
    return this.s.invoices.filter((i) => i.subscription_id === subscriptionId).map((i) => ({ ...i }));
  }
  all(): InvoiceRow[] { return this.s.invoices.map((i) => ({ ...i })); }
}

export class WebhookEventRepository {
  constructor(private s: Store) {}
  find(eventId: string) { return this.s.webhookEvents.get(eventId); }
  insert(row: WebhookEventRow) { this.s.webhookEvents.set(row.event_id, row); }
  all(): WebhookEventRow[] { return [...this.s.webhookEvents.values()].map((e) => ({ ...e })); }
}

export class AuditRepository {
  constructor(private s: Store) {}
  append(row: AuditRow) { this.s.audit.push(row); }
  forSubscription(id: string): AuditRow[] { return this.s.audit.filter((a) => a.subscription_id === id).map((a) => ({ ...a })); }
}

export interface Repositories {
  customers: CustomerRepository;
  subscriptions: SubscriptionRepository;
  invoices: InvoiceRepository;
  webhookEvents: WebhookEventRepository;
  audit: AuditRepository;
  store: Store;
}

export function createRepositories(store = new Store()): Repositories {
  return {
    store,
    customers: new CustomerRepository(store),
    subscriptions: new SubscriptionRepository(store),
    invoices: new InvoiceRepository(store),
    webhookEvents: new WebhookEventRepository(store),
    audit: new AuditRepository(store),
  };
}
