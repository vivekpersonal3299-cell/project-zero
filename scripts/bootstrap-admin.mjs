#!/usr/bin/env node
// Creates the FIRST admin. Nobody can invite until an admin exists.
// 1. The person signs up at /sign-up (Neon Auth) and verifies their email.
// 2. Copy their user id from the Neon console (Auth tab) and run:
//      DATABASE_URL=postgres://owner... node scripts/bootstrap-admin.mjs <user-id> "Full Name"
// Refuses to run if an admin already exists.
import pg from 'pg';

const [userId, ...nameParts] = process.argv.slice(2);
const fullName = nameParts.join(' ').trim();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
if (!userId || !uuid.test(userId) || !fullName || !process.env.DATABASE_URL) {
  console.error('Usage: DATABASE_URL=... node scripts/bootstrap-admin.mjs <user-uuid> "Full Name"');
  process.exit(1);
}
const client = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: true } });
await client.connect();
try {
  await client.query('begin');
  const existing = await client.query("select 1 from public.user_roles where role = 'admin' limit 1");
  if (existing.rowCount) throw new Error('an admin already exists; invite further users from the app');
  await client.query("insert into public.profiles (user_id, full_name, status) values ($1, $2, 'active')", [userId, fullName]);
  await client.query("insert into public.user_roles (user_id, role) values ($1, 'admin')", [userId]);
  await client.query('commit');
  console.log(`First admin created: ${fullName} (${userId})`);
} catch (e) {
  await client.query('rollback');
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
