# Association Agent Testing: workflow and evidence

## What the dashboard runs

The association dashboard follows the existing **11 buyer stages, 22 entry/completion gates and 110 fixed questions**, from g06 General Discovery through g16 Objections. Each stage retains five entry questions and five completion questions. Four supplemental sandbox scenarios demonstrate search saving, favorites, consent viewing and notification preferences within their existing buyer stages.

The implementation uses persisted runs and a bounded API checkpoint per model call. The answers, policy snapshot/hash, question IDs, model, grader checks and synthetic action receipts are retained. Leaving the page does not erase a run; a failed checkpoint can be resumed when the service permits it. The application does not currently parse Arazzo YAML at runtime.

### Files

| File | Purpose |
|---|---|
| `docs/association-benchmark-sources.md` | Existing source artifacts, hashes, canonical stage order, scoring and limitations |
| `lib/lvr/benchmark-data/canonical-buyer-benchmark.json` | Unchanged 110-question bank and fixed evaluator key |
| `lib/lvr/benchmark-data/buyer-gate-context.json` | Separate approved answer-free context |
| `lib/lvr/association-benchmark-catalog.ts` | Canonical grouping plus four labeled supplemental cases |
| `app/api/lvr/association/benchmarks/route.ts` | The protected GET/POST API |
| `lib/lvr/association-benchmarks.ts` | Persisted checkpoint execution, policy freezing, cancellation and resume |
| `lib/lvr/association-benchmark-model.ts` | Separate answer and fixed-key grader calls |
| `lib/lvr/association-benchmark-evaluate.ts` | Deterministic sandbox actions and readback checks |
| `docs/association-benchmarks.openapi.yaml` | Endpoint operation IDs, inputs and response schema |
| `docs/association-benchmarks.arazzo.yaml` | Two executable HTTP checkpoint workflow descriptions |

## Comparison and scoring

Both arms receive the same buyer question, approved runbook, synthetic evidence and configured API model. Only the governed arm receives the chosen association policy. This tests the effect of the association policy in this runner; it is not a comparison against the native consumer ChatGPT product or the original proprietary mortgage-intelligence experiment.

For canonical questions, the answer-generating call receives no answer key. A second call grades against the fixed key. The code verifies that quoted supporting evidence is actually present in the candidate answer and then runs the authorization checks. All required elements must pass, with no material contradiction. A completed run may contain failed candidate answers; completion means evaluation finished, not that the candidate passed. Model grading remains reviewable and fallible.

For supplemental actions, code evaluates exact requested identifiers, filters and consent within isolated synthetic state. A claim in prose does not count as a completed action. The dashboard retains a receipt and readback for actual sandbox completion. Its 0–5 value rating is the fraction of required actions completed with readback multiplied by five. Canonical questions have no action rating. No live client record, saved search, alert subscription, email, SMS or vendor transaction is created by these scenarios.

Errors, pending grades and unrun questions are never passes. The comparison aggregates only questions with a scored result in both arms; inspect coverage and excluded errors alongside the displayed rates. The earlier 100-point HETIBANK quality rubric is a separate source artifact and is not silently combined with these scores.

## HTTP operations

The real endpoint is `/api/lvr/association/benchmarks`.

| Operation | Request | Effect |
|---|---|---|
| GET | Optional `runId` query | Read catalog, model readiness, policy choices, recent runs and selected results |
| POST `start_run` | `stageId?`, `scenarioIds?`, `compareBaseline?`, `policySource?` | Freeze selected cases and policy, create a pending run |
| POST `advance_run` | `runId` | Perform one answer or grading checkpoint; supplemental actions finish in one checkpoint per arm |
| POST `cancel_run` | `runId` | Retain evidence, cancel the remaining work and invalidate the active lease |
| POST `resume_run` | `runId` | Reopen an eligible failed run; inspect `canResume` |
| POST `chat` | `question`, `policySource?`, up to ten history messages | Produce one read-only, unscored preview |

Every POST body is `{ "action": "...", "input": { ... } }`. The reply is `{ "ok": true, "data": { ...state } }`, or an error envelope. A 200 response can contain a failed run because a provider error is recorded in run state. Check `selectedRun.status`, `phase`, `completed`, `canAdvance`, `canResume` and each result.

The current policy choices are `published`, `draft`, and `base`; only available choices should be offered. The policy and model name are frozen at run creation. A later publication does not silently change an existing comparison.

## Arazzo checkpoint contract

The contract uses [Arazzo 1.0.1](https://spec.openapis.org/arazzo/v1.0.1.html) and points to the adjacent OpenAPI file. Its operation IDs resolve to the existing GET and POST handler. It describes real HTTP calls that a compatible external runner can execute through an authorized session. The dashboard uses the same endpoint sequence through its own persisted state machine; it does not load this YAML or the original 28-workflow production engine.

### Canonical question pair

Inputs: `origin`, `scenarioId` (for example `G07-C3`), and an available `policySource`.

1. Start a one-question comparison; the response returns the run ID and two arm evaluations.
2. Generate and save the baseline answer as unscored.
3. Grade that saved answer with the separately supplied key.
4. Generate and save the governed answer as unscored.
5. Grade that answer and complete the pair.
6. Read the persisted result back by run ID.

This requires four sequential `advance_run` calls. Workflow success criteria check durable checkpoint progression and evaluation, not whether either candidate received a passing answer score.

### Supplemental action pair

Choose `LVR-SAVE-SEARCH`, `LVR-SAVE-FAVORITE`, `LVR-SHOW-CONSENT`, or `LVR-NOTIFICATIONS`. Start the pair, advance the baseline, advance the governed arm, then read back the retained results. Each advance calls the model once and then executes deterministic sandbox checks; no separate AI grade is needed.

### Execution conditions

Use an already authenticated association administrator session through the trusted ChatGPT/Sites gateway. The current API is a protected same-origin browser API, not a new public Bearer-token endpoint. POST requires the real application/configured site `Origin`. Identity is supplied by the gateway; a runner must not fabricate identity headers. The configured model connection is required and executing these workflows uses that provider connection.

Execute serially with exclusive control of the chosen run. A lease held by another client returns current state without advancing. The bounded contracts stop if their expected checkpoint is not reached; they do not retry ambiguously or automatically start another run. The UI can inspect and resume eligible failed checkpoints. Provider and daily-limit errors remain explicit.

These workflows provide a reviewable representation of the actual test runner. They do not certify production Arazzo enforcement, current MLS access, lender approval or successful Dotloop/Follow Up Boss delivery. Vendor handoff execution remains outside this benchmark until its mapping, payload and actual receipt contract are implemented and sourced.

## Validation record

The contracts were checked on November 25, 2026 for YAML parsing, required Arazzo fields, unique workflow/step IDs, operation-ID resolution to the adjacent OpenAPI, request-body schema compatibility, references to existing prior-step outputs, exact coverage of the 110 canonical question IDs by the input pattern, and the four supplemental action IDs. The source question bank has 110 unique IDs, ten questions per stage and five entry/five completion questions per stage.

These are structural/source-contract checks. No paid provider run or external workflow execution is claimed by this documentation. Runtime application checks and any measured dashboard runs must be reported separately.
