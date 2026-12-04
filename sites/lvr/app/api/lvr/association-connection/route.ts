import { getChatGPTUser } from '@/app/chatgpt-auth';
import { profileFor, requireAdmin, LvrError } from '@/lib/lvr/store';
import { checkBrowserOrigin, readJson, privateHeaders, failure } from '@/lib/lvr/http';
import { ProviderError } from '@/lib/lvr/security';
import { associationConnectionStatus,saveAssociationConnection,checkAssociationConnection,disconnectAssociationConnection,readAssociationDirectory,setAssociationTestingMode } from '@/lib/lvr/association-connection';

export const dynamic='force-dynamic';
async function admin(){const user=await getChatGPTUser();if(!user)throw new LvrError('sign_in_required','Sign in to manage the association connection.',401);const p=await profileFor(user);requireAdmin(p);return p;}
function failed(error:unknown){const result=failure(error);if(error instanceof ProviderError&&error.status&&[400,401,403,409,429,503].includes(error.status))result.status=error.status;return Response.json({ok:false,error:result},{status:result.status,headers:privateHeaders});}
export async function GET(){try{return Response.json({ok:true,data:await associationConnectionStatus(await admin())},{headers:privateHeaders});}catch(error){return failed(error);}}
export async function POST(request:Request){
  try{
    checkBrowserOrigin(request);const p=await admin(),body=await readJson(request);
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!['action','input'].includes(key)))throw new LvrError('invalid_request','Choose a connection action.');
    let data;
    if(body.action==='save_connection')data=await saveAssociationConnection(p,body.input);
    else if(body.action==='set_testing_mode')data=await setAssociationTestingMode(p,body.input);
    else if(body.action==='check_connection')data=await checkAssociationConnection(p);
    else if(body.action==='disconnect')data=await disconnectAssociationConnection(p);
    else if(body.action==='search_members'||body.action==='search_offices')data=await readAssociationDirectory(p,body.action==='search_members'?'members':'offices',body.input??{});
    else throw new LvrError('invalid_action','Choose a supported association connection action.');
    return Response.json({ok:true,data},{headers:privateHeaders});
  }catch(error){return failed(error);}
}
