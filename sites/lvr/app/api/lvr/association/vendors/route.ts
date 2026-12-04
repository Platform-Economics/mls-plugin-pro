import { getChatGPTUser } from '@/app/chatgpt-auth';
import { profileFor, requireAdmin, LvrError } from '@/lib/lvr/store';
import { checkBrowserOrigin, failure, privateHeaders, readJson } from '@/lib/lvr/http';
import { associationVendorState, createAssociationVendor, updateAssociationVendor, removeAssociationVendor } from '@/lib/lvr/association-vendors';

export const dynamic='force-dynamic';
async function admin() {
  const user=await getChatGPTUser();
  if(!user)throw new LvrError('sign_in_required','Sign in to manage approved vendors.',401);
  const profile=await profileFor(user); requireAdmin(profile); return profile;
}
function failed(error:unknown) { const value=failure(error);return Response.json({ok:false,error:value},{status:value.status,headers:privateHeaders}); }
export async function GET() { try { return Response.json({ok:true,data:await associationVendorState(await admin())},{headers:privateHeaders}); } catch(error) { return failed(error); } }
export async function POST(request:Request) {
  try {
    checkBrowserOrigin(request); const profile=await admin(); const body=await readJson(request);
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!['action','input'].includes(key)))throw new LvrError('invalid_request','Choose a vendor action.');
    let data;
    if(body.action==='create')data=await createAssociationVendor(profile,body.input);
    else if(body.action==='update')data=await updateAssociationVendor(profile,body.input);
    else if(body.action==='remove')data=await removeAssociationVendor(profile,body.input);
    else throw new LvrError('invalid_action','Choose a supported vendor action.');
    return Response.json({ok:true,data},{headers:privateHeaders});
  }catch(error){return failed(error);}
}
