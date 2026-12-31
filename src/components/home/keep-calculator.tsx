"use client";

import { useState } from "react";

import { Amounts } from "@/components/shared/amounts";
import { formatUsd } from "@/data/platform";

export type KeepPlan = { id: string; name: string; fee: number; net: number };

type KeepCalculatorProps = {
  plans: ReadonlyArray<KeepPlan>;
  initialId: string;
  /** Stripe's card processing on the sample sale: the same on every plan. */
  processing: number;
  labels: { plan: string; keep: string; you: string; commission: string; processing: string; note: string };
};

/**
 * What is left of a sample $100 sale on each plan. The numbers come ready from
 * the server (data/plans.ts). Amounts are marked as not translatable, and keyed,
 * so the browser translator never keeps an old one on screen.
 */
export function KeepCalculator({ plans, initialId, processing, labels }: KeepCalculatorProps) {
  const [id, setId] = useState(initialId);
  const plan = plans.find((item) => item.id === id) ?? plans[0];
  const parts = [
    { label: labels.you, amount: plan.net },
    { label: labels.commission, amount: plan.fee },
    { label: labels.processing, amount: processing },
  ];

  return (
    <div className="sh-keep">
      <div className="sh-keep__tabs" role="group" aria-label={labels.plan}>
        {plans.map((item) => (
          <button key={item.id} type="button" aria-pressed={item.id === plan.id} onClick={() => setId(item.id)}>
            {item.name}
          </button>
        ))}
      </div>
      <p className="sh-keep__figure" aria-live="polite">
        <Amounts>{labels.keep}</Amounts>{" "}
        <strong key={plan.id} translate="no">
          {formatUsd(plan.net)}
        </strong>
      </p>
      <div className="sh-keep__bar" aria-hidden="true">
        {parts.map((part) => (
          <i key={part.label} style={{ width: `${part.amount}%` }} />
        ))}
      </div>
      <dl>
        {parts.map((part) => (
          <div key={part.label}>
            <dt>{part.label}</dt>
            <dd key={plan.id} translate="no">
              {formatUsd(part.amount)}
            </dd>
          </div>
        ))}
      </dl>
      <small>
        <Amounts>{labels.note}</Amounts>
      </small>
    </div>
  );
}
