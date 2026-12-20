-- Armada driver-location and wallet-low-balance webhooks.
-- See docs/ARMADA_DELIVERY.md.

-- Latest known driver position for an in-flight Armada delivery, overwritten on
-- every driver-location callback (Armada sends one every 15-60 s).
alter table orders add column armada_driver_latitude double precision;
alter table orders add column armada_driver_longitude double precision;
alter table orders add column armada_driver_location_at timestamptz;

-- Raw log of driver/wallet callbacks that could not be matched to an order
-- (driver tests, wallet alerts) so the payload shape can be inspected. Only
-- the service role touches it: RLS on, no policies.
create table armada_webhook_events (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('driver', 'wallet')),
  matched boolean not null default false,
  payload jsonb,
  created_at timestamptz not null default now()
);
alter table armada_webhook_events enable row level security;
create index armada_webhook_events_created_idx on armada_webhook_events (created_at desc);
