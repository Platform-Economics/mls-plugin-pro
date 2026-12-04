import { checkBrowserOrigin, privateHeaders } from '@/lib/lvr/http';
import { LvrError } from '@/lib/lvr/store';
import { GOVERNANCE_LIMITS } from '@/lib/lvr/governance-types';
import { governanceState, readGovernanceSource, storeGovernanceDocument } from '@/lib/lvr/governance-service';
import { governanceAdmin, governanceFailure } from '../route';

export const dynamic='force-dynamic';
export async function GET(request:Request) {
  try {
    const p=await governanceAdmin(),url=new URL(request.url);
    if([...url.searchParams.keys()].some(key=>!['id','format'].includes(key)))throw new LvrError('invalid_query','Choose a document and format.');
    const file=await readGovernanceSource(p,url.searchParams.get('id')||'',url.searchParams.get('format')||'source');
    const filename=file.filename.replace(/[^A-Za-z0-9._-]/g,'_');
    return new Response(file.body,{headers:{...privateHeaders,'Content-Type':file.type,'Content-Disposition':`attachment; filename="${filename}"`,'Content-Security-Policy':"sandbox; default-src 'none'"}});
  }catch(error){return governanceFailure(error);}
}
export async function POST(request:Request) {
  try {
    checkBrowserOrigin(request);const p=await governanceAdmin();
    if(!request.headers.get('content-type')?.startsWith('multipart/form-data'))throw new LvrError('content_type','Upload the document using the secure form.',415);
    const maximum=GOVERNANCE_LIMITS.bytes+64*1024;
    if(Number(request.headers.get('content-length')||0)>maximum)throw new LvrError('document_size_exceeded','Upload a file no larger than 8 MB.',413);
    const reader=request.body?.getReader();if(!reader)throw new LvrError('empty_request','Choose a source document.');
    const chunks:Uint8Array[]=[];let size=0;
    while(true){const item=await reader.read();if(item.done)break;size+=item.value.length;if(size>maximum){await reader.cancel();throw new LvrError('document_size_exceeded','Upload a file no larger than 8 MB.',413);}chunks.push(item.value);}
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
    const form=await new Response(bytes,{headers:{'Content-Type':request.headers.get('content-type')!}}).formData();
    if([...form.keys()].some(key=>!['file','title','replacesId','expectedHash'].includes(key))||form.getAll('file').length!==1
      ||['title','replacesId','expectedHash'].some(key=>form.getAll(key).length>1))throw new LvrError('invalid_upload','Upload one document at a time.');
    const file=form.get('file'),title=form.get('title'),replacesId=form.get('replacesId'),expectedHash=form.get('expectedHash');
    if(!file||typeof file==='string'||[title,replacesId,expectedHash].some(value=>value!==null&&typeof value!=='string'))throw new LvrError('invalid_upload','Choose a source document and an optional title.');
    if((replacesId!==null)!==(expectedHash!==null))throw new LvrError('invalid_replacement','Choose the document to replace and its current source hash.');
    const uploadResult=await storeGovernanceDocument(p,{filename:file.name,title:typeof title==='string'?title:undefined,contentType:file.type,bytes:new Uint8Array(await file.arrayBuffer()),
      ...(typeof replacesId==='string'&&typeof expectedHash==='string'?{replacesId,expectedHash}: {})});
    return Response.json({ok:true,data:{...await governanceState(p),uploadResult}},{headers:privateHeaders});
  }catch(error){return governanceFailure(error);}
}
