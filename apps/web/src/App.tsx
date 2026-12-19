import { supabaseConfigured } from './lib/supabase';

const flow = [
  'Brand brief',
  'Approved concept',
  'Talent & shoot',
  'Edit / design',
  'QC',
  'Client approval',
  'Delivery',
  'Client value update',
];

export function App() {
  return (
    <main className="shell">
      <header>
        <h1>PROJECT ZERØ</h1>
        <p className="tag">Zero Chaos. Zero Friction. Infinite Efficiency.</p>
      </header>

      <section aria-labelledby="status">
        <h2 id="status">Phase 0 skeleton</h2>
        <p>
          Backend:{' '}
          <strong>{supabaseConfigured ? 'Supabase configured' : 'not configured — copy .env.example to apps/web/.env.local'}</strong>
        </p>
      </section>

      <section aria-labelledby="flow">
        <h2 id="flow">Primary creative flow</h2>
        <ol className="flow">
          {flow.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </section>
    </main>
  );
}
