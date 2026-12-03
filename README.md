# Association governance (L2)

Association-level governance for each MLS. This repository is the association trust boundary: it
holds rights, approvals, and evidence. It does not move or host listing data.

## Where this sits

| Layer | Repository |
|---|---|
| L0/L1 — factory, governance rules, knowledgebase | `Platform-Economics/ai-runbook-logic` |
| **L2 — association** | **this repository** |
| Vendor — replication, hosting, MCP servers | `Platform-Economics/Assumable-Loan-Marketplace` |
| Distribution | `Platform-Economics/dsh-bundles` |

## Layout

```
associations/
  _template/        copy this for a new MLS
  <mls>/            one directory per association
```

Each association holds `profile.json`, `policy.json`, `agreements/`, `vendors/`, and `evidence/`.

## Rules

1. **No credentials.** Secrets are referenced by name only, never stored.
2. **Every vendor approval cites** a revision and an evidence digest.
3. **Every policy change is a version bump** with the reason and the failure it addresses.
4. **The vendor moves and hosts data.** The association does not reimplement replication.
5. **Facts that gate a decision** follow the AAGF grounding and halt contract in the factory repo.

## Status

Seeded 2026-12-03; see `HISTORY.md`. No association record is approved yet.
