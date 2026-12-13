-- The schema the harness's own suite migrates into its template.
create schema app;

create table app.item (
  id bigint generated always as identity primary key,
  name text not null unique,
  owner_scope text not null default 'scope-a'
);
alter table app.item enable row level security;
create policy item_scope on app.item using (owner_scope = current_setting('app.scope', true));

create table app.setting (key text primary key, value text not null);

create sequence app.ticket;

insert into app.item (name) values ('seeded-one'), ('seeded-two');
insert into app.setting (key, value) values ('mode', 'test');
select nextval('app.ticket');
