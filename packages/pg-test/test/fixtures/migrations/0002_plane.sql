-- One plane schema in the template, so a reset by prefix has a schema to keep and reseed.
create schema plane_seed;
create table plane_seed.note (id serial primary key, body text not null);
insert into plane_seed.note (body) values ('template note');
create materialized view plane_seed.note_count as select count(*)::int as n from plane_seed.note;
