import { describe, expect, it } from 'vitest';
import { InvalidTransitionError, LifecycleEvent, Status, transition, TRANSITIONS } from '../../src/domain/stateMachine';

const VALID: Array<[Status, LifecycleEvent, Status]> = [
  ['trialing', 'trial_charge_succeeded', 'active'],
  ['trialing', 'trial_charge_failed', 'past_due'],
  ['active', 'recurring_charge_failed', 'past_due'],
  ['past_due', 'retry_charge_succeeded', 'active'],
  ['past_due', 'retries_exhausted', 'canceled'],
  ['active', 'cancel', 'canceled'],
  ['trialing', 'cancel', 'canceled'],
];

const ALL_STATUSES: Status[] = ['trialing', 'active', 'past_due', 'canceled'];
const ALL_EVENTS: LifecycleEvent[] = [
  'trial_charge_succeeded', 'trial_charge_failed', 'recurring_charge_failed',
  'retry_charge_succeeded', 'retries_exhausted', 'cancel',
];

describe('state machine (unit)', () => {
  it.each(VALID)('%s --%s--> %s', (from, event, to) => {
    expect(transition(from, event)).toBe(to);
  });

  it('rejects every transition not in the lifecycle diagram', () => {
    const valid = new Set(VALID.map(([f, e]) => `${f}:${e}`));
    for (const s of ALL_STATUSES) {
      for (const e of ALL_EVENTS) {
        if (valid.has(`${s}:${e}`)) continue;
        expect(() => transition(s, e), `${s}:${e}`).toThrow(InvalidTransitionError);
      }
    }
  });

  it('canceled is terminal', () => {
    expect(Object.keys(TRANSITIONS.canceled)).toHaveLength(0);
  });
});
