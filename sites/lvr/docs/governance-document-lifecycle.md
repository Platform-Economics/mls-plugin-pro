# Association source document lifecycle

The association library supports removal, restoration, and replacement of source documents. These operations require a trusted administrator identity. Browser mutations also require a same-origin request. They do not call the model or change a published policy.

## Storage and evidence

Removing a document records `deleted_at` and `deleted_by` and clears its active selection. It keeps the original private object, extracted object, canonical source lines, generation history, and immutable publication evidence. Source downloads remain administrator-only. Removing an indexed source supersedes drafts and in-flight generations that depend on the active source set; the currently published terms continue to apply.

Normal document lists, readiness counts, live library limits, and generation selection exclude tombstoned documents. The administration state returns them separately in `deletedDocuments`, ordered by most recent deletion. Bundled repository imports treat tombstoned source IDs as already handled and cannot silently restore them.

Restoration clears the tombstone and always restores the document as inactive. The administrator must select an indexed restored document before it participates in a new generation. Restoration does not revive a superseded draft or publish a new policy.

## Browser API

`POST /api/lvr/association/governance` accepts these JSON actions:

```json
{
  "action": "delete_documents",
  "input": {
    "documents": [{ "id": "document-id", "sha256": "64-lowercase-hex-characters" }],
    "confirmed": true
  }
}
```

The selection must contain 1–50 unique IDs with the exact original hashes returned by the administration state. All selected documents must still be live and must not be indexing. The final update checks every selected row's hash, status, active selection, and tombstone state before applying the entire selection. If any row changed, no file in the selection is removed.

An exact retry where all requested files are already deleted returns the current state. A mixed live/deleted selection requires a refreshed selection. The original hashes remain mandatory on retries.

```json
{
  "action": "restore_document",
  "input": { "id": "document-id", "sha256": "64-lowercase-hex-characters" }
}
```

Restoration checks the original hash, status, deletion timestamp, deletion actor, and live library capacity. An exact retry for an already-live document returns the current state without changing its active selection.

Both actions return the complete governance state. Document records include `sha256`, `deletedAt`, `deletedBy`, `replacesId`, `replacedById`, `canDelete`, and `canReplace`.

## Replacement upload

`POST /api/lvr/association/governance/documents` accepts a multipart upload containing:

| Field | Required | Meaning |
| --- | --- | --- |
| `file` | Yes | Complete PDF, TXT, or Markdown source file within the supported upload limits. |
| `title` | No | Source title shown in the library and evidence view. |
| `replacesId` | For replacement | Live document ID to replace. |
| `expectedHash` | For replacement | Exact original SHA-256 of that live document. |

`replacesId` and `expectedHash` must be supplied together. The old source cannot be indexing. The replacement receives a new ID and private original object, and it remains inactive while extraction and canonical line indexing run.

Once indexing succeeds, one transactional batch finalizes the new index, tombstones the old source, connects the replacement records, and transfers the old source's active selection to the replacement. The batch checks the original source's captured hash, status, selection, and live state. If the old source changed during extraction, it remains live and the new record reports the conflict.

An extraction failure retains the new private original as a failed, inactive record and leaves the previous source intact. The response includes `uploadResult`; HTTP completion alone does not mean indexing or replacement succeeded. The client must confirm `uploadResult.status === "indexed"` and that the old source is absent from the live document list. The existing retry action reuses the retained original and rechecks its replacement snapshot.

A library with 50 live documents allows one temporary replacement record. If that replacement fails, remove the failed record before attempting another replacement at capacity.

## Error behavior

| Code | Meaning |
| --- | --- |
| `document_not_found` | A selected source ID does not exist. |
| `document_changed` | A selected original hash or mutation snapshot is stale. |
| `document_deleted` | A mutation requires a live document, or a bulk selection mixes live and removed records. |
| `document_indexing` | Indexing owns the source; deletion, replacement, or another retry must wait. |
| `replacement_conflict` | The original changed before the replacement could commit. The failed upload record contains the explanatory message. |
| `document_restore_conflict` | The tombstone changed or the live library is full. |
| `document_library_full` | Live document capacity is reached. |

The state also includes `generation.updatedAt` and `modelConfig.updatedAt`. The administration UI can distinguish a saved configuration change from an older model rejection without deleting job history or exposing credentials.

## Verification

`tests/governance-service.test.ts` exercises removal of failed uploads while retaining the valid active guide, idempotent retries, original/evidence retention, inactive restoration, atomic stale-selection rejection, source supersession during an in-flight model call, successful and failed replacement, repository no-resurrection, and the HTTP identity/origin boundaries. The test harness uses an isolated SQLite database and private in-memory object storage, and rejects real network requests.
