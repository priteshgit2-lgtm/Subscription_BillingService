import { vi } from 'vitest';
import { ChargeRequest, ChargeResult, Notifier, PaymentProvider, ProviderTimeoutError } from '../../src/payment/PaymentProvider';

export type Outcome = 'success' | 'decline' | 'timeout';

// Test double: configurable outcomes, records every call for later assertion.
export class FakePaymentProvider implements PaymentProvider {
  private queue: Outcome[] = [];
  private fallback: Outcome = 'success';
  readonly charge = vi.fn(async (req: ChargeRequest): Promise<ChargeResult> => {
    const outcome = this.queue.shift() ?? this.fallback;
    if (outcome === 'timeout') throw new ProviderTimeoutError();
    const reference = `ch_${this.charge.mock.calls.length}`;
    return outcome === 'success'
      ? { status: 'succeeded', reference }
      : { status: 'declined', reference, declineReason: 'card_declined' };
  });

  alwaysRespond(outcome: Outcome) { this.fallback = outcome; return this; }
  respondOnce(...outcomes: Outcome[]) { this.queue.push(...outcomes); return this; }
  get callCount() { return this.charge.mock.calls.length; }
  get calls(): ChargeRequest[] { return this.charge.mock.calls.map((c) => c[0]); }
}

export class FakeNotifier implements Notifier {
  readonly sent: Array<{ subscriptionId: string; kind: string }> = [];
  notify(subscriptionId: string, kind: 'activated' | 'past_due' | 'canceled') {
    this.sent.push({ subscriptionId, kind });
  }
  count(subscriptionId: string, kind: string) {
    return this.sent.filter((s) => s.subscriptionId === subscriptionId && s.kind === kind).length;
  }
}
