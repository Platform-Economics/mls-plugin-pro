import { getChatGPTUser } from '@/app/chatgpt-auth';
import { LvrError, profileFor, requireAdmin } from '@/lib/lvr/store';
import { checkBrowserOrigin, failure, privateHeaders, readJson } from '@/lib/lvr/http';
import { advanceAssociationMemberSync, associationMemberSnapshot, startAssociationMemberSync } from '@/lib/lvr/association-members';
import { prepareMemberEnrollmentInvitation, sendMemberEnrollmentInvitation } from '@/lib/lvr/member-enrollment-invitations';

export const dynamic = 'force-dynamic';
async function admin() {
  const user = await getChatGPTUser();
  if (!user) throw new LvrError('sign_in_required', 'Sign in to open association member controls.', 401);
  const profile = await profileFor(user);
  requireAdmin(profile);
  return profile;
}
function failed(error: unknown) {
  const value = failure(error);
  return Response.json({ ok: false, error: value }, { status: value.status, headers: privateHeaders });
}
export async function GET(request: Request) {
  try {
    const p = await admin();
    const url = new URL(request.url);
    if ([...url.searchParams.keys()].some(key => !['q', 'status', 'offset', 'limit'].includes(key))) throw new LvrError('invalid_query', 'Choose a supported member filter.');
    const input = Object.fromEntries(url.searchParams.entries());
    const values = { ...input, ...(input.offset !== undefined ? { offset: Number(input.offset) } : {}), ...(input.limit !== undefined ? { limit: Number(input.limit) } : {}) };
    return Response.json({ ok: true, data: await associationMemberSnapshot(p, values) }, { headers: privateHeaders });
  } catch (error) { return failed(error); }
}
export async function POST(request: Request) {
  try {
    checkBrowserOrigin(request);
    const p = await admin();
    const body = await readJson(request);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['action', 'input'].includes(key))) throw new LvrError('invalid_request', 'Choose an association member action.');
    let data: unknown;
    if (body.action === 'start_sync') data = await startAssociationMemberSync(p);
    else if (body.action === 'advance_sync') data = await advanceAssociationMemberSync(p, body.input);
    else if (body.action === 'prepare_invitation') data = await prepareMemberEnrollmentInvitation(p, body.input);
    else if (body.action === 'send_invitation') data = await sendMemberEnrollmentInvitation(p, body.input);
    else throw new LvrError('invalid_action', 'Choose a supported association member action.');
    return Response.json({ ok: true, data }, { headers: privateHeaders });
  } catch (error) { return failed(error); }
}
