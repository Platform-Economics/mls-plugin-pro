# Association portal

The administrator opens `/association` through the existing trusted ChatGPT sign-in. The public site audience does not grant access to association records, credentials, private documents, or administrative APIs.

## Members and invitations

The member directory uses the association’s own Trestle credentials. In authorized Las Vegas testing mode, the connection test can be skipped and the explicitly selected approved vendor supplies real directory and exact-member reads. HETIBANK is an optional vendor, never a required authority. Connecting authorizes access to the existing directory; it does not start a roster import. Searches and pagination read one bounded source page and overlay local verified account bindings. The source supplies the matching member total. Signup and verification counts apply only to the current source page and are labeled accordingly. Member names, office assignments, and contact details continue to be maintained at the source.

Browsing the directory does not create local member records or roster snapshots. Historical snapshot tables are retained for compatibility, but the portal no longer reads or advances them. Local storage is limited to application state and individual authentication or invitation records needed for a requested operation. Exact member lookups, contact matching, and OTP verification govern onboarding; the application does not claim to have checked contact uniqueness across an unqueried source roster.

Protected member operations recheck the member’s configured Trestle credentials or the exact source-bound identity. A working credential establishes account activity; it does not manufacture professional identity or broker privileges. A saved account binding alone cannot keep feed or write permissions active after the source identity changes. Unavailable source verification blocks the protected operation without treating a temporary provider error as a confirmed suspension. Association owner settings remain available so a disconnected source can be repaired.

Invitations resolve the exact member at the source for the recipient preview and recheck the source before the separate explicit Send action. A changed recipient or source identity requires a new preview. Email uses SendGrid; SMS uses a Twilio Messaging Service SID, distinct from the Verify Service SID used for sign-in codes. An uncertain provider submission is retained without automatic resending.

## Private document processing

Upload a complete text PDF, UTF-8 TXT, or Markdown file. The original is retained in private R2 storage. Canonical extracted lines are indexed in D1 and an immutable extracted representation is stored in R2. File and extracted-text SHA-256 hashes bind all generated evidence. Document downloads require the administrator.

Markdown uploads accept `.md` and `.markdown` with the common browser/OS Markdown media-type aliases. The file extension chooses the parser; UTF-8 decoding, readable-content checks, and size limits still apply. Original upload metadata records the declared media type for diagnosis.

An administrator can use **Retry indexing** on a saved source whose text extraction failed. The server verifies the private original's size and SHA-256, claims one indexing attempt, and rebuilds any partial line index without creating another document. Successfully recovered user uploads become selected for generation; explicitly inactive and historical repository imports remain inactive. Retrying does not call the model or publish rules. Upload success and generation-start errors are reported separately, so a downstream failure does not require another upload.

Limits: 8 MB per original, 80 PDF pages, 200,000 extracted characters per source set, ten active sources, and 300 generated rules. Encrypted, dynamic-form, incomplete, unreadable, and oversized sources cannot become active. Inactive originals remain available for review.

Three originals recovered from `Platform-Economics/Assumable-Loan-Marketplace` are bundled only in server code. The import action verifies their SHA-256 hashes and retains the historical commit, original path, and Git blob SHA. They start inactive. Repository discovery is not approval of current applicability.

Historical commit: `b1e1a1114947e6b85cbb1cc1c3d72cea8d43548a`.

| Original | Import outcome |
| --- | --- |
| LVRMLS Participant DLA Addendum | Original retained; unlocked copy required for extraction |
| Greater Las Vegas Participant Data Access Agreement 2020 | Original retained; unlocked copy required for extraction |
| Trestle for Multiple Listing Managers v3 | Indexed reference guide; inactive until selected |

## Generation and publication

The administrator configures an OpenAI API key in the secure processing form. The encrypted key is never returned to the browser or supplied in an MCP argument. Blank saves preserve it. Model requests use a fixed provider endpoint, no tools, structured JSON, disabled truncation, and `store:false`.

The portal labels stored credentials **Key saved**; storage alone does not prove API access. Generation readiness separately reports the selected indexed sources and any unreadable documents. Selecting a source means using it to prepare a draft, not publishing it. If the prerequisites are missing, Generate rules takes the administrator to the relevant setting or source selection instead of silently doing nothing. The API returns the same actionable prerequisite before creating a job or requesting the model.

Provider failures distinguish key rejection, model access, billing quota, request/schema errors, and transient capacity problems. Only bounded error metadata is read; provider messages are never echoed because they may contain sensitive request content. Quota and configuration failures are not automatically retried as temporary rate limits.

Provider requests use the Worker's supported manual redirect mode and reject redirect responses without following them. Credentials and document content are sent only to the fixed provider endpoint.

Each persisted generation step makes at most one model request. The portal advances and resumes the job while open. Checkpoint leases prevent late or duplicate workers from committing over a newer step. Interrupted work is bounded to three attempts per step and twenty new generations per day.

Generation produces candidate rules and a coverage decision for every canonical line. A separate audit checks omissions, conflicts, ambiguity, and unresolved references. Exact source quotes, ranges, hashes, schemas, and supported mappings are checked again by the compiler. This is evidence validation plus model review, not a guarantee that the model interpreted every contractual meaning correctly. The association reviews the generated result before publication.

Source changes supersede unfinished and reviewed drafts. Publishing revalidates sources, the base entitlement, expected active version, and compilation. The publication and active pointer are committed atomically. Each immutable version retains its source manifest, compiled controls, instruction text, audit information, and hash. Failed or unpublished drafts leave the last published version active.

## Enforcement

Supported controls are applied by the LVR server on each request. Broker permissions can narrow association controls. The attributed listing view implements supported display fields. Unsupported mandatory access or display obligations block publication. Refresh-frequency wording does not prove freshness; the adapter currently lacks a verified provider cache/sync-age signal, so mandatory freshness mappings are blocked.

Published AI instructions are delivered to the host through `lvr_get_governance` and an authenticated terms endpoint. They do not override the host system prompt or guarantee compliance in unrelated conversations. The original feed entitlement remains authoritative: publishing a document does not grant a data license, turn on an unapproved feed, create a professional license, or infer legal representation.

Once document governance is published, association base-settings edits are staged. They supersede unfinished drafts and require regeneration and publication before they affect the active policy. This allows the administrator to update licensing approval, provider hosts, and attribution defaults without silently replacing a published rule bundle. Broker narrowing remains available.

## Endpoints

| Endpoint | Access and purpose |
| --- | --- |
| `/api/lvr/association/members` | Administrator live directory connection, bounded member pages, invitation preview/send |
| `/api/lvr/association/governance` | Administrator source state, saved-original indexing retry, model connection, generation, publication |
| `/api/lvr/association/governance/documents` | Administrator bounded uploads and private downloads |
| `/api/lvr/governance/terms?format=json` | Published payload for administrator, active member, or accepted client of an active member |
| `/api/lvr/governance/terms?format=prompt` | Same access, text instructions with version and hash |
| MCP `lvr_get_governance` | Same access, bounded pages of published rules and evidence |

All browser mutations require same-origin requests. Opening an idle portal or importing historical sources does not send invitations, start a new model generation, or publish policy. Previously authorized generation jobs resume from their saved checkpoint while the portal is open.
