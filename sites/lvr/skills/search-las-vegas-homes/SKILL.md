---
name: search-las-vegas-homes
description: Search authorized Clark County MLS listings for buyers in Las Vegas, Henderson, and surrounding communities. Carry active search criteria to LVR property and agent pages.
---

# Search Las Vegas homes

1. Ask for the missing criteria essential to the buyer's request. Start with property type, then location, applicable property filters, affordability limits, and sort preference. Preserve explicit user choices. Ask before relaxing a constraint.
2. Use `lvr_get_context` to identify the chosen agent and authorized feed. Read the applicable published MLS governance using `lvr_get_governance`. If the feed cannot be used, explain the specific blocker and preserve the buyer's criteria.
3. Call `lvr_search_listings` with `consumerSearch: true`. Pass city, ZIP, minimum bedrooms, and any requested price bounds as tool-level filters. Include the full active allowlisted criteria in `searchContext`; this includes property type, max monthly payment, max down payment, max cash to close, max interest rate, and sort preference. Use `appliedFilters` and `contextOnlyFilters` to tell the buyer what the vendor query applied. Describe context-only constraints as pending and never present results as satisfying those constraints.
4. Use the attributed LVR view and its property detail links. Keep all required IDX and listing attribution. Use exact links returned by LVR. The first-party link carries only allowlisted search criteria. Preserve those values from the original search when opening an exact listing or agent profile. Keep contact, income, credit, identity, and credentials out of URLs.
5. Use the home affordability skill to estimate costs for a selected price or listing. Use only the actual MLS inputs available under the display permissions and label all scenario assumptions.
