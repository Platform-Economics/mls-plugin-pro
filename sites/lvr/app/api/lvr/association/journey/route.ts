import { checkBrowserOrigin, privateHeaders, readJson } from '@/lib/lvr/http';
import { LvrError } from '@/lib/lvr/store';
import { getAssociationJourney, advanceAssociationJourney } from '@/lib/lvr/association-journey';
import { governanceAdmin, governanceFailure } from '../governance/route';
import type { AssociationJourneyAction } from '@/lib/lvr/association-journey-types';

export const dynamic='force-dynamic';
export async function GET() {
  try { return Response.json({ok:true,data:await getAssociationJourney(await governanceAdmin())},{headers:privateHeaders}); }
  catch(error) { return governanceFailure(error); }
}
export async function POST(request:Request) {
  try {
    checkBrowserOrigin(request);const p=await governanceAdmin();const body=await readJson(request);
    if(!body || typeof body!=='object' || Array.isArray(body) || Object.keys(body).some(key=>key!=='action') || !['start','advance','retry','pause','resume'].includes(String(body.action))) throw new LvrError('invalid_action','Choose a supported setup action.');
    return Response.json({ok:true,data:await advanceAssociationJourney(p,body.action as AssociationJourneyAction)},{headers:privateHeaders});
  } catch(error) {return governanceFailure(error);}
}
