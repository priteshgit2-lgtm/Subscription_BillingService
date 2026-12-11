export type PlanName = 'basic' | 'pro';

// Strategy: each plan owns its price and trial rules.
export interface PlanStrategy {
  readonly name: PlanName;
  readonly priceCents: number;
  readonly currency: 'USD';
  readonly trialDays: number;
}

const PLANS: Record<PlanName, PlanStrategy> = {
  basic: { name: 'basic', priceCents: 1900, currency: 'USD', trialDays: 0 },
  pro: { name: 'pro', priceCents: 4900, currency: 'USD', trialDays: 14 },
};

export function getPlan(name: unknown): PlanStrategy | undefined {
  return typeof name === 'string' && Object.hasOwn(PLANS, name) ? PLANS[name as PlanName] : undefined;
}

export const MAX_FAILED_ATTEMPTS = 3;
