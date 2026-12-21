import { expect, test } from 'bun:test';
import { extractQueryLabels } from './query-labels';

test.each([
  ['SELECT * FROM "public"."User" WHERE email = $1', 'select', 'User'],
  ['insert into public.users (email) values ($1)', 'insert', 'users'],
  ['UPDATE ONLY "public"."User" SET name = $1', 'update', 'User'],
  ['DELETE FROM "users" WHERE id = $1', 'delete', 'users'],
  ['/* outer /* FROM private */ comment */ -- query\nSELECT * FROM users', 'select', 'users'],
  ["SELECT 'FROM personal_email', E'FROM secret\\\'value', $$FROM secret$$, $tag$FROM secret$tag$ FROM users", 'select', 'users'],
  ["SELECT 'FROM personal_email'", 'select', 'unknown'],
  ['SELECT $태그$FROM personal_email$태그$ FROM users', 'select', 'users'],
  ["SELECT 'FROM personal_email", 'select', 'unknown'],
  ['SELECT "FROM personal_email', 'select', 'unknown'],
  ['SELECT * FROM (SELECT * FROM users) nested', 'select', 'unknown'],
  ['SELECT "FROM", "User" FROM "public"."real"', 'select', 'real'],
  ['WITH x AS (SELECT * FROM secrets) UPDATE users SET name = $1', 'update', 'users'],
  ['WITH x AS (SELECT * FROM users) SELECT * FROM x', 'select', 'x'],
  ['SELECT * FROM "odd""table"', 'select', 'odd"table'],
  ['SELECT * FROM users; DELETE FROM other', 'select', 'users'],
  ['BEGIN', 'other', 'unknown'],
  ['COMMIT', 'other', 'unknown'],
  ['ROLLBACK', 'other', 'unknown'],
  ['', 'other', 'unknown'],
])('labels for %s', (query, operation, model) => {
  expect(extractQueryLabels(query)).toEqual({ operation, model });
});
