import type { ConceptVersionRow, Format, ProductionRoute } from './types';

/** Form state for one concept version (all text, so inputs stay controlled). */
export interface ConceptDraft {
  angle: string;
  tags: string; // comma separated
  productId: string;
  hook: string;
  script: string;
  storyboard: string;
  staticBrief: string;
  route: '' | 'shoot' | 'existing_footage';
  offerId: string;
  sourceVerified: boolean;
  sourceNote: string;
  changeNote: string;
}

export const MAX_TAGS = 10;

export const ROUTE_LABEL: Record<ProductionRoute, string> = {
  shoot: 'Needs a shoot (goes to production)',
  existing_footage: 'Use existing footage (goes to editing)',
  design: 'Design (goes to graphic design)',
};

export const ROUTE_DEPARTMENT: Record<ProductionRoute, string> = {
  shoot: 'Shoot & Production',
  existing_footage: 'Video Editing',
  design: 'Graphic Design',
};

export function emptyConceptDraft(): ConceptDraft {
  return {
    angle: '', tags: '', productId: '', hook: '', script: '', storyboard: '', staticBrief: '',
    route: '', offerId: '', sourceVerified: false, sourceNote: '', changeNote: '',
  };
}

/** Tags as the server stores them: trimmed, lower-case, no blanks, no repeats. */
export function parseTags(text: string): string[] {
  const seen = new Set<string>();
  for (const raw of text.split(',')) {
    const tag = raw.trim().toLowerCase();
    if (tag) seen.add(tag);
  }
  return [...seen];
}

export function draftFromVersion(
  concept: { angle: string | null; tags: string[]; product_asset_id: string | null },
  v: ConceptVersionRow | null,
): ConceptDraft {
  return {
    angle: concept.angle ?? '',
    tags: concept.tags.join(', '),
    productId: concept.product_asset_id ?? '',
    hook: v?.hook ?? '',
    script: v?.script ?? '',
    storyboard: v?.storyboard ?? '',
    staticBrief: v?.static_brief ?? '',
    route: v?.production_route === 'shoot' || v?.production_route === 'existing_footage' ? v.production_route : '',
    offerId: v?.offer_asset_id ?? '',
    sourceVerified: v?.source_verified ?? false,
    sourceNote: v?.source_note ?? '',
    changeNote: v?.change_note ?? '',
  };
}

/** Is this offer in effect on `today` (YYYY-MM-DD, India time)? */
export function offerInEffect(a: { effective_from: string; effective_to: string | null }, today: string): boolean {
  return a.effective_from <= today && (a.effective_to === null || a.effective_to >= today);
}

/**
 * What still stops this version being submitted. Mirrors the server's checks so people see them early;
 * the server is what actually enforces them.
 */
export function conceptProblems(d: ConceptDraft, format: Format, versionNo: number, offerOk: boolean): string[] {
  const out: string[] = [];
  if (format === 'video') {
    if (!d.hook.trim()) out.push('Add the hook.');
    if (!d.script.trim()) out.push('Add the script.');
    if (!d.route) out.push('Choose whether this needs a shoot or uses existing footage.');
  } else if (!d.staticBrief.trim()) {
    out.push('Add the static design brief.');
  }
  if (!d.offerId) out.push('Select the offer this concept promotes.');
  else if (!offerOk) out.push('The selected offer is not in effect today.');
  if (!d.sourceVerified) out.push('Confirm the offer and source have been verified.');
  if (versionNo > 1 && !d.changeNote.trim()) out.push('Describe what changed from the previous version.');
  if (parseTags(d.tags).length > MAX_TAGS) out.push(`Use at most ${MAX_TAGS} tags.`);
  return out;
}

/**
 * The data sent to save_concept. While creating, an empty offer or product is left out so the server can
 * fall back to what the requirement already says; while editing it is sent so it can be cleared.
 */
export function toConceptPayload(d: ConceptDraft, format: Format, versionNo: number, creating: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {
    angle: d.angle,
    tags: parseTags(d.tags),
    source_verified: d.sourceVerified,
    source_note: d.sourceNote,
  };
  if (!creating || d.productId) out.product_asset_id = d.productId || null;
  if (!creating || d.offerId) out.offer_asset_id = d.offerId || null;
  if (format === 'video') {
    out.hook = d.hook;
    out.script = d.script;
    out.storyboard = d.storyboard;
    out.production_route = d.route || null;
  } else {
    out.static_brief = d.staticBrief;
  }
  if (versionNo > 1) out.change_note = d.changeNote;
  return out;
}
