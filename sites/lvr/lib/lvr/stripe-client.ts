import { LvrError } from './store';

export type StripeObject = Record<string, unknown>;
export const STRIPE_API_VERSION='2026-11-18.endive';
export function object(value:unknown):StripeObject{return value&&typeof value==='object'&&!Array.isArray(value)?value as StripeObject:{};}
export function stripeId(value:unknown):string{return typeof value==='string'?value:typeof object(value).id==='string'?String(object(value).id):'';}
export function dataItems(value:unknown):StripeObject[]{const data=object(value).data;return Array.isArray(data)?data.map(object):[];}

/** Worker-native REST client. No global API key, secret logging, redirects, or implicit POST retries. */
export class StripeClient {
  constructor(private readonly key:string){}
  async request(path:string,method:'GET'|'POST'='GET',params:Record<string,string>={},idempotencyKey?:string):Promise<StripeObject>{
    if(!/^\/[a-z0-9_/?=&%.-]+$/i.test(path))throw new LvrError('invalid_billing_request','The billing request is invalid.');
    const form=new URLSearchParams(params);
    const url=`https://api.stripe.com/v1${path}${method==='GET'&&form.size?`${path.includes('?')?'&':'?'}${form}`:''}`;
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
    try{
      const response=await fetch(url,{method,redirect:'error',signal:controller.signal,
        headers:{Authorization:`Bearer ${this.key}`,'Stripe-Version':STRIPE_API_VERSION,...(method==='POST'?{'Content-Type':'application/x-www-form-urlencoded'}:{}),...(idempotencyKey?{'Idempotency-Key':idempotencyKey}:{})},
        ...(method==='POST'?{body:form}:{})});
      const payload=object(await response.json());
      if(!response.ok)throw new LvrError('billing_provider_error',response.status===401||response.status===403?'Billing credentials or permissions were rejected. Contact the administrator.':'Stripe could not complete this request. Check billing activity before trying again.',502);
      return payload;
    }catch(error){if(error instanceof LvrError)throw error;throw new LvrError('billing_unavailable','The billing provider did not confirm the request. Retry the same action; a second checkout will not be created.',503);}
    finally{clearTimeout(timer);}
  }
}

export async function verifyStripeEvent(raw:string,signature:string|null,secret:string,nowMs=Date.now()):Promise<StripeObject>{
  const parts=(signature||'').split(',').map(part=>part.split('='));
  const timestamps=parts.filter(([key])=>key==='t');
  const timestamp=timestamps.length===1?timestamps[0][1]:'';
  const signatures=parts.filter(([key,value])=>key==='v1'&&/^[a-f0-9]{64}$/i.test(value||'')).map(([,value])=>value);
  if(!/^\d+$/.test(timestamp)||Math.abs(nowMs/1000-Number(timestamp))>300||!signatures.length)throw new LvrError('invalid_webhook_signature','Invalid webhook signature.',400);
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  let verified=false;
  for(const hex of signatures){const bytes=Uint8Array.from(hex.match(/.{2}/g)!,pair=>parseInt(pair,16));if(await crypto.subtle.verify('HMAC',key,bytes,new TextEncoder().encode(`${timestamp}.${raw}`)))verified=true;}
  if(!verified)throw new LvrError('invalid_webhook_signature','Invalid webhook signature.',400);
  let event:StripeObject;try{event=object(JSON.parse(raw));}catch{throw new LvrError('invalid_webhook','Invalid webhook body.',400);}
  if(typeof event.id!=='string'||!/^evt_[a-zA-Z0-9]+$/.test(event.id)||typeof event.type!=='string'||typeof event.created!=='number'||typeof event.livemode!=='boolean'||!object(event.data).object)throw new LvrError('invalid_webhook','Invalid webhook event.',400);
  return event;
}
