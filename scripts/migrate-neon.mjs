#!/usr/bin/env node
// Applies the database to a Neon project: roles bootstrap, then each migration once (in order),
// then the seed on a first run. Uses the OWNER connection string in DATABASE_URL (server-only).
// Usage: DATABASE_URL=postgres://... node scripts/migrate-neon.mjs [--dry-run]
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

const dry = process.argv.includes('--dry-run');
const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const sqlFiles = (dir) => readdirSync(join(root, dir)).filter((f) => f.endsWith('.sql')).sort();
const steps = [
  { name: 'neon/00_roles.sql', path: 'supabase/neon/00_roles.sql', always: true },
  ...sqlFiles('supabase/migrations').map((f) => ({ name: f, path: `supabase/migrations/${f}` })),
  { name: 'seed/seed.sql', path: 'supabase/seed/seed.sql' },
];

if (dry) {
  for (const s of steps) console.log(s.name);
  process.exit(0);
}
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: true } });
await client.connect();
try {
  await client.query(
    'create table if not exists public.schema_migrations (name text primary key, applied_at timestamptz not null default now())',
  );
  for (const s of steps) {
    const done = await client.query('select 1 from public.schema_migrations where name = $1', [s.name]);
    if (done.rowCount && !s.always) {
      console.log(`skip   ${s.name}`);
      continue;
    }
    const sql = readFileSync(join(root, s.path), 'utf8');
    await client.query('begin');
    try {
      await client.query(sql);
      await client.query('insert into public.schema_migrations (name) values ($1) on conflict do nothing', [s.name]);
      await client.query('commit');
      console.log(`apply  ${s.name}`);
    } catch (e) {
      await client.query('rollback');
      throw new Error(`${s.name}: ${e.message}`);
    }
  }
} finally {
  await client.end();
}
