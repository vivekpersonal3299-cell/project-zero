import { PGlite, type Transaction } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Fresh database: Supabase stub → all migrations in order → seed. */
export async function createTestDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(readFileSync(join(root, 'tests/support/supabase-stub.sql'), 'utf8'));
  const migrationsDir = join(root, 'migrations');
  for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
    try {
      await db.exec(readFileSync(join(migrationsDir, file), 'utf8'));
    } catch (err) {
      throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
    }
  }
  await db.exec(readFileSync(join(root, 'seed/seed.sql'), 'utf8'));
  return db;
}

export type Role =
  | 'admin' | 'ops_manager' | 'dept_lead' | 'ideation' | 'talent_manager'
  | 'producer' | 'editor' | 'designer' | 'qc_reviewer' | 'client';

/** Create a profile (as claim_invitation() would), then set status/roles/brands. */
export async function createUser(
  db: PGlite,
  opts: {
    name: string;
    roles: Role[];
    brands?: string[];
    status?: 'invited' | 'active' | 'deactivated';
    department?: string; // department code, e.g. 'EDIT'
  },
): Promise<string> {
  const id = randomUUID();
  await db.query(
    `insert into public.profiles (user_id, full_name, status, department_id)
     values ($1, $2, $3, (select id from public.departments where code = $4))`,
    [id, opts.name, opts.status ?? 'active', opts.department ?? null],
  );
  for (const role of opts.roles) {
    await db.query('insert into public.user_roles (user_id, role) values ($1, $2)', [id, role]);
  }
  for (const brand of opts.brands ?? []) {
    await db.query('insert into public.brand_memberships (brand_id, user_id) values ($1, $2)', [brand, id]);
  }
  return id;
}

export async function createBrand(db: PGlite, code: string, status = 'active'): Promise<string> {
  const res = await db.query<{ id: string }>(
    'insert into public.brands (code, name, status) values ($1, $2, $3) returning id',
    [code, `Brand ${code}`, status],
  );
  return res.rows[0]!.id;
}

/**
 * Run `fn` as an authenticated user, the way PostgREST does it:
 * role = authenticated, request.jwt.claim.sub = user id. Rolls back afterwards.
 */
export async function asUser<T>(
  db: PGlite,
  userId: string,
  fn: (tx: Transaction) => Promise<T>,
  claims?: Record<string, unknown>,
): Promise<T> {
  let result!: T;
  let failure: unknown;
  await db
    .transaction(async (tx) => {
      await tx.query('set local role authenticated');
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
      await setClaims(tx, userId, claims);
      try {
        result = await fn(tx);
      } catch (err) {
        failure = err;
      }
      await tx.rollback();
    })
    .catch(() => undefined);
  if (failure) throw failure;
  return result;
}

/** Same as asUser but COMMITS, for building multi-step scenarios. */
export async function asUserCommit<T>(
  db: PGlite,
  userId: string,
  fn: (tx: Transaction) => Promise<T>,
  claims?: Record<string, unknown>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query('set local role authenticated');
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
    await setClaims(tx, userId, claims);
    return fn(tx);
  });
}

/** Full token claims, as the Data API would expose them (email, email_verified, ...). */
async function setClaims(tx: Transaction, userId: string, claims?: Record<string, unknown>) {
  await tx.query("select set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ sub: userId, role: 'authenticated', ...claims }),
  ]);
}

export function futureDate(days = 7): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return d.toISOString().slice(0, 10);
}
