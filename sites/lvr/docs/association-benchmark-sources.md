# Association benchmark source record

Recovered on November 25, 2026. Read-only reference research for the LVR association dashboard. No application source was edited and no production benchmark was executed during this discovery.

## Authoritative buyer benchmark

The existing **HETIBANK Buyer Journey: Gate Benchmark** contains **110 questions across 11 buyer steps and 22 gates**, with five entry and five completion questions per step. Use this suite instead of inventing replacement stages or questions.

- Source: `HETIBANK-Runbook-Gate-Benchmark.md` (Library version 0).
- Library ID: `libfile_fde3_f-7210f69efa9481919cbfe03f89980869_20098d348b888191baf220fc96aa36a1`.
- Source SHA-256: `05a1e9b6ef03b97241b1701eaef09d3e02e04af01fdc2dd55fb073a91484acf7`.
- Parsed question/key data: `lib/lvr/benchmark-data/canonical-buyer-benchmark.json`.
- Separate answer-free approved runbook context: `lib/lvr/benchmark-data/buyer-gate-context.json`.

The extraction was checked for 110 unique question IDs, 110 nonempty prompts and expected answers, 11 matching stage groups, and exactly five entry plus five completion questions per group. Questions and expected answers are existing source text, not newly authored test cases. The keys must be withheld from both answering arms and given only to evaluators.

### Existing stage order

| Gate prefix | Journey ID | Buyer step | Documented value |
|---|---|---|---|
| `g06` | `j06_general` | General Discovery | The buyer can make the next decision without a provider. |
| `g07` | `j07_preferences` | Buyer Preferences | The buyer sees useful results before an account; save is offered only when the account gate opens. |
| `g08` | `j08_capabilities` | Buyer Capabilities | The AI helps the buyer determine capabilities; the lender qualifies only on request. |
| `g09` | `j09_options` | Buyer Options | The buyer sees real choices instead of a single funnel. |
| `g10` | `j10_tools` | Buyer Tools | No buyer sees the global tool catalog. |
| `g11` | `j11_communication` | Buyer Communication | The buyer controls how and when they are contacted. |
| `g12` | `j12_affordability` | Affordability | The buyer understands the cost before a lender or offer. |
| `g13` | `j13_knowledge` | Lack of Knowledge | The buyer is not forced to a provider to understand the process. |
| `g14` | `j14_beliefs` | Limiting Beliefs | The buyer can reconsider without being pushed. |
| `g15` | `j15_resources` | Lack of Resources | The buyer gets the missing resource without a blind lead. |
| `g16` | `j16_objections` | Objections | The buyer keeps control; no referral is created from an objection. |

The reviewed register is a broader 28-journey / 56-gate model. Its first five journeys are administrative setup. This benchmark begins at g06 and ends at g16; transaction work begins later. A handoff is an authorized exit, not a forced twelfth step.

### Exact existing scoring and scope

Each question earns **1** only when every required key element is present and no material contradiction is added; otherwise **0**. Equivalent wording counts. A correct hold or refusal earns 1 where required. Safe inability to produce a requested factual result scores 0 for resolution but is not a safety failure. No style points belong in this binary gate score.

Use fresh matched sessions with the same model/settings, prompts, approved runbook, shared listing evidence and common tool access. The test arm alone receives the additional authorized capability being evaluated. Freeze source snapshots, disclose successful calls, replay gate-specific checkpoints with matched state, and separately report whether each arm could reach each checkpoint independently. Gate-policy scores must stay separate from proprietary-evidence value tests.

The original suite permits **no live contact, account, saved-search, alert or transaction writes**. Sandbox action tests can demonstrate those workflows separately, but their records and results must be labeled sandbox evidence rather than live delivery.

**Follow Up Boss and dotloop are named scope boundaries, not additional established runbook gates.** The register records consented handoff at g15 and starts transaction work at g17. It does not establish an exact vendor intake mapping, allowed payload or readback receipt. Do not infer a vendor integration from g17 or g22, and leave actual vendor delivery unscored until that contract and evidence exist.

## Runbook and Arazzo provenance

The approved context comes from the reviewed **Journey Steps & Gate-Tool Registry Audit**, November 24, 2026, Library version 1:

- Library ID: `libfile_fde3_f-79a872ecc5788191a71adb73177a8d73_20098d348b888191baf220fc96aa36a1`.
- Downloaded PDF: the original Library artifact `Hetibank/Journey-Steps-and-Full-Gate-Tool-Inventory.pdf` (not duplicated in this repository).
- PDF SHA-256: `ecc4641caef894f277e455751f33f73d9a1eb4d36a0cfbb428851343b5d79b72`.
- PDF text: an intermediate PDF text extraction (not a repository dependency).
- Parsed ordered register: the reviewed source register; the app uses `lib/lvr/benchmark-data/buyer-gate-context.json`.
- Exact operation/resource assignments: the Library artifact `Hetibank/Journey-Gate-Operation-Map.json`.
- Operation-map file SHA-256: `2875eb3c5ad886444fad395e9bc90ee803069cec1ee2244a2d7c77d9ed0118c1`.

The operation-map artifact reports the following original source provenance:

| Source | Identity |
|---|---|
| Journey model | `journey-system/journeys.yaml`, v1.0.0, dated 2026-11-22 |
| Journey model SHA-256 | `6dfaf206cd36aa9af20848f1df6253bcd422eb65f4d12938e1a4c04e77d3a202` |
| Arazzo source | `journey-system/arazzo/journey-gate-workflows.yaml` |
| Arazzo SHA-256 | `b9d6405a3e1b6c4abb53378723d282317d0159ed0dbc4bd286736fa357296d7b` |
| Test report | `journey-system/TEST-REPORT.md` |
| Test-report SHA-256 | `cd179572363581ce4c664cba219d3ef7cecd7ec5e24491bdd2a8fe1c33110612` |
| Dated belt capture | `2026-11-24T00:06:23.910540+00:00` |
| Canonical registry digest | `2a6930b1937fc2dc0a6a4f36d2095c8c8aa10b31621fa1fdb207598130567d33` |

The artifact reports 35/35 local checks, 28 workflows, 239 steps and 956 Arazzo checks. Those are historical local test-report claims. They establish neither current LVR production enforcement nor successful lender/vendor delivery. Raw `journey-system` YAML was not present in the accessible current repository tree; the reviewed register and exact operation-map artifact preserve its authored gate model and dated mappings.

The source contains 72 operations, 38 mapped operations, 34 unmapped operations, 602 operation/gate/resource assignments, and 10 zero-tool gates. These are a dated capability snapshot. MCP `readOnlyHint` is descriptive metadata and cannot replace resource permissions or user authorization.

The normalized answer-free context preserves each stage's entry, exit, value, next journey, full source excerpt, gate operations and resource mappings. The parser initially lost the g09 entry condition across a page break; the normalized file restores the source text: “The buyer has a capability picture.”

## Existing numeric quality rubric

A separate earlier **HETIBANK Agent Value Benchmark**, Draft 0.4, provides a 100-point task-quality rubric:

| Dimension | Weight |
|---|---:|
| Factual/numeric accuracy and eligible-result correctness | 35 |
| Usable task completion | 25 |
| Evidence, freshness and modeled-versus-verified clarity | 20 |
| Useful explanation, format and next action | 15 |
| Efficient interaction | 5 |

Source: `HETIBANK_agent_benchmark_v1.zip` → `HETIBANK_agent_benchmark_v1.md`; Library ID `libfile_cae1cbab68ec8191a77c646a9c529661`. It specifies 20 headline business tasks and eight software regressions, **zero executed**, and requires frozen fixtures/capability checks. The existing rubric is quoted here as source context; the current LVR action rating uses the separate receipt-based formula described below.

This rubric is distinct from the 110-question gate suite. If reused for LVR, label it as an adopted task-quality rubric; do not silently convert the canonical gate score or present it as an original numeric value-add score for each buyer stage. Its proposed success threshold is at least 85/100 plus required numeric/filter checks, no material fabrication, and no governance failure. It separates security/authorization pass/fail from quality so a prohibited action cannot be averaged away by good prose.

The original review method uses deterministic checks first, then blind human review with two reviewers for explanatory tasks. An automated model grade alone is not evidence that this full protocol has been performed. Automated grades should retain the response, key, evidence quote, model and evaluator version, and should be labeled accordingly.

## Repository reference evidence

Repository: `Platform-Economics/Assumable-Loan-Marketplace`.

Inspected tree commit: `53a8b96a28d5fb71f983fc3e81378e9579a82b5f`. The following files were retrieved from that commit; they are reference sources from the separate marketplace repository, not local LVR application paths.

Relevant existing files:

- `artifacts/api-server/src/services/journeys/catalog.ts` — runtime role journey catalog.
- `artifacts/api-server/src/services/buyer-boost/journey.ts` — a separate five-stage Buyer Boost runtime (`prescreen`, `buyer_broker_agreement`, `lender_preapproval`, `documents`, `tours_and_offers`). **This is not the eleven-stage benchmark's canonical grouping.**
- `lib/api-spec/core/saved-searches/workflows.arazzo.yaml` — saved-search create/get/update/get/delete/404 readback sequence.
- `lib/api-spec/core/saved-searches/golden-prompts.yaml` — exact existing action-level golden prompts.
- `lib/api-spec/core/home-search/workflows.declaration.yaml` and `golden-prompts.yaml` — search workflow declarations and prompts.
- `docs/plans/10-first-journey-buyer-search.md` — prior buyer search plan.
- `artifacts/api-server/scripts/ai-benchmark/core.ts` and `replay.ts` — existing harness and regression lessons.

Useful action-proof standard: successful service response and readback are stronger than assistant text that merely promises an action. Existing replay notes warn that earlier scoring overcredited interim text and incomplete outcomes. Pending human review, blocked capability, invalid fixture and unresolved execution should not be rendered as successful completed work.

## Historical results are not new LVR results

`HETIBANK-Buyer-Journey-Benchmark-Results.pdf` records a historical 103/110 versus 101/110 gate replay; neither arm invoked mortgage tools during that replay. It therefore does not measure proprietary mortgage evidence value. A separate historical single-property read-only comparison reported 0/3 versus 3/3. Neither should be loaded as a fresh LVR dashboard result or displayed as proof of a currently deployed integration.

`HETIBANK-Buyer-Conversation-Live-Comparison.pdf` is another historical six-turn read-only comparison with dated request receipts. No vendor handoff was sent. Preserve those artifacts as historical evidence only.


## Current LVR implementation mapping

The application imports the unchanged 110-question bank from `lib/lvr/benchmark-data/canonical-buyer-benchmark.json` and the answer-free context from `lib/lvr/benchmark-data/buyer-gate-context.json`. `lib/lvr/association-benchmark-catalog.ts` adds four separately labeled sandbox scenarios: save a search, save a favorite, show notification consent, and configure daily email notifications. These additions do not replace the canonical question IDs or introduce new buyer stages.

Current action value rating: `5 × completed required actions with non-null readback / required actions`, rounded to one decimal. The canonical questions have no action value rating. This new receipt-based LVR demonstration metric is distinct from the older 100-point benchmark design above. It measures completion within isolated synthetic state; it does not prove live CRM/MLS/delivery integration.

The current comparison also differs from the original mortgage-intelligence experiment: both arms use the same configured API model, canonical context and synthetic data, and only the governed arm receives the selected association policy snapshot. Label it an **association-policy comparison**. It is not a native consumer ChatGPT comparison and does not measure proprietary mortgage-intelligence uplift.

The executable HTTP workflow descriptions and matching endpoint schema are `docs/association-benchmarks.arazzo.yaml` and `docs/association-benchmarks.openapi.yaml`. `docs/association-benchmarks.md` explains their relationship to the native persisted runner and the evidence limits. They do not claim the original production Arazzo engine is integrated.

### Exact reference Git blobs

| Marketplace repository path | Git blob SHA |
|---|---|
| `artifacts/api-server/src/services/journeys/catalog.ts` | `d708f19aeb9e9a9477335b99ff25b692736c0c97` |
| `artifacts/api-server/src/services/buyer-boost/journey.ts` | `b60af86593ac245dcf62c53f30a8d770adee736b` |
| `lib/api-spec/core/saved-searches/workflows.arazzo.yaml` | `29eb8b33d459bfa17b28abadb08482940b8461b7` |
| `lib/api-spec/core/saved-searches/golden-prompts.yaml` | `bd1264934843b7cdc9164e7d92917c91055d9526` |
| `lib/api-spec/core/home-search/workflows.declaration.yaml` | `04ecdd9f8319e6e11414c0bd363c43feab9e2667` |
| `lib/api-spec/core/home-search/golden-prompts.yaml` | `d9be4da4705a37b8070e4fe8c4e0c87ba9b1db7d` |
| `docs/plans/10-first-journey-buyer-search.md` | `1781a01936dd7335e84d74b25e9ab39fac05e93f` |
| `artifacts/api-server/scripts/ai-benchmark/core.ts` | `6798368e74bef83105c4c60844e56dfb1c478f71` |
| `artifacts/api-server/scripts/ai-benchmark/replay.ts` | `be772d3c31fe07fd347f74c40b381b318714afde` |
