-- The tables of the event log "elog"."log_entries": one head row per scope, the collapsed entries and
-- each producer's last batch.
create schema if not exists "elog";

create table "elog"."log_heads" (
  scope text primary key,
  epoch text not null,
  seq bigint not null default 0,
  floor bigint not null default 0,
  size bigint not null default 0,
  gone_at timestamptz
);

create table "elog"."log_entries" (
  scope text not null,
  seq bigint not null,
  pos bigint not null,
  key text,
  rev bigint,
  field text,
  at timestamptz not null,
  v bigint not null,
  body jsonb,
  removed boolean,
  type text generated always as (body ->> 'type') stored,
  primary key (scope, seq)
);

create unique index "log_entries_scope_key" on "elog"."log_entries" (scope, key) where key is not null;
create index "log_entries_scope_pos" on "elog"."log_entries" (scope, pos);

create table "elog"."log_producers" (
  scope text not null,
  producer text not null,
  last_batch bigint not null,
  seen_at timestamptz not null,
  primary key (scope, producer)
);

alter table "elog"."log_heads" enable row level security;
alter table "elog"."log_heads" force row level security;
create policy "log_heads_scope" on "elog"."log_heads" to "keel_elpg_app"
  using (scope = current_setting('app.scope', true))
  with check (scope = current_setting('app.scope', true));

alter table "elog"."log_entries" enable row level security;
alter table "elog"."log_entries" force row level security;
create policy "log_entries_scope" on "elog"."log_entries" to "keel_elpg_app"
  using (scope = current_setting('app.scope', true))
  with check (scope = current_setting('app.scope', true));

alter table "elog"."log_producers" enable row level security;
alter table "elog"."log_producers" force row level security;
create policy "log_producers_scope" on "elog"."log_producers" to "keel_elpg_app"
  using (scope = current_setting('app.scope', true))
  with check (scope = current_setting('app.scope', true));
