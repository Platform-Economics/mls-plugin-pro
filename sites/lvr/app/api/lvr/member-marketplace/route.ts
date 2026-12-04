import { getChatGPTUser } from '@/app/chatgpt-auth';
import { profileFor, LvrError } from '@/lib/lvr/store';
import { readMyVisibility, saveMemberVisibility, searchRegisteredMembers } from '@/lib/lvr/member-marketplace';
import { checkBrowserOrigin, failure, privateHeaders, readJson } from '@/lib/lvr/http';
export const dynamic='force-dynamic';
async function profile(){const user=await getChatGPTUser();if(!user)throw new LvrError('sign_in_required','Sign in to use the association marketplace.',401);return profileFor(user);}
function failed(error:unknown){const result=failure(error);return Response.json({ok:false,error:result},{status:result.status,headers:privateHeaders});}
export async function GET(request:Request){
  try{const p=await profile(),query=new URL(request.url).searchParams;
    const data=query.get('scope')==='mine'?await readMyVisibility(p):await searchRegisteredMembers(p,{q:query.get('q')||'',office:query.get('office')||'',offset:Number(query.get('offset')||0),limit:Number(query.get('limit')||25)});
    return Response.json({ok:true,data},{headers:privateHeaders});
  }catch(error){return failed(error);}
}
export async function POST(request:Request){
  try{checkBrowserOrigin(request);return Response.json({ok:true,data:await saveMemberVisibility(await profile(),await readJson(request))},{headers:privateHeaders});}
  catch(error){return failed(error);}
}
