import { notFound } from 'next/navigation';
import { requireChatGPTUser } from '@/app/chatgpt-auth';
import { BuyerSearchContext } from '@/components/buyer-search-context';
import { consumerLink, readBuyerCriteria } from '@/lib/lvr/consumer';
import { searchListings } from '@/lib/lvr/search';
import { LvrError, profileFor, siteUrl } from '@/lib/lvr/store';

export const dynamic = 'force-dynamic';
export const metadata = {robots:{index:false, follow:false}, referrer:'no-referrer'};

export default async function PropertyPage({params, searchParams}: {
  params: Promise<{listingKey:string}>;
  searchParams: Promise<Record<string,string|string[]|undefined>>;
}) {
  const {listingKey} = await params;
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(listingKey)) notFound();
  const criteria = readBuyerCriteria(await searchParams);
  const filters = criteria.success ? criteria.data : {};
  const url = new URL(consumerLink(siteUrl(), '/properties/' + listingKey, filters));
  const user = await requireChatGPTUser(url.pathname + url.search);
  try {
    const profile = await profileFor(user);
    const {listings:[listing]} = await searchListings(profile,{listingKey,consumerSearch:true});
    if (!listing) notFound();
    return (
      <main className="mx-auto max-w-2xl p-6">
        <h1>{listing.address}</h1>
        {listing.price !== null && <p>{new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0}).format(listing.price)}</p>}
        <p>{[listing.status, listing.bedrooms === null ? null : listing.bedrooms + ' beds', listing.bathrooms === null ? null : listing.bathrooms + ' baths', listing.sqft === null ? null : listing.sqft + ' sq ft'].filter(Boolean).join(' · ')}</p>
        <p>Listed by {listing.listingAgent} at {listing.listingBroker} · {listing.contact}</p>
        <p>Source {listing.sourceName}</p>
        <img src={listing.idxIconUrl} alt="IDX" width={48}/>
        <p>{listing.idxDisclosure}</p>
        <p>{listing.copyright}</p>
        <BuyerSearchContext filters={filters}/>
      </main>
    );
  } catch (error) {
    if (!(error instanceof LvrError)) throw error;
    return <main className="mx-auto max-w-2xl p-6"><h1>Property details unavailable</h1><p>{error.message}</p><BuyerSearchContext filters={filters}/></main>;
  }
}
