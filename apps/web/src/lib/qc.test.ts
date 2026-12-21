import { describe, expect, it } from 'vitest';
import { approvalBlockers, deliveryBlockers, groupItems, newDeliveryKey, rejectProblem, toResults, type DeliverySummary, type QcItem } from './qc';

const items: QcItem[] = [
  { id: 'a', group: 'brand_commercial', label: 'Logo', required: true },
  { id: 'b', group: 'technical', label: 'Safe area', required: false },
  { id: 'c', group: 'technical', label: 'Dimensions', required: true },
];

describe('QC approval rules', () => {
  it('blocks unrecorded, failed and unexplained N/A required checks', () => {
    expect(approvalBlockers(items, {})).toEqual(['Not recorded: Logo', 'Not recorded: Dimensions']);
    expect(approvalBlockers(items, { a: { result: 'fail' }, c: { result: 'na' } })).toEqual(['Failed: Logo', 'N/A needs a reason: Dimensions']);
    expect(approvalBlockers(items, { a: { result: 'pass' }, c: { result: 'na', note: ' no size on file ' } })).toEqual([]);
  });
  it('an optional check may fail or stay empty', () => {
    expect(approvalBlockers(items, { a: { result: 'pass' }, b: { result: 'fail' }, c: { result: 'pass' } })).toEqual([]);
  });
  it('sends only recorded lines, trimming notes', () => {
    expect(toResults({ a: { result: 'pass' }, b: {}, c: { result: 'na', note: ' x ' } })).toEqual([
      { item_id: 'a', result: 'pass' }, { item_id: 'c', result: 'na', note: 'x' }]);
  });
  it('groups in the SRS order', () => {
    expect(groupItems(items).map((g) => [g.label, g.items.length])).toEqual([['Brand and commercial', 1], ['Technical', 2]]);
  });
});

describe('rejection and delivery', () => {
  it('rejection needs severity, category and feedback', () => {
    expect(rejectProblem('', 'technical', 'x')).toBe('Choose a severity.');
    expect(rejectProblem('major', 'other', 'x')).toBe('Choose a defect category.');
    expect(rejectProblem('major', 'technical', '  ')).toBe('Write feedback the creator can act on.');
    expect(rejectProblem('major', 'technical', 'Blurry export')).toBeNull();
  });
  const base: DeliverySummary = {
    creative: { id: 'c', human_id: 'REQ-1-S001', type: 'static', status: 'ready_for_delivery', client_approval_required: true, delivered_at: null },
    outputs: [{ output_id: 'o', asset_id: 'x', version_no: 1, reviewed: true, passed: true }],
    client_approval_active: true, rights_gaps: [],
  };
  it('lists what blocks delivery', () => {
    expect(deliveryBlockers(base)).toEqual([]);
    expect(deliveryBlockers({ ...base, client_approval_active: false })).toEqual(['Client approval is not recorded.']);
    expect(deliveryBlockers({ ...base, outputs: [{ ...base.outputs[0]!, passed: false }] })).toEqual(['Every required output needs a QC-approved final.']);
    expect(deliveryBlockers({ ...base, rights_gaps: [{ talent_name: 'Meera', gap: 'missing', booking_human_id: 'TB-1' }] })).toEqual(['Usage rights missing for Meera.']);
    expect(deliveryBlockers({ ...base, creative: { ...base.creative, client_approval_required: false }, client_approval_active: false })).toEqual([]);
    expect(deliveryBlockers({ ...base, creative: { ...base.creative, status: 'delivered' }, client_approval_active: false })).toEqual([]);
  });
  it('delivery keys differ between presses of a fresh form but carry the creative id', () => {
    const k = newDeliveryKey('REQ-1-S001', new Date('2026-12-24T10:00:00Z'));
    expect(k).toMatch(/^REQ-1-S001-2026-12-24-[a-z0-9]+$/);
  });
});
