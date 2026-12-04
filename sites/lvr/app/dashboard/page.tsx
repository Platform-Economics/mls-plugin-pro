import LvrDashboard from '@/components/lvr-dashboard';
import { requireChatGPTUser } from '@/app/chatgpt-auth';
import { getAccessState } from '@/lib/lvr/member-access';
import { redirect } from 'next/navigation';
export const dynamic = 'force-dynamic';

export default async function Dashboard() {
  const access = await getAccessState(await requireChatGPTUser('/dashboard'));
  if (!access.canOpenDashboard) redirect('/');
  return <LvrDashboard adminMode={access.accessKind === 'admin'} />;
}
