import { failure,privateHeaders } from '@/lib/lvr/http';
import { LvrError } from '@/lib/lvr/store';
import { handleBillingWebhook } from '@/lib/lvr/vendor-billing';

export const dynamic='force-dynamic';
export async function POST(request:Request){
  try{
    if(Number(request.headers.get('content-length')||0)>524288)throw new LvrError('webhook_too_large','Webhook body is too large.',413);
    const reader=request.body?.getReader();if(!reader)throw new LvrError('empty_webhook','A webhook body is required.');
    const chunks:Uint8Array[]=[];let size=0;
    while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>524288){await reader.cancel();throw new LvrError('webhook_too_large','Webhook body is too large.',413);}chunks.push(part.value);}
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
    const result=await handleBillingWebhook(new TextDecoder().decode(bytes),request.headers.get('stripe-signature'));
    return Response.json(result,{headers:privateHeaders});
  }catch(error){const value=failure(error);return Response.json({received:false,error:{code:value.code,message:value.message}},{status:value.status,headers:privateHeaders});}
}
