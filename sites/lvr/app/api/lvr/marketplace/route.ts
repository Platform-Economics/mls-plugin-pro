import { getChatGPTUser } from '@/app/chatgpt-auth';
import { z } from 'zod';
import { requireDashboardAccess } from '@/lib/lvr/member-access';
import { profileFor, LvrError } from '@/lib/lvr/store';
import { checkBrowserOrigin, failure, privateHeaders, readJson } from '@/lib/lvr/http';
import { marketplaceState, selectVendor, saveVendorConnection, testVendorConnection, setVendorConnectionEnabled, setListingVendor } from '@/lib/lvr/marketplace';
import { startVendorCheckout, openVendorBillingPortal, cancelVendorSubscription } from '@/lib/lvr/vendor-billing';

export const dynamic='force-dynamic';
async function profile(){const user=await getChatGPTUser();if(!user)throw new LvrError('sign_in_required','Sign in to manage your integrations.',401);await requireDashboardAccess(user);return profileFor(user);}
function failed(error:unknown){const value=failure(error);return Response.json({ok:false,error:value},{status:value.status,headers:privateHeaders});}
export async function GET(request?:Request){try{const scope=z.enum(['account','association']).parse(request?new URL(request.url).searchParams.get('scope')||'account':'account');return Response.json({ok:true,data:await marketplaceState(await profile(),scope)},{headers:privateHeaders});}catch(error){return failed(error);}}
export async function POST(request:Request){
  try{checkBrowserOrigin(request);const owner=await profile(),body=await readJson(request);
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!['action','input'].includes(key)))throw new LvrError('invalid_request','Choose a marketplace action.');
    let data;
    switch(body.action){
      case 'select':data=await selectVendor(owner,body.input);break;
      case 'configure':data=await saveVendorConnection(owner,body.input,'ui');break;
      case 'test':data=await testVendorConnection(owner,body.input);break;
      case 'set_enabled':data=await setVendorConnectionEnabled(owner,body.input);break;
      case 'set_listing_provider':data=await setListingVendor(owner,body.input);break;
      case 'checkout':data=await startVendorCheckout(owner,body.input);break;
      case 'billing_portal':data=await openVendorBillingPortal(owner,body.input??{});break;
      case 'cancel_subscription':data=await cancelVendorSubscription(owner,body.input);break;
      default:throw new LvrError('invalid_action','Choose a supported marketplace action.');
    }
    return Response.json({ok:true,data},{headers:privateHeaders});
  }catch(error){return failed(error);}
}
