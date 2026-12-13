-- A schema outside the reset targets that holds a foreign key into app, and an inheritance tree.
create schema audit;
create table audit.log (
  id serial primary key,
  item_id bigint not null references app.item (id),
  note text not null
);
insert into audit.log (item_id, note) values (1, 'seeded log');

create table audit.parent (id int not null, label text not null);
create table audit.child (extra int) inherits (audit.parent);
insert into audit.parent (id, label) values (1, 'parent row');
insert into audit.child (id, label, extra) values (2, 'child row', 0);
