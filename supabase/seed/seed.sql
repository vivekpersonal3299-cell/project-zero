-- PROJECT ZERØ · Reference seed data (safe for every environment).
-- Values marked PLACEHOLDER wait on product-owner decisions (docs/DECISIONS.md).

insert into public.departments (code, name) values
  ('OPS',      'Operations'),
  ('IDEATION', 'Ideation & Scriptwriting'),
  ('TALENT',   'Talent Management'),
  ('PROD',     'Shoot & Production'),
  ('EDIT',     'Video Editing'),
  ('DESIGN',   'Graphic Design'),
  ('QC',       'Quality Control')
on conflict (code) do nothing;

insert into public.settings (setting_key, value) values
  -- PLACEHOLDER (D2): working calendar and daily report cutoff, IST
  ('working_calendar', '{"timezone":"Asia/Kolkata","days":["mon","tue","wed","thu","fri","sat"],"start":"10:00","end":"19:00"}'),
  ('daily_report_cutoff', '{"time":"18:30"}'),
  -- PLACEHOLDER (D2 / gap G6): complexity scale with point weights
  ('complexity_scale', '{"S":1,"M":2,"L":3,"XL":5}'),
  -- PLACEHOLDER (D2 / gap G7): monthly carryover policy
  ('carryover_policy', '{"mode":"carry_unfinished_to_next_month"}'),
  -- PLACEHOLDER (D2): reminder before due, escalation after due
  ('escalation_sla', '{"remind_hours_before_due":24,"escalate_hours_after_due":4}'),
  -- PLACEHOLDER (D2): pre-production checklist that gates a shoot being Ready (FR-22)
  ('shoot_checklist', '{"items":[{"code":"products","label":"Products ready"},{"code":"props","label":"Props ready","mandatory":false},{"code":"equipment","label":"Equipment booked"},{"code":"scripts","label":"Approved scripts and shot list printed"},{"code":"talent","label":"Talent confirmed"},{"code":"location","label":"Location confirmed"},{"code":"rights","label":"Usage rights in place"},{"code":"budget","label":"Budget approved"}]}'),
  -- PLACEHOLDER (D3 / gap G11): expense overspend policy (INR). tolerance_pct: overspend beyond this with no
  -- explanation escalates to admin; ops_limit: overspend above this needs an admin, not operations.
  ('expense_policy', '{"tolerance_pct":10,"ops_limit":50000,"currency":"INR"}'),
  -- PLACEHOLDER (D3): flag talent usage rights this many days before they end
  ('rights_expiry_warning_days', '{"days":30}'),
  -- Feature flags (NFR-09): every external/P1 capability starts off
  ('feature_flags', '{"external_sends":false,"ai_report_wording":false,"client_portal":false}')
on conflict (scope, setting_key) do nothing;
