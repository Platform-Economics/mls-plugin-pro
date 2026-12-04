import { getChatGPTUser } from '@/app/chatgpt-auth';
import { profileFor, requireAdmin, LvrError } from '@/lib/lvr/store';
import { checkBrowserOrigin, failure, privateHeaders, readJson } from '@/lib/lvr/http';
import { governanceState, saveGovernanceModel, retryGovernanceDocument, setGovernanceDocumentActive, startGovernanceGeneration, advanceGovernanceGeneration, publishGovernance, deleteGovernanceDocuments, restoreGovernanceDocument } from '@/lib/lvr/governance-service';

export const dynamic='force-dynamic';
export async function governanceAdmin() {
  const user=await getChatGPTUser();if(!user)throw new LvrError('sign_in_required','Sign in to open association governance.',401);
  const p=await profileFor(user);requireAdmin(p);return p;
}
export function governanceFailure(error:unknown) { const value=failure(error);return Response.json({ok:false,error:value},{status:value.status,headers:privateHeaders}); }
export async function GET() { try{return Response.json({ok:true,data:await governanceState(await governanceAdmin())},{headers:privateHeaders});}catch(error){return governanceFailure(error);} }
export async function POST(request:Request) {
  try {
    checkBrowserOrigin(request);const p=await governanceAdmin();const body=await readJson(request);
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!['action','input'].includes(key)))throw new LvrError('invalid_request','Choose a governance action.');
    let data:unknown;
    if(body.action==='save_model_config') data=await saveGovernanceModel(p,body.input);
    else if(body.action==='retry_document') data=await retryGovernanceDocument(p,body.input);
    else if(body.action==='delete_documents') data=await deleteGovernanceDocuments(p,body.input);
    else if(body.action==='restore_document') data=await restoreGovernanceDocument(p,body.input);
    else if(body.action==='set_document_active') data=await setGovernanceDocumentActive(p,body.input);
    else if(body.action==='generate') data=await startGovernanceGeneration(p);
    else if(body.action==='advance_job') data=await advanceGovernanceGeneration(p,body.input);
    else if(body.action==='publish') data=await publishGovernance(p,body.input);
    else if(body.action==='import_repository_documents') { const {importRepositoryDocuments}=await import('@/lib/lvr/governance-repository');data=await importRepositoryDocuments(p); }
    else throw new LvrError('invalid_action','Choose a supported governance action.');
    return Response.json({ok:true,data},{headers:privateHeaders});
  }catch(error){return governanceFailure(error);}
}
