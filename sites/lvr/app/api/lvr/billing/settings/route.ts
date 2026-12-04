import { getChatGPTUser } from '@/app/chatgpt-auth';
import { profileFor,requireAdmin,LvrError } from '@/lib/lvr/store';
import { checkBrowserOrigin,failure,privateHeaders,readJson } from '@/lib/lvr/http';
import { billingSettingsStatus,saveBillingSettings } from '@/lib/lvr/vendor-billing';

export const dynamic='force-dynamic';
async function admin(){const user=await getChatGPTUser();if(!user)throw new LvrError('sign_in_required','Sign in as the administrator.',401);const profile=await profileFor(user);requireAdmin(profile);return profile;}
function failed(error:unknown){const value=failure(error);return Response.json({ok:false,error:value},{status:value.status,headers:privateHeaders});}
export async function GET(){try{await admin();return Response.json({ok:true,data:await billingSettingsStatus()},{headers:privateHeaders});}catch(error){return failed(error);}}
export async function POST(request:Request){try{checkBrowserOrigin(request);return Response.json({ok:true,data:await saveBillingSettings(await admin(),await readJson(request))},{headers:privateHeaders});}catch(error){return failed(error);}}
