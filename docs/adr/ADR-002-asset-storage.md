# ADR-002: Asset storage: Drive links with version metadata (pilot)

- **Status:** Proposed (needs D4)
- **Date:** 2026-12-19

## Context
The team already works in Google Drive. The SRS requires approvals tied to unchangeable asset versions (§14, §15), but a Drive link can point to a file that is later edited (gap G9).

## Decision
For the pilot, store each submitted version as an `asset_versions` row containing: the link, the Drive **file ID and revision ID** (when available), filename, MIME type, size, dimensions/duration, uploader and timestamp. The row can't be changed after it is written. QC and client approvals reference `asset_versions.id`. If the Drive file's current revision differs from the approved one at delivery time, delivery is blocked and a re-check is required.

Alternative for later: Supabase Storage with content hashes (true immutability). Revisit after the pilot.

## Consequences
- No file migration needed for the pilot; staff keep their current workflow.
- Immutability is "detected" rather than "guaranteed"; the Phase 5 spike must confirm the Drive API exposes revision IDs for the file types used.
