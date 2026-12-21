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
  ('feature_flags', '{"external_sends":false,"ai_report_wording":false,"client_portal":false}'),
  -- PLACEHOLDER (gap G2): file formats accepted for draft versions, by creative type
  ('asset_formats', '{"video":["mp4","mov","webm","m4v"],"static":["png","jpg","jpeg","webp","gif","pdf","psd","ai","fig"]}'),
  -- PLACEHOLDER: required outputs a creative gets when none are set (spec codes)
  ('default_outputs', '{"video":["reel_9x16"],"static":["static_1x1"]}')
on conflict (scope, setting_key) do nothing;

-- PLACEHOLDER output spec catalogue (gap G2). Ops can edit it in the app.
insert into public.output_specs (code, label, kind, width, height, duration_sec, formats, max_size_mb) values
  ('reel_9x16',     'Reel / Story 9:16 (1080×1920)',   'video',  1080, 1920, null, '{mp4,mov}', 500),
  ('feed_4x5_video','Feed video 4:5 (1080×1350)',      'video',  1080, 1350, null, '{mp4,mov}', 500),
  ('feed_1x1_video','Feed video 1:1 (1080×1080)',      'video',  1080, 1080, null, '{mp4,mov}', 500),
  ('wide_16x9',     'Wide 16:9 (1920×1080)',           'video',  1920, 1080, null, '{mp4,mov}', 800),
  ('static_1x1',    'Static 1:1 (1080×1080)',          'static', 1080, 1080, null, '{png,jpg,jpeg}', 20),
  ('static_4x5',    'Static 4:5 (1080×1350)',          'static', 1080, 1350, null, '{png,jpg,jpeg}', 20),
  ('story_9x16',    'Story 9:16 static (1080×1920)',   'static', 1080, 1920, null, '{png,jpg,jpeg}', 20),
  ('banner_300x250','Banner 300×250',                  'static',  300,  250, null, '{png,jpg,jpeg,gif}', 2),
  ('banner_728x90', 'Banner 728×90',                   'static',  728,   90, null, '{png,jpg,jpeg,gif}', 2),
  ('banner_160x600','Banner 160×600',                  'static',  160,  600, null, '{png,jpg,jpeg,gif}', 2),
  ('banner_320x50', 'Banner 320×50',                   'static',  320,   50, null, '{png,jpg,jpeg,gif}', 2)
on conflict (code) do nothing;

-- PLACEHOLDER QC checklists by format (SRS §9 groups; gap G1). Ops can refine the wording with the product owner.
insert into public.qc_checklist_templates (code, label, kind) values
  ('video_default',  'Video QC checklist',  'video'),
  ('static_default', 'Static / banner QC checklist', 'static')
on conflict (code) do nothing;

insert into public.qc_checklist_items (template_id, group_name, label, required, position)
select t.id, i.g, i.l, i.r, i.p
from public.qc_checklist_templates t
join (values
  ('video_default',  'brand_commercial', 'Correct logo, brand and product',                                   true,  10),
  ('video_default',  'brand_commercial', 'Offer, price, validity and CTA match the approved brief',            true,  20),
  ('video_default',  'brand_commercial', 'No unsupported claim',                                               true,  30),
  ('video_default',  'creative_content', 'Follows the approved script and storyboard',                         true,  40),
  ('video_default',  'creative_content', 'Spelling and subtitles are correct',                                 true,  50),
  ('video_default',  'creative_content', 'Audio is clear and balanced',                                        true,  60),
  ('video_default',  'creative_content', 'Visual quality and readability',                                     true,  70),
  ('video_default',  'technical',        'Dimensions and duration match the required output',                  true,  80),
  ('video_default',  'technical',        'Export format and file integrity',                                   true,  90),
  ('video_default',  'technical',        'Safe placement of text and logos',                                   false, 100),
  ('video_default',  'rights_approval',  'Talent and asset usage rights are valid for the intended use',       true,  110),
  ('static_default', 'brand_commercial', 'Correct logo, brand and product',                                   true,  10),
  ('static_default', 'brand_commercial', 'Offer, price, validity and CTA match the approved brief',            true,  20),
  ('static_default', 'brand_commercial', 'No unsupported claim',                                               true,  30),
  ('static_default', 'creative_content', 'Approved copy used; spelling is correct',                            true,  40),
  ('static_default', 'creative_content', 'Visual quality and readability',                                     true,  50),
  ('static_default', 'technical',        'Dimensions match the required output',                               true,  60),
  ('static_default', 'technical',        'Export format and file integrity',                                   true,  70),
  ('static_default', 'technical',        'Safe placement of text and logos',                                   false, 80),
  ('static_default', 'rights_approval',  'Talent and asset usage rights are valid for the intended use',       true,  90)
) as i (code, g, l, r, p) on i.code = t.code
where not exists (select 1 from public.qc_checklist_items x where x.template_id = t.id);
