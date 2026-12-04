import { privateHeaders } from '@/lib/lvr/http';

// The former personal OAuth client is retired; association MLS uses a platform key.
export function GET() {
  return Response.json({ error: 'wrong_connection_type', message: 'Configure the association platform connection in Admin → Members.' }, { status: 410, headers: privateHeaders });
}
