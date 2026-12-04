import LvrDashboard from '@/components/lvr-dashboard';
import { requireChatGPTUser } from '@/app/chatgpt-auth';
import { getAccessState } from '@/lib/lvr/member-access';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

export default async function AdminDeliverySettings() {
  const access = await getAccessState(await requireChatGPTUser('/admin/delivery'));
  if (access.accessKind !== 'admin') redirect(access.canOpenDashboard ? '/dashboard' : '/');
  return <LvrDashboard adminMode initialView="settings" />;
}
