# ADR-004: Grounded AI wording for client reports, with a template fallback

- **Status:** Proposed (model choice pending D4)
- **Date:** 2026-12-19

## Context
FR-53 is the only AI feature in P0. Reports must contain only verified facts (FR-51–53) and must resist prompt injection from briefs and references (NFR-02). The model is not yet chosen (D4).

## Decision
1. The server builds a **factual snapshot** for one brand and one day: a list of activity events with IDs, types and counts. No other brand's data and no internal notes or costs are included.
2. The model gets only the snapshot and a fixed style guide. It has **no tools and no ability to send anything**, and must return JSON: `{ "sentences": [ { "text": "...", "activity_ids": ["..."] } ] }`.
3. The server **checks** every sentence: it cites at least one activity ID; every cited ID belongs to this brand and this snapshot; the numbers in the text match the snapshot counts; no banned terms (e.g. "delivered" for items that are only captured).
4. If the model fails or the check fails, a **template-based draft** built directly from the snapshot is used instead. P0 is therefore never blocked by AI availability or by D4.
5. A person always approves the report; any edit after approval needs approval again (FR-54).

## Consequences
- AI can be switched on (`ai_report_wording` flag) without affecting correctness.
- Phase 8 needs a fixture set of snapshots plus an injection test set to evaluate model output.
