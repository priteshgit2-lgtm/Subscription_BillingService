export class SubscriptionRequestBuilder {
  private data: Record<string, unknown> = {
    customer_id: 'cust_001',
    plan: 'pro',
    payment_method_id: 'pm_test_visa_4242',
  };

  static aSubscription() { return new SubscriptionRequestBuilder(); }

  forCustomer(id: string) { this.data.customer_id = id; return this; }
  onPlan(plan: string) { this.data.plan = plan; return this; }
  withPaymentMethod(id: string) { this.data.payment_method_id = id; return this; }
  without(field: string) { delete this.data[field]; return this; }
  build() { return { ...this.data }; }
}

export type WebhookType = 'payment.succeeded' | 'payment.failed' | 'payment.refunded';

let counter = 0;

export class WebhookPayloadBuilder {
  private data: Record<string, unknown> = {
    event_id: `evt_${++counter}`,
    type: 'payment.succeeded',
    subscription_id: 'sub_001',
    invoice_id: `inv_ext_${counter}`,
    amount: 4900,
    currency: 'USD',
  };

  static aWebhook() { return new WebhookPayloadBuilder(); }
  static succeeded() { return new WebhookPayloadBuilder().ofType('payment.succeeded'); }
  static failed() { return new WebhookPayloadBuilder().ofType('payment.failed'); }
  static refunded() { return new WebhookPayloadBuilder().ofType('payment.refunded'); }

  ofType(type: WebhookType) { this.data.type = type; return this; }
  forSubscription(id: string) { this.data.subscription_id = id; return this; }
  forInvoice(id: string) { this.data.invoice_id = id; return this; }
  withEventId(id: string) { this.data.event_id = id; return this; }
  withAmount(amount: unknown) { this.data.amount = amount; return this; }
  without(field: string) { delete this.data[field]; return this; }
  build() { return { ...this.data }; }
}
