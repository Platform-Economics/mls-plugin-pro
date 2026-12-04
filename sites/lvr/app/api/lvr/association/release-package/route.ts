import { getChatGPTUser } from '@/app/chatgpt-auth';
import { createAssociationReleasePackage, releasePackageStatus } from '@/lib/lvr/association-release-package';
import { failure, privateHeaders } from '@/lib/lvr/http';
import { LvrError, profileFor, requireAdmin } from '@/lib/lvr/store';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const user = await getChatGPTUser();
    if (!user) throw new LvrError('sign_in_required', 'Sign in to download the association connector.', 401);
    const profile = await profileFor(user);
    requireAdmin(profile);
    const format = new URL(request.url).searchParams.get('format');
    if (format && format !== 'status') throw new LvrError('invalid_format', 'Choose the connector ZIP or its release status.', 400);
    if (format === 'status') return Response.json({ ok: true, data: await releasePackageStatus(profile) }, { headers: privateHeaders });
    const archive = await createAssociationReleasePackage(profile);
    return new Response(archive.bytes.buffer, {
      headers: { ...privateHeaders, 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${archive.filename}"`, 'Content-Length': String(archive.bytes.byteLength) },
    });
  } catch (error) {
    const value = failure(error);
    return Response.json({ ok: false, error: value }, { status: value.status, headers: privateHeaders });
  }
}
