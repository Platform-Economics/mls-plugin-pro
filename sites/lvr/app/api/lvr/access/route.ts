import { getChatGPTUser } from '@/app/chatgpt-auth';
import { completeMemberAccess, getAccessState, startMemberAccess } from '@/lib/lvr/member-access';
import { checkBrowserOrigin, failure, privateHeaders, readJson } from '@/lib/lvr/http';
import { LvrError } from '@/lib/lvr/store';
export const dynamic = 'force-dynamic';

export async function GET() {
  try { return Response.json({ ok: true, data: await getAccessState(await getChatGPTUser()) }, { headers: privateHeaders }); }
  catch (e) { const error = failure(e); return Response.json({ ok: false, error }, { status: error.status, headers: privateHeaders }); }
}

export async function POST(request: Request) {
  try {
    checkBrowserOrigin(request);
    const user = await getChatGPTUser();
    if (!user) throw new LvrError('sign_in_required', 'Connect your ChatGPT account to continue securely.', 401);
    const body = await readJson(request);
    const data = body?.action === 'start' ? await startMemberAccess(user, body.input)
      : body?.action === 'complete' ? await completeMemberAccess(user, body.input)
      : (() => { throw new LvrError('invalid_action', 'Select a valid access action.'); })();
    return Response.json({ ok: true, data }, { headers: privateHeaders });
  } catch (e) { const error = failure(e); return Response.json({ ok: false, error }, { status: error.status, headers: privateHeaders }); }
}
