import { redirect } from 'next/navigation';
import { requireChatGPTUser } from '@/app/chatgpt-auth';
import { getAccessState } from '@/lib/lvr/member-access';
import LvrAssociation from '@/components/lvr-association';

export const dynamic = 'force-dynamic';

export default async function AssociationPortal() {
  const access = await getAccessState(await requireChatGPTUser('/association'));
  if (access.accessKind !== 'admin') redirect(access.canOpenDashboard ? '/dashboard' : '/');
  return <LvrAssociation />;
}
