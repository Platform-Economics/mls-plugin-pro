import { getChatGPTUser } from '@/app/chatgpt-auth';
import { associationMcpAdmin } from '@/lib/lvr/association-mcp';
import { checkBrowserOrigin, failure, privateHeaders, readJson } from '@/lib/lvr/http';
import { LvrError, profileFor } from '@/lib/lvr/store';

export const dynamic = 'force-dynamic';

async function respond(request?: Request) {
  try {
    if (request) checkBrowserOrigin(request);
    const user = await getChatGPTUser();
    if (!user) throw new LvrError('sign_in_required', 'Sign in to manage the association connection.', 401);
    const profile = await profileFor(user);
    const body = request ? await readJson(request) : undefined;
    if (request && typeof body?.action !== 'string') throw new LvrError('invalid_action', 'Choose a connection action.');
    return Response.json({ok:true,data:await associationMcpAdmin(profile,body?.action,body?.input)}, {headers:privateHeaders});
  } catch (cause) {
    const error = failure(cause);
    return Response.json({ok:false,error},{status:error.status,headers:privateHeaders});
  }
}

export function GET() { return respond(); }
export function POST(request: Request) { return respond(request); }
