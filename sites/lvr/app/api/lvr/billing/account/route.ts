import { getChatGPTUser } from '@/app/chatgpt-auth';
import { profileFor,LvrError } from '@/lib/lvr/store';
import { checkBrowserOrigin,failure,privateHeaders,readJson } from '@/lib/lvr/http';
import { ownedVendorSubscriptions,openVendorBillingPortal,cancelVendorSubscription } from '@/lib/lvr/vendor-billing';
export const dynamic='force-dynamic';
async function owner(){const user=await getChatGPTUser();if(!user)throw new LvrError('sign_in_required','Sign in to manage your subscriptions.',401);return profileFor(user);}
function failed(error:unknown){const value=failure(error);return Response.json({ok:false,error:value},{status:value.status,headers:privateHeaders});}
export async function GET(){try{return Response.json({ok:true,data:await ownedVendorSubscriptions(await owner())},{headers:privateHeaders});}catch(error){return failed(error);}}
export async function POST(request:Request){
  try{checkBrowserOrigin(request);const profile=await owner(),body=await readJson(request);let data;
    if(body?.action==='portal')data=await openVendorBillingPortal(profile);
    else if(body?.action==='cancel')data=await cancelVendorSubscription(profile,body.input);
    else throw new LvrError('invalid_action','Choose a billing action.');
    return Response.json({ok:true,data},{headers:privateHeaders});
  }catch(error){return failed(error);}
}
