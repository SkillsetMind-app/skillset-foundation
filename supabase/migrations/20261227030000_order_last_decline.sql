-- Why the last card attempt of an order was refused. Until now a refusal left no
-- trace: a buyer whose bank said no looked the same as one who never tried.
-- Written only by the Stripe webhook. The buyer reads their own order, so codes
-- that point to fraud are stored as a plain refusal (Stripe asks not to reveal
-- them). New columns, no default, nothing rewritten.
alter table public.orders
  add column last_decline_code text,
  add column last_decline_at timestamptz;
