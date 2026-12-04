---
name: find-a-las-vegas-realtor
description: Find verified local REALTORS for home tours, buying, and selling in Las Vegas, Henderson, and Clark County, Nevada. Preserve the consumer's agent choice and search context.
---

# Find a Las Vegas REALTOR

1. Identify the requested service and target property area. Reuse the city, neighborhood, ZIP, or listing already provided. Ask one targeted question if the location is missing. Serve Las Vegas, Henderson, and the rest of Clark County, Nevada.
2. For an existing agent relationship, use `lvr_get_context` and preserve the consumer's choice. For discovery, use `lvr_search_registered_members`; use `q` for a known agent name or ID and `office` for the brokerage. Pass active buyer filters in `searchContext`.
3. Highlight local proximity only when LVR returns a verified area match. Never reveal a residential ZIP or infer travel time, expertise, availability, or provider access from a brokerage address or the buyer's ZIP. Explain that geographic ranking is unavailable when the tool supplies no area evidence.
4. Show a short list with name, brokerage, verified services when returned, and the exact `profileUrl`. Preserve its query string. Distinguish MLS search, mortgage affordability and title and escrow capabilities. Offer more results using the returned pagination. Explicitly report an empty directory.
5. Let the consumer choose. Ask before sharing consumer details or initiating an introduction. Treat a tour as confirmed only after an actual confirmation.
