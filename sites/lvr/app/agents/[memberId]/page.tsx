import { notFound } from 'next/navigation';
import { BuyerSearchContext } from '@/components/buyer-search-context';
import { readBuyerCriteria } from '@/lib/lvr/consumer';
import { searchRegisteredMembers } from '@/lib/lvr/member-marketplace';

export const dynamic = 'force-dynamic';
export const metadata = {robots:{index:false, follow:false}, referrer:'no-referrer'};

export default async function AgentPage({params, searchParams}: {
  params: Promise<{memberId:string}>;
  searchParams: Promise<Record<string,string|string[]|undefined>>;
}) {
  const {memberId} = await params;
  if (!memberId || memberId.length > 150) notFound();
  const {items:[agent]} = await searchRegisteredMembers(null,{memberId,limit:1});
  if (!agent) notFound();
  const criteria = readBuyerCriteria(await searchParams);
  return (
    <main className="mx-auto max-w-2xl p-6">
      <p>Las Vegas REALTORS®</p>
      <h1>{agent.displayName}</h1>
      <p>{agent.officeName || agent.officeId}</p>
      {agent.licenseNumber && <p>License {agent.licenseNumber}</p>}
      {criteria.success && <BuyerSearchContext filters={criteria.data}/>}
    </main>
  );
}
