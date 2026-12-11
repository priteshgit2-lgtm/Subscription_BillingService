export type Status = 'trialing' | 'active' | 'past_due' | 'canceled';

export type LifecycleEvent =
  | 'trial_charge_succeeded'
  | 'trial_charge_failed'
  | 'recurring_charge_failed'
  | 'retry_charge_succeeded'
  | 'retries_exhausted'
  | 'cancel';

export class InvalidTransitionError extends Error {
  constructor(public readonly from: Status, public readonly event: LifecycleEvent) {
    super(`Invalid transition: ${event} from ${from}`);
  }
}

// The single source of truth for the lifecycle; anything absent is illegal.
export const TRANSITIONS: Readonly<Record<Status, Partial<Record<LifecycleEvent, Status>>>> = {
  trialing: { trial_charge_succeeded: 'active', trial_charge_failed: 'past_due', cancel: 'canceled' },
  active: { recurring_charge_failed: 'past_due', cancel: 'canceled' },
  past_due: { retry_charge_succeeded: 'active', retries_exhausted: 'canceled' },
  canceled: {},
};

export function transition(from: Status, event: LifecycleEvent): Status {
  const to = TRANSITIONS[from][event];
  if (!to) throw new InvalidTransitionError(from, event);
  return to;
}

export function canTransition(from: Status, event: LifecycleEvent): boolean {
  return TRANSITIONS[from][event] !== undefined;
}
