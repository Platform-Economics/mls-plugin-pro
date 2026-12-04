import { buyerCriteria, consumerLink, isClarkCountyListing } from './consumer';
import { z } from 'zod';
import type { Profile } from './types';
import { first, profileFor, requireMember, policiesFor, LvrError, now, log, siteUrl } from './store';
import { normalizeListing } from './policy';
import { listingVendorSnapshot, readVendorListings } from './marketplace';

export const searchSchema=z.object({city:z.string().trim().max(100).optional(),postalCode:z.string().regex(/^\d{5}$/).optional(),minPrice:z.number().min(0).max(1e9).optional(),maxPrice:z.number().min(0).max(1e9).optional(),bedrooms:z.number().int().min(0).max(30).optional(),limit:z.number().int().min(1).max(50).optional(),consumerSearch:z.boolean().optional(),searchContext:buyerCriteria.optional(),listingKey:z.string().max(150).regex(/^[A-Za-z0-9_-]+$/).optional()}).strict().refine(v=>v.minPrice===undefined||v.maxPrice===undefined||v.minPrice<=v.maxPrice,'Minimum price must not exceed maximum price.');
export async function searchListings(requester:Profile,input:unknown) {
  const {consumerSearch, searchContext, ...criteria}=searchSchema.parse(input);
  const {city,postalCode,minPrice,maxPrice,bedrooms}=criteria;
  const requestFilters=criteria.listingKey?{}:Object.fromEntries(Object.entries({city,postalCode,minPrice,maxPrice,bedrooms}).filter(([,value])=>value!==undefined));
  const context={...searchContext,...requestFilters};
  let agent=requester;
  if(requester.membershipStatus!=='active') {
    const relation=await first('SELECT p.* FROM relationships r JOIN profiles p ON p.user_id=r.agent_id WHERE r.client_id=? AND r.status=?',requester.userId,'active');
    if(!relation)throw new LvrError('agent_connection_required','Verify your membership or accept an invitation from your chosen agent before searching this feed.',403);
    agent=await profileFor({userId:relation.user_id,email:relation.email,displayName:relation.display_name,fullName:relation.display_name});
  }
  await requireMember(agent);
  const controls=await policiesFor(agent),policy=controls.effective;
  if(!policy.approved||!policy.allowListingSearch)throw new LvrError('feed_not_enabled','The association’s approved feed policy and your broker’s search permission are required.',403);
  // Trestle establishes account access. Listings always use this agent's
  // explicit approved vendor choice; association or other feeds are not fallbacks.
  const selected=await listingVendorSnapshot(agent,'account');
  if(!selected)throw new LvrError('listing_vendor_required','Choose an approved MLS vendor in your dashboard before searching listings.',409);
  const mappedFields = new Set<string>(selected.vendor?.capabilities.find(item => item.key === 'listing.search')?.fields.map(field => field.source));
  const appliedFilters = Object.fromEntries(Object.entries(requestFilters).filter(([key]) => mappedFields.has(`search.${key}`)));
  const contextOnlyFilters = Object.keys(context).filter(key => !Object.hasOwn(appliedFilters,key));
  const capability=criteria.listingKey?'listing.detail':'listing.search';
  if(policy.deniedVendorCapabilities?.includes(capability))throw new LvrError('listing_not_allowed','Association or broker controls restrict this listing capability.',403);
  const limit=Math.min(criteria.limit||20,policy.maxResults,20);
  const raw=await readVendorListings(agent,{...criteria,limit},'account');
  const latest=await policiesFor(agent);
  if(JSON.stringify(latest.effective)!==JSON.stringify(policy)||latest.governance?.hash!==controls.governance?.hash)throw new LvrError('policy_changed','Association or broker controls changed during the search. Run the search again under the current policy.',409);
  if((await listingVendorSnapshot(agent,'account'))?.revision!==selected.revision)throw new LvrError('connection_changed','The selected vendor changed during the search. Run it again with the current selection.',409);
  const normalized=raw.map(record=>{
    if(consumerSearch&&!isClarkCountyListing(record))return null;
    const listing=normalizeListing(record,policy);
    if(!listing || listing.address==='Address withheld' || (!consumerSearch && !searchContext) || !/^[A-Za-z0-9_-]{1,150}$/.test(listing.listingKey))return listing;
    return {...listing, detailUrl:consumerLink(siteUrl(), '/properties/' + encodeURIComponent(listing.listingKey), context)};
  });
  const listings=normalized.filter((r):r is NonNullable<typeof r>=>r!==null).slice(0,limit);
  await log(requester,'search_listings','success',`${listings.length} displayed; ${normalized.filter(r=>r===null).length} withheld by display policy.`);
  return {listings,searchContext:context,appliedFilters,contextOnlyFilters,source:policy.sourceName,asOf:now(),governance:controls.governance,excludedCount:normalized.filter(r=>r===null).length,agent:{name:agent.displayName,memberId:agent.memberId,brokerageId:agent.brokerageId},message:listings.length?'Listing attribution must remain visible with these results.':'No displayable listings were returned. Restricted or incomplete records are withheld.'};
}
