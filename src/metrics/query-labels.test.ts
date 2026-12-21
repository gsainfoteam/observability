import { expect, test } from 'bun:test';
import { extractQueryLabels } from './query-labels';

test.each([
  ['select "public"."User"."id" from "public"."User" where "id" = $1', 'select', 'User'],
  ['insert into "consent" ("id") values ($1)', 'insert', 'consent'],
  ['update PUBLIC.USERS set "email" = $1', 'update', 'users'],
  ['delete from "refresh_token" where "id" = $1', 'delete', 'refresh_token'],
  ['select count(*) from users', 'select', 'users'],
  ['select (select count(*) from user_pot_room) as current from pot_room', 'select', 'pot_room'],
  ['select "from", from_date from users', 'select', 'users'],
  ['select caféfrom alias from users', 'select', 'users'],
  ["select 'FROM private_value' from users", 'select', 'users'],
  ['select email is distinct from previous_email from users', 'select', 'users'],
  ['select * from (select * from users) nested', 'select', 'unknown'],
  ['select * from generate_series(1, 10)', 'select', 'unknown'],
  ["select 'FROM private_value'", 'select', 'unknown'],
  ['select $$FROM private_value$$', 'select', 'unknown'],
  ['select /* FROM private_value */ 1', 'select', 'unknown'],
  ['BEGIN', 'other', 'unknown'],
])('labels for %s', (query, operation, model) => {
  expect(extractQueryLabels(query)).toEqual({ operation, model });
});
