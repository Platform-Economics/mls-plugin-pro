# Design guidelines for plugins on AI websites

Derived from the published governance rules in `docs/governance/rules.json` and served live at
<https://registry.mlsplugin.pro/api/v1/guidelines> (`v_design_rules`, 8 rules as of 2026-12-09).

These are not style preferences. Each one is an obligation with a **$5,000 per-infraction penalty**
behind it, and each was extracted from code that already enforces it in
`associations/lvr/site/lib/lvr/policy.ts`, not from taste.

## The one principle

**A listing is shown completely or not at all.** The failure mode this guidelines set exists to
prevent is the *partial* citation: a property card with a price and a photo but no source, no
broker, no agent, no disclosure. Partial attribution is more dangerous than no listing, because it
looks compliant. The platform's own code enforces this by returning `null` and dropping the row
(`policy.ts:145,157-158`) rather than rendering blanks.

## The guidelines

### G1 — Gate on permission, not availability (GR-003)

Only listings whose source explicitly carries `InternetEntireListingDisplayYN = true` may be
rendered. A listing arriving from any feed without that flag does not appear.

- **Design consequence:** there is no "pending review" state in the UI for unpermitted listings.
  They are absent, not faded, not locked.
- **Audited by:** request a listing with the flag false and confirm it never appears.

### G2 — Withhold address, photo and detail link together (GR-004)

When `InternetAddressDisplayYN` is false, the address reads **"Address withheld"**, and the photo
and detail link are *both* suppressed. Never show a photo of a home whose address you are
withholding — that defeats the withholding.

- **Design consequence:** the card must have a designed withheld-state. It cannot rely on missing
  data leaving a blank; it needs explicit text.
- **Audited by:** render a listing with the flag false and check all three are suppressed.

### G3 — Four attribution fields on every card (GR-005)

Every rendered listing shows: source name, listing broker, listing agent, and a contact. Any one
missing means the whole card is dropped.

- **Design consequence:** the card layout must reserve space for all four. Do not design a compact
  variant that can omit one — that variant is not permitted.

### G4 — IDX icon, disclosure text and copyright are structural (GR-006)

The IDX icon image, the IDX disclosure text and the copyright line are part of the display
envelope, not footer decoration. They belong to the listing view itself.

- **Design consequence:** they must appear on a single-listing view *and* wherever listing data is
  summarised or exported into an AI answer. An AI summary of a listing is still a display.

### G5 — Never show a listing that is not in the approved status list (GR-007)

Default is Active only. Pending, coming-soon, withdrawn and sold are excluded unless the
association adds them to the approved list.

- **Design consequence:** filters in the UI must not offer a status the policy does not permit.
  Offering "Sold" in a filter when Sold is not approved is itself a violation.

### G6 — Result sets are capped (GR-008)

At most 50 listings per result set, 20 by default. The cap is a policy limit, not a performance
tuning knob.

- **Design consequence:** design for pagination or progressive disclosure. Do not design a
  "show everything" view; it cannot exist.

### G7 — URLs are display surface (GR-016)

Every display URL must be https, on a public host, with no embedded credentials and no
non-standard port. http, `localhost`, internal names, IP literals and `user:pass@` hosts are
rejected.

- **Design consequence:** image and link URLs need an explicit invalid state. A broken or rejected
  URL must not leave a placeholder that looks like a loading state.

### G8 — Partial display is a failed display (GR-002)

If any required field cannot be resolved, the row is removed. This is the rule that gives the other
seven their teeth.

- **Design consequence:** error handling inside a listing card is *not* "show what we have". It is
  "remove the card and report a resolution failure to the operator", so the failure is visible to
  whoever can fix the feed rather than to the buyer.

## What this means for an AI website

An AI answer that describes a property is a **display** under these rules. That has three
consequences which ordinary web design does not prepare you for:

1. **Attribution travels with the data into the model's output.** If the assistant says "3 bed,
   2 bath at $450,000" it must also carry source, broker, agent, contact and the disclosure — or it
   must not mention the property.
2. **The withheld state must survive summarisation.** A model summarising a listing must not
   reconstruct an address it was told to withhold, and must not describe a photo it was not given.
3. **A summary is not a sub-licence.** "Show 5 comparable properties" is five displays, not one
   query with one attribution line.

## Implementation checklist

- [ ] No listing renders without an approval flag (GR-001, critical).
- [ ] Card component requires all four attribution fields as non-optional props.
- [ ] Withheld state designed for address, photo and detail link together.
- [ ] IDX icon, disclosure and copyright in the listing envelope, not the site footer.
- [ ] Status filters limited to the approved list.
- [ ] Result cap enforced server-side at 20 default / 50 maximum.
- [ ] Rejected URL state designed; no infinite placeholder.
- [ ] Resolution failures surfaced to the operator, not silently dropped.

## Not covered here

These guidelines cover what affects design and display. They deliberately exclude the access,
identity, retention and conduct rules (a further 12 rules), which are not design decisions and are
listed at `/api/v1/rules`. Contract-derived rules are absent until the association agreement is
supplied — `src-lvr-contract` is registered as `pending`, so the gap is visible rather than filled
with guesses.
