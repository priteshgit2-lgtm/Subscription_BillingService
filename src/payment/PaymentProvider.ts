// Adapter / DI seam: the service only knows this interface.
export interface ChargeRequest {
  customerId: string;
  paymentMethodId: string;
  amount: number;
  currency: string;
  idempotencyKey: string;
}

export interface ChargeResult {
  status: 'succeeded' | 'declined';
  reference: string;
  declineReason?: string;
}

export class ProviderTimeoutError extends Error {
  constructor() {
    super('Payment provider timed out');
  }
}

export interface PaymentProvider {
  charge(request: ChargeRequest): Promise<ChargeResult>;
}

export interface Notifier {
  notify(subscriptionId: string, kind: 'activated' | 'past_due' | 'canceled'): void;
}

export const noopNotifier: Notifier = { notify() {} };
