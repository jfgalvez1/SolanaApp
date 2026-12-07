-- Activity log for booking requests, reservations, and expenses.
-- Run in the Supabase SQL Editor. Safe to re-run.

create table if not exists activity_logs (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties(id),
  actor_id uuid references auth.users(id) on delete set null,
  actor_name text not null,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  related_type text,
  related_id uuid,
  summary text not null,
  changes jsonb not null default '[]',
  created_at timestamptz not null default now()
);

create index if not exists activity_logs_property_created_idx
  on activity_logs (property_id, created_at desc);

create index if not exists activity_logs_entity_idx
  on activity_logs (entity_type, entity_id, created_at desc);

create index if not exists activity_logs_related_idx
  on activity_logs (related_type, related_id, created_at desc);

alter table activity_logs enable row level security;

drop policy if exists "Users can view activity for own properties" on activity_logs;
create policy "Users can view activity for own properties"
  on activity_logs for select
  using (
    property_id in (select id from properties where user_id = auth.uid())
  );

drop policy if exists "Users can insert activity for own properties" on activity_logs;
create policy "Users can insert activity for own properties"
  on activity_logs for insert
  with check (
    property_id in (select id from properties where user_id = auth.uid())
    and actor_id = auth.uid()
  );
