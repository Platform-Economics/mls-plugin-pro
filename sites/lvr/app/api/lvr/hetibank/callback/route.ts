import { getChatGPTUser } from '@/app/chatgpt-auth';
import { profileFor, requireAdmin, LvrError, siteUrl } from '@/lib/lvr/store';
import { OAUTH_COOKIE } from '@/lib/lvr/hetibank-admin';
import { privateHeaders } from '@/lib/lvr/http';

export const dynamic = 'force-dynamic';

/** Personal OAuth cannot grant platform MLS scopes. Never exchange old codes. */
export async function GET(_request: Request) {
  let outcome = 'wrong_connection_type';
  try {
    const user = await getChatGPTUser();
    if (!user) throw new LvrError('sign_in_required', 'Sign in to LVR to configure the association connection.', 401);
    requireAdmin(await profileFor(user));
  } catch (error) {
    outcome = error instanceof LvrError && error.code === 'forbidden' ? 'access_denied' : 'sign_in_required';
  }
  // No callback parameter, code, state, or provider error is reflected.
  const destination = new URL('/admin/members', siteUrl());
  destination.searchParams.set('hetibank_oauth', outcome);
  return new Response(null, { status: 303, headers: { ...privateHeaders, Location: destination.href, 'Set-Cookie': `${OAUTH_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0` } });
}
