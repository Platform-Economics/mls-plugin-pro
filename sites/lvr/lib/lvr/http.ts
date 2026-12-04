import { z } from 'zod';
import { LvrError, siteUrl } from './store';
import { ProviderError } from './security';
import { GovernanceError } from './governance-types';

export const privateHeaders={'Cache-Control':'no-store, private','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
export function failure(error:unknown) {
  if(error instanceof LvrError)return {code:error.code,message:error.message,status:error.status};
  if(error instanceof GovernanceError)return {code:error.code,message:error.message,status:error.status};
  if(error instanceof z.ZodError)return {code:'invalid_input',message:error.issues.map(i=>`${i.path.join('.')||'Input'}: ${i.message}`).join(' ').slice(0,800),status:400};
  if(error instanceof ProviderError)return {code:error.code,message:error.message,status:502};
  return {code:'request_failed',message:'The request could not be completed. No success was recorded. Check your settings and try again.',status:500};
}
export async function readJson(request:Request) {
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))throw new LvrError('content_type','Use application/json.',415);
  if(Number(request.headers.get('content-length')||0)>65536)throw new LvrError('request_too_large','The request is too large.',413);
  const reader=request.body?.getReader();if(!reader)throw new LvrError('empty_request','A JSON request body is required.');
  let size=0;const chunks:Uint8Array[]=[];
  while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>65536){await reader.cancel();throw new LvrError('request_too_large','The request is too large.',413);}chunks.push(part.value);}
  const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}
  try{return JSON.parse(new TextDecoder().decode(bytes));}catch{throw new LvrError('invalid_json','The request must contain valid JSON.');}
}
export function checkBrowserOrigin(request:Request) {
  const origin=request.headers.get('origin');
  const allowed=new Set([new URL(request.url).origin,new URL(siteUrl()).origin]);
  if(!origin||!allowed.has(origin)||request.headers.get('sec-fetch-site')==='cross-site')throw new LvrError('invalid_origin','Open the control panel and submit this action there.',403);
}
