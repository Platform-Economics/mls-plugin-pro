import { getChatGPTUser } from '@/app/chatgpt-auth';
import { LvrError, profileFor } from '@/lib/lvr/store';
import { publishedGovernance } from '@/lib/lvr/governance-service';
import { privateHeaders, failure } from '@/lib/lvr/http';

export const dynamic='force-dynamic';
export async function GET(request:Request) {
  try {
    const user=await getChatGPTUser();if(!user)throw new LvrError('sign_in_required','Sign in to read association terms.',401);
    const url=new URL(request.url),format=url.searchParams.get('format')||'json';
    if(!['json','prompt'].includes(format)||[...url.searchParams.keys()].some(key=>key!=='format'))throw new LvrError('invalid_format','Choose JSON or prompt.');
    const bundle=await publishedGovernance(await profileFor(user));
    const text=format==='json'?JSON.stringify(bundle,null,2):`LVR association terms — version ${bundle.version}\nBundle SHA-256: ${bundle.bundleHash}\nPublished: ${bundle.publishedAt}\n\n${bundle.termsText}\n\n${bundle.enforcement.instruction}\n`;
    return new Response(text,{headers:{...privateHeaders,'Content-Type':format==='json'?'application/json':'text/plain; charset=utf-8','Content-Disposition':`attachment; filename="lvr-association-terms-v${bundle.version}.${format==='json'?'json':'txt'}"`}});
  }catch(error){const value=failure(error);return Response.json({ok:false,error:value},{status:value.status,headers:privateHeaders});}
}
