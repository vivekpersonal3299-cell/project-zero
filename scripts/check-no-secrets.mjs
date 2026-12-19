#!/usr/bin/env node
// NFR-01: no server secrets in browser code. Scans the web app source and its build output.
// Usage: node scripts/check-no-secrets.mjs [dir ...]   (defaults: apps/web/src apps/web/dist)
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';

const dirs = process.argv.slice(2).length ? process.argv.slice(2) : ['apps/web/src', 'apps/web/dist'];
const exts = new Set(['.js', '.mjs', '.ts', '.tsx', '.jsx', '.html', '.css', '.map', '.json']);

const rules = [
  { name: 'service-role env name', re: /SERVICE_ROLE/i },
  { name: 'server-only env name', re: /\b(LLM_API_KEY|DATABASE_URL|SUPABASE_DB_PASSWORD)\b/ },
  { name: 'JWT with service_role claim', re: /eyJ[A-Za-z0-9_-]{10,}\.([A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}/g, check: isServiceJwt },
  { name: 'OpenAI-style secret key', re: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { name: 'Anthropic-style secret key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'private key block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

function isServiceJwt(match) {
  try {
    const payload = JSON.parse(Buffer.from(match[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return payload.role === 'service_role';
  } catch {
    return false;
  }
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (exts.has(extname(p))) yield p;
  }
}

const findings = [];
let scanned = 0;
for (const dir of dirs) {
  if (!existsSync(dir)) continue;
  for (const file of walk(dir)) {
    scanned++;
    const text = readFileSync(file, 'utf8');
    for (const rule of rules) {
      if (rule.check) {
        for (const m of text.matchAll(rule.re)) if (rule.check(m)) findings.push(`${file}: ${rule.name}`);
      } else if (rule.re.test(text)) {
        findings.push(`${file}: ${rule.name}`);
      }
    }
  }
}

if (findings.length) {
  console.error(`Possible secrets in browser code (${findings.length}):\n  ` + findings.join('\n  '));
  process.exit(1);
}
console.log(`No secrets found in ${scanned} browser files.`);
