import { chatGPTSignInPath, getChatGPTUser } from '@/app/chatgpt-auth';
import { profileFor, requireAdmin, LvrError, siteUrl } from '@/lib/lvr/store';
import { OAUTH_COOKIE } from '@/lib/lvr/hetibank-admin';
import { privateHeaders } from '@/lib/lvr/http';

export const dynamic = 'force-dynamic';

/** Old bookmarks lead to the secure platform-key form; no OAuth is started. */
export async function GET(request: Request) {
  const purpose = `${request.headers.get('purpose') || ''} ${request.headers.get('sec-purpose') || ''}`;
  if (/prefetch/i.test(purpose)) return new Response(null, { status: 204, headers: privateHeaders });
  const user = await getChatGPTUser();
  if (!user) return new Response(null, { status: 303, headers: { ...privateHeaders, Location: chatGPTSignInPath('/admin/members') } });
  let outcome = 'wrong_connection_type';
  try { requireAdmin(await profileFor(user)); }
  catch (error) { outcome = error instanceof LvrError && error.code === 'forbidden' ? 'access_denied' : 'start_failed'; }
  const destination = new URL('/admin/members', siteUrl());
  destination.searchParams.set('hetibank_oauth', outcome);
  return new Response(null, { status: 303, headers: { ...privateHeaders, Location: destination.href, 'Set-Cookie': `${OAUTH_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0` } });
}
