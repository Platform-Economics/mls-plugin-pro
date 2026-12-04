import { getChatGPTUser } from '@/app/chatgpt-auth';
import { workspace, LvrError } from '@/lib/lvr/store';
import { executeAction } from '@/lib/lvr/actions';
import { failure, privateHeaders, readJson, checkBrowserOrigin } from '@/lib/lvr/http';
import { requireDashboardAccess } from '@/lib/lvr/member-access';
export const dynamic='force-dynamic';
export async function GET() {
  try {const user=await getChatGPTUser();if(!user)throw new LvrError('sign_in_required','Sign in with ChatGPT to open your LVR workspace.',401);await requireDashboardAccess(user,{allowSetup:true});return Response.json({ok:true,data:await workspace(user)},{headers:privateHeaders});}
  catch(e){const error=failure(e);return Response.json({ok:false,error},{status:error.status,headers:privateHeaders});}
}
export async function POST(request:Request) {
  try {checkBrowserOrigin(request);const user=await getChatGPTUser();if(!user)throw new LvrError('sign_in_required','Sign in to continue.',401);
    const body=await readJson(request);if(!body||typeof body.action!=='string'||body.action.length>80)throw new LvrError('invalid_action','Select a valid action.');
    // Invited consumers have no MLS ID. These two actions enforce the invited
    // email, recipient-bound token, active agent and explicit acceptance themselves.
    if(!['inspect_invitation','accept_invitation'].includes(body.action)){
      const access=await requireDashboardAccess(user,{allowSetup:true});
      const ownSetup=['get_context','save_profile'].includes(body.action)||(['save_integration','test_integration'].includes(body.action)&&body.input?.kind==='trestle');
      if(access.accessKind==='setup'&&!ownSetup)throw new LvrError('membership_required','Verify your own Trestle credentials before using protected member features.',403);
    }
    const data=await executeAction(user,body.action,body.input||{},'ui');return Response.json({ok:true,data},{headers:privateHeaders});
  }catch(e){const error=failure(e);return Response.json({ok:false,error},{status:error.status,headers:privateHeaders});}
}
