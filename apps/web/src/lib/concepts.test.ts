import { describe, expect, it } from 'vitest';
import {
  conceptProblems, draftFromVersion, emptyConceptDraft, offerInEffect, parseTags, toConceptPayload, type ConceptDraft,
} from './concepts';
import type { ConceptVersionRow } from './types';

const complete = (over: Partial<ConceptDraft> = {}): ConceptDraft => ({
  ...emptyConceptDraft(),
  hook: 'A hook', script: 'A script', route: 'shoot', offerId: 'offer-1', sourceVerified: true,
  ...over,
});

describe('parseTags', () => {
  it('trims, lower-cases, drops blanks and repeats', () => {
    expect(parseTags(' Diwali, diwali ,, Gifting ')).toEqual(['diwali', 'gifting']);
    expect(parseTags('')).toEqual([]);
  });
});

describe('conceptProblems', () => {
  it('a complete video concept has no problems', () => {
    expect(conceptProblems(complete(), 'video', 1, true)).toEqual([]);
  });

  it('lists what a video concept is missing', () => {
    const problems = conceptProblems(emptyConceptDraft(), 'video', 1, true);
    expect(problems).toContain('Add the hook.');
    expect(problems).toContain('Add the script.');
    expect(problems).toContain('Choose whether this needs a shoot or uses existing footage.');
    expect(problems).toContain('Select the offer this concept promotes.');
    expect(problems).toContain('Confirm the offer and source have been verified.');
  });

  it('a static brief needs its brief, not a hook, script or route', () => {
    const d = complete({ hook: '', script: '', route: '' });
    expect(conceptProblems(d, 'static', 1, true)).toEqual(['Add the static design brief.']);
    expect(conceptProblems({ ...d, staticBrief: 'Banner' }, 'static', 1, true)).toEqual([]);
  });

  it('flags an offer that is not in effect, a missing change note on revisions, and too many tags', () => {
    expect(conceptProblems(complete(), 'video', 1, false)).toEqual(['The selected offer is not in effect today.']);
    expect(conceptProblems(complete(), 'video', 2, true)).toEqual(['Describe what changed from the previous version.']);
    expect(conceptProblems(complete({ changeNote: 'New hook' }), 'video', 2, true)).toEqual([]);
    const many = Array.from({ length: 11 }, (_, i) => `t${i}`).join(',');
    expect(conceptProblems(complete({ tags: many }), 'video', 1, true)).toEqual(['Use at most 10 tags.']);
  });
});

describe('toConceptPayload', () => {
  it('sends only the fields that belong to the format', () => {
    const video = toConceptPayload(complete({ staticBrief: 'ignored' }), 'video', 1, false);
    expect(video).toMatchObject({ hook: 'A hook', script: 'A script', production_route: 'shoot' });
    expect(video).not.toHaveProperty('static_brief');
    const stat = toConceptPayload(complete({ staticBrief: 'Banner' }), 'static', 1, false);
    expect(stat).toMatchObject({ static_brief: 'Banner' });
    expect(stat).not.toHaveProperty('hook');
    expect(stat).not.toHaveProperty('production_route');
  });

  it('while creating, an empty offer or product is left out so the server can default it; while editing it can be cleared', () => {
    const creating = toConceptPayload(complete({ offerId: '', productId: '' }), 'video', 1, true);
    expect(creating).not.toHaveProperty('offer_asset_id');
    expect(creating).not.toHaveProperty('product_asset_id');
    const editing = toConceptPayload(complete({ offerId: '', productId: '' }), 'video', 1, false);
    expect(editing).toMatchObject({ offer_asset_id: null, product_asset_id: null });
  });

  it('sends the change note only for revisions, and tidied tags', () => {
    expect(toConceptPayload(complete({ changeNote: 'x' }), 'video', 1, false)).not.toHaveProperty('change_note');
    expect(toConceptPayload(complete({ changeNote: 'x', tags: 'A, a, b' }), 'video', 2, false))
      .toMatchObject({ change_note: 'x', tags: ['a', 'b'] });
  });
});

describe('draftFromVersion and offerInEffect', () => {
  it('fills the form from a stored version', () => {
    const v = {
      hook: 'H', script: 'S', storyboard: null, static_brief: null, production_route: 'existing_footage',
      offer_asset_id: 'o1', source_verified: true, source_note: 'n', change_note: null,
    } as ConceptVersionRow;
    const d = draftFromVersion({ angle: 'A', tags: ['x', 'y'], product_asset_id: 'p1' }, v);
    expect(d).toMatchObject({ angle: 'A', tags: 'x, y', productId: 'p1', hook: 'H', route: 'existing_footage', offerId: 'o1', sourceVerified: true });
    expect(draftFromVersion({ angle: null, tags: [], product_asset_id: null }, null)).toEqual(emptyConceptDraft());
  });

  it('an offer is in effect from its start date to its end date, inclusive', () => {
    expect(offerInEffect({ effective_from: '2026-12-01', effective_to: null }, '2026-12-20')).toBe(true);
    expect(offerInEffect({ effective_from: '2026-12-21', effective_to: null }, '2026-12-20')).toBe(false);
    expect(offerInEffect({ effective_from: '2026-12-01', effective_to: '2026-12-20' }, '2026-12-20')).toBe(true);
    expect(offerInEffect({ effective_from: '2026-12-01', effective_to: '2026-12-19' }, '2026-12-20')).toBe(false);
  });
});
