import { getChatGPTUser } from '@/app/chatgpt-auth';
import { profileFor, requireAdmin, LvrError } from '@/lib/lvr/store';
import { checkBrowserOrigin, failure, privateHeaders, readJson } from '@/lib/lvr/http';
import { benchmarkState, startBenchmark, advanceBenchmark, cancelBenchmark, resumeBenchmark, chatBenchmark } from '@/lib/lvr/association-benchmarks';

export const dynamic='force-dynamic';
async function admin(){const user=await getChatGPTUser();if(!user)throw new LvrError('sign_in_required','Sign in to test the association agent.',401);const p=await profileFor(user);requireAdmin(p);return p;}
function failed(error:unknown){const value=failure(error);return Response.json({ok:false,error:value},{status:value.status,headers:privateHeaders});}
export async function GET(request:Request){try{return Response.json({ok:true,data:await benchmarkState(await admin(),new URL(request.url).searchParams.get('runId')||undefined)},{headers:privateHeaders});}catch(error){return failed(error);}}
export async function POST(request:Request){try{
  checkBrowserOrigin(request);const p=await admin();const body=await readJson(request);
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!['action','input'].includes(key)))throw new LvrError('invalid_request','Choose a benchmark action.');
  let data:unknown;
  if(body.action==='start_run')data=await startBenchmark(p,body.input);
  else if(body.action==='advance_run')data=await advanceBenchmark(p,body.input);
  else if(body.action==='cancel_run')data=await cancelBenchmark(p,body.input);
  else if(body.action==='resume_run')data=await resumeBenchmark(p,body.input);
  else if(body.action==='chat')data=await chatBenchmark(p,body.input);
  else throw new LvrError('invalid_action','Choose a supported benchmark action.');
  return Response.json({ok:true,data},{headers:privateHeaders});
}catch(error){return failed(error);}}
