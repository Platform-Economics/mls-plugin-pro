# ChatGPT plugin: Real Estate Agent

Public-surface capture for the plugin that this discovery round profiles.

- **Plugin id:** `plugins_6b0e1de3428c8191968e3b99cd999547`
- **Retrieved:** 2026-12-09 (America/Los_Angeles)
- **Sources:**
  - `https://chatgpt.com/plugins/plugins_6b0e1de3428c8191968e3b99cd999547` — HTTP 200
  - `https://openai.com/business/plugins/real-estate-agent/` — HTTP 200

Both pages are publicly readable; neither required a session. Per-skill detail, tool
schemas and the install flow are behind `/auth/login`, so they are **not observed**
(see Gaps).

## Observed metadata

| Field | Value |
|---|---|
| Name | Real Estate Agent |
| Tagline | Grow your real estate business |
| Developer | OpenAI |
| Category | Productivity |
| Capabilities | Read, Write |
| Version | 1.0.1 |
| Website | `https://openai.com/` |
| Privacy Policy | `https://openai.com/policies/privacy-policy/` |
| Terms of Service | `https://openai.com/policies/terms-of-use/` |

## Description (verbatim)

> Real Estate Agent helps residential real estate agents give clients a clearer picture of their
> options, bring listings to market, and keep deals on track.
>
> Build personalized websites to share homes with buyers or guide sellers through their next steps.
> Virtually stage rooms to show what an empty space could look like furnished, then turn property
> details and photos into listing descriptions, flyers, and social posts.
>
> Compare homes and local market trends to help clients make informed decisions. Use your client
> notes and transaction documents to draft timely lead follow-ups and keep track of key deadlines.

## Skills (8)

| # | Skill | What the listing says it does |
|---|---|---|
| 1 | Build a client site | Create a personalized buyer or seller website with relevant properties, resources, and next steps |
| 2 | Create marketing materials | Design property marketing assets from supplied copy, photos, and brand guidelines |
| 3 | Draft a listing | Write a property listing description from verified facts, highlighting features and flagging missing information |
| 4 | Follow up with leads and manage CRM | Find follow-ups through CRM, Gmail, or iMessage, with computer-use fallback |
| 5 | Get Started | Choose your first real estate workflow |
| 6 | Property & Market Brief | (detail behind login) |
| 7 | Track deal deadlines | (detail behind login) |
| 8 | Virtually stage a room | (detail behind login) |

Example prompts shown on the listing:

- "Stage my room photo in modern style"
- "Rank leads & draft personal follow-ups"
- "Build my buyer's home search site"

Skill 4 is the significant one for integration: it names CRM, Gmail and iMessage, and
says it falls back to **computer use** when no integration is available. That is a different
mechanism from an MCP tool call, and this research does not treat it as one.

## Works with — 25 apps in 8 categories

| Category | Apps |
|---|---|
| CRM & Lead Management | Follow Up Boss, Cloze, BoldTrail, Lofty, Client Keeper |
| Property Search & MLS | Zillow |
| Contracts & Transactions | DocuSign, BoldTrail BackOffice |
| Listing Photos & Virtual Tours | Pedra, QuickStage |
| Marketing & Design | Canva, Adobe |
| Email & Calendar | Gmail, Outlook Email, Google Calendar, Outlook Calendar, Calendly |
| Knowledge & Files | Google Drive, SharePoint, Dropbox, Box, Notion |
| Messaging & Meetings | Slack, Teams, Zoom |

24 distinct vendors: BoldTrail appears twice (its CRM and its BackOffice transaction product).

## Gaps (not observed, not guessed)

1. The plugin's own MCP or tool endpoint is not published on either page. It may exist only
   inside ChatGPT. **No endpoint is asserted for the plugin itself.**
2. Per-skill instructions and tool JSON schemas are behind login.
3. Whether a "works with" entry is an MCP connector, a REST integration, or a first-party
   ChatGPT app is not stated per app — that is what the per-vendor profiles establish.
4. "Works with" is OpenAI's compatibility claim. It is not evidence that the vendor exposes
   an MCP server to third parties, and several of them (see the matrix) do not.

## Per-vendor profiles

See [`VENDOR-MATRIX.md`](VENDOR-MATRIX.md) for the classification of every vendor, and
`vendors/<vendorId>/` for the generated profile of each.
