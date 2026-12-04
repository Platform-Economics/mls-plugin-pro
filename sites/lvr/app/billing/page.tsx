import { requireChatGPTUser } from '@/app/chatgpt-auth';
import LvrAccountBilling from '@/components/lvr-account-billing';
export const dynamic='force-dynamic';
export default async function Billing(){await requireChatGPTUser('/billing');return <main style={{maxWidth:900,margin:'0 auto',padding:'64px 24px'}}><LvrAccountBilling/></main>;}
