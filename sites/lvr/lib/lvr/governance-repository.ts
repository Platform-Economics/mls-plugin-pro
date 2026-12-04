// Server-only historical source imports. This module is never imported by a client component.
import type { Profile } from './types';
import { requireAdmin, LvrError, first } from './store';
import { governanceSha256 } from './governance-types';
import { governanceState, storeGovernanceDocument } from './governance-service';
import { repositoryDocuments } from './private-sources/repository-documents';

export async function importRepositoryDocuments(p:Profile) {
  requireAdmin(p);
  for(const doc of repositoryDocuments) {
    const existing=await first('SELECT deleted_at,status FROM governance_documents WHERE id=?',doc.id);
    // Explicit removal persists across bundled-source imports. Restore is a separate action.
    if(existing && (existing.deleted_at||existing.status!=='indexing'))continue;
    const bytes=Uint8Array.from(atob(doc.base64),char=>char.charCodeAt(0));
    if(await governanceSha256(bytes)!==doc.sha256)throw new LvrError('repository_source_integrity','The bundled repository document failed verification.',409);
    await storeGovernanceDocument(p,{id:doc.id,filename:doc.filename,title:doc.title,contentType:'application/pdf',bytes,active:false,
      provenance:{repository:doc.repository,commit:doc.commit,path:doc.path,gitBlobSha:doc.gitBlobSha,sha256:doc.sha256,status:'historical_copy_current_applicability_unconfirmed'}});
  }
  return governanceState(p);
}
