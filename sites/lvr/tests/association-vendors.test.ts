import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { after, afterEach, beforeEach, test } from 'node:test';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import * as schema from '../db/schema';
import type { Profile } from '../lib/lvr/types';
import { VENDOR_SUGGESTIONS } from '../lib/lvr/association-vendor-types';

const runtime={env:{} as Record<string,unknown>,headers:new Headers()};
const globals=globalThis as unknown as {__LVR_VENDOR_TEST?:typeof runtime};
globals.__LVR_VENDOR_TEST=runtime;
const moduleUrl=(source:string)=>`data:text/javascript,${encodeURIComponent(source)}`;
const hooks=registerHooks({resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:moduleUrl('export const env=globalThis.__LVR_VENDOR_TEST.env'),shortCircuit:true};
  if(specifier==='next/headers')return {url:moduleUrl('export async function headers(){return globalThis.__LVR_VENDOR_TEST.headers}'),shortCircuit:true};
  if(specifier==='next/navigation')return {url:moduleUrl('export function redirect(url){throw new Error(url)}'),shortCircuit:true};
  return next(specifier,context);
}});
let sqlite:DatabaseSync;
class Prepared {
  private values:SQLInputValue[]=[];
  constructor(readonly sql:string){}
  bind(...values:unknown[]){this.values=values as SQLInputValue[];return this;}
  async first<T>(){const row=sqlite.prepare(this.sql).get(...this.values);return row?{...row} as T:null;}
  async all<T>(){return {results:sqlite.prepare(this.sql).all(...this.values).map(row=>({...row})) as T[]};}
  runSync(){const result=sqlite.prepare(this.sql).run(...this.values);return {success:true,meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}};}
  async run(){return this.runSync();}
}
const service=await import('../lib/lvr/association-vendors');
const route=await import('../app/api/lvr/association/vendors/route');
const admin:Profile={userId:'vendor-admin',email:'owner@example.com',displayName:'Fixture Admin',role:'admin',memberId:'',licenseNumber:'',brokerageId:'',phone:'',phoneVerified:false,contactEmail:'owner@example.com',contactEmailVerified:true,membershipStatus:'pending',updatedAt:'2026-01-01T00:00:00Z'};
const origin='https://lvr.example.com';
const quote=(value:string)=>`"${value.replaceAll('"','""')}"`;
const code=(expected:string)=>(error:unknown)=>!!error&&typeof error==='object'&&'code' in error&&error.code===expected;
beforeEach(()=>{
  sqlite=new DatabaseSync(':memory:');
  for(const table of Object.values(schema)){
    const config=getTableConfig(table);
    const columns=config.columns.map(column=>{
      const def=column.default===undefined?'':typeof column.default==='string'?` DEFAULT '${column.default.replaceAll("'","''")}'`:` DEFAULT ${String(column.default)}`;
      return `${quote(column.name)} ${column.getSQLType()}${column.primary?' PRIMARY KEY':''}${column.notNull?' NOT NULL':''}${def}`;
    });
    sqlite.exec(`CREATE TABLE ${quote(config.name)} (${columns.join(',')})`);
    for(const index of config.indexes){const i=index.config;sqlite.exec(`CREATE ${i.unique?'UNIQUE ':''}INDEX ${quote(i.name)} ON ${quote(config.name)} (${i.columns.map(column=>quote((column as {name:string}).name)).join(',')})`);}
  }
  for(const key of Object.keys(runtime.env))delete runtime.env[key];
  Object.assign(runtime.env,{DB:{prepare:(sql:string)=>new Prepared(sql),batch:async(statements:Prepared[])=>{
    sqlite.exec('BEGIN IMMEDIATE');
    try{const result=statements.map(statement=>statement.runSync());sqlite.exec('COMMIT');return result;}
    catch(error){sqlite.exec('ROLLBACK');throw error;}
  }},LVR_OWNER_EMAIL:admin.email,LVR_PUBLIC_URL:origin});
  runtime.headers=new Headers();
});
afterEach(()=>sqlite.close());
after(()=>{hooks.deregister();delete globals.__LVR_VENDOR_TEST;});
function signedIn(email=admin.email,id=admin.userId){runtime.headers.set('oai-authenticated-user-id',id);runtime.headers.set('oai-authenticated-user-email',email);}
function post(action:string,input:unknown,requestOrigin=origin){return new Request(`${origin}/api/lvr/association/vendors`,{method:'POST',headers:{'Content-Type':'application/json',Origin:requestOrigin},body:JSON.stringify({action,input})});}
function draft(){return {...VENDOR_SUGGESTIONS[0]};}

test('directory starts empty; suggestions never become implicit approvals',async()=>{
  assert.deepEqual((await service.associationVendorState(admin)).items,[]);
  assert.ok(VENDOR_SUGGESTIONS.every(v=>v.status==='review'&&v.mcpEndpoint===''));
  assert.equal(sqlite.prepare('SELECT count(*) AS total FROM association_vendors').get()?.total,0);
});
test('create, approve, edit, and remove persist profiles with audit evidence',async()=>{
  let state=await service.createAssociationVendor(admin,draft());
  let item=state.items[0];assert.equal(item.status,'review');assert.equal(item.revision,1);
  state=await service.updateAssociationVendor(admin,{...draft(),id:item.id,revision:item.revision,status:'approved',mcpEndpoint:'https://mcp.example.com/agent'});
  item=state.items[0];assert.equal(item.status,'approved');assert.equal(item.revision,2);assert.equal(item.mcpEndpoint,'https://mcp.example.com/agent');
  assert.deepEqual((await service.associationVendorState(admin)).items,state.items);
  state=await service.removeAssociationVendor(admin,{id:item.id,revision:item.revision});assert.deepEqual(state.items,[]);
  assert.deepEqual(sqlite.prepare('SELECT action FROM audit_events ORDER BY rowid').all().map(row=>row.action),['association_vendor_created','association_vendor_updated','association_vendor_removed']);
});
test('read/write endpoints require real admin identity and writes require same origin',async()=>{
  assert.equal((await route.GET()).status,401);
  signedIn('other@example.com','nonadmin');assert.equal((await route.GET()).status,403);
  assert.equal((await route.POST(post('create',draft()))).status,403);
  signedIn();assert.equal((await route.POST(post('create',draft(),'https://untrusted.example.com'))).status,403);
  const response=await route.POST(post('create',draft()));assert.equal(response.status,200);
  assert.match(response.headers.get('Cache-Control')||'',/no-store/);
  assert.equal((await route.GET()).status,200);
});
test('service authorization protects callers independently of the HTTP route',async()=>{
  const consumer={...admin,role:'consumer' as const};
  await assert.rejects(service.associationVendorState(consumer),code('forbidden'));
  await assert.rejects(service.createAssociationVendor(consumer,draft()),code('forbidden'));
  await assert.rejects(service.updateAssociationVendor(consumer,{}),code('forbidden'));
  await assert.rejects(service.removeAssociationVendor(consumer,{}),code('forbidden'));
  assert.equal(sqlite.prepare('SELECT count(*) AS total FROM association_vendors').get()?.total,0);
});
test('unsafe URLs and secret-bearing profiles are rejected before storage',async()=>{
  for(const website of ['javascript:alert(1)','http://vendor.example.com','https://user:secret@vendor.example.com','https://127.0.0.1','https://metadata.google.internal','https://vendor.example.com/?api_key=secret','https://vendor.example.com/#token','https://vendor.example.com:8080']){
    await assert.rejects(service.createAssociationVendor(admin,{...draft(),website}));
  }
  await assert.rejects(service.createAssociationVendor(admin,{...draft(),mcpEndpoint:'https://local.internal/mcp'}));
  await assert.rejects(service.createAssociationVendor(admin,{...draft(),apiKey:'secret'}));
  assert.equal(sqlite.prepare('SELECT count(*) AS total FROM association_vendors').get()?.total,0);
});
test('stale revisions cannot overwrite newer approvals or remove changed profiles',async()=>{
  const created=(await service.createAssociationVendor(admin,draft())).items[0];
  await service.updateAssociationVendor(admin,{...draft(),id:created.id,revision:created.revision,status:'approved'});
  await assert.rejects(service.updateAssociationVendor(admin,{...draft(),id:created.id,revision:created.revision,status:'suspended'}),code('vendor_changed'));
  await assert.rejects(service.removeAssociationVendor(admin,{id:created.id,revision:created.revision}),code('vendor_changed'));
  assert.equal((await service.associationVendorState(admin)).items[0].status,'approved');
  assert.equal(sqlite.prepare('SELECT count(*) AS total FROM audit_events').get()?.total,2);
});
test('duplicate normalized names resolve to a useful conflict without double records',async()=>{
  await service.createAssociationVendor(admin,{...draft(),name:'Follow Up Boss'});
  await assert.rejects(service.createAssociationVendor(admin,{...draft(),name:' follow  up BOSS '}),code('vendor_exists'));
  assert.equal((await service.associationVendorState(admin)).items.length,1);
});
test('unknown IDs and malformed actions fail without recording success',async()=>{
  signedIn();
  const id=crypto.randomUUID();
  assert.equal((await route.POST(post('remove',{id,revision:1}))).status,404);
  assert.equal((await route.POST(post('unrecognized',{}))).status,400);
  assert.equal(sqlite.prepare('SELECT count(*) AS total FROM audit_events').get()?.total,0);
});

test('Trestle metadata is retained as metadata and never proves account authentication',async()=>{
  const trestleMetadata={TRESTLE_API_URL:'https://api.cotality.com/trestle/odata',TRESTLE_RETS_ID:'fixture-vendor-rets-id',TRESTLE_TOKEN_URL:'https://api.cotality.com/trestle/oidc/connect/token'};
  const created=(await service.createAssociationVendor(admin,{...draft(),trestleMetadata})).items[0];
  assert.deepEqual(created.trestleMetadata,trestleMetadata);
  assert.equal(created.monthlyPriceCents,0);
  assert.equal(created.status,'review');
  assert.equal(sqlite.prepare('SELECT count(*) AS total FROM vendor_connections').get()?.total,0);
  for(const field of ['TRESTLE_API_URL','TRESTLE_TOKEN_URL'])await assert.rejects(service.createAssociationVendor(admin,{...draft(),name:`Invalid ${field}`,trestleMetadata:{...trestleMetadata,[field]:'https://token:secret@provider.example.com/'}}));
  await assert.rejects(service.createAssociationVendor(admin,{...draft(),name:'Unknown secret',trestleMetadata:{...trestleMetadata,secret:'not-metadata'}}));
});

test('listing and directory mappings require their own bounded inputs and cannot request client or secret data',()=>{
  const search={key:'listing.search',tool:'approved.search',fields:[{path:'page.limit',source:'search.limit'},{path:'filters.max_price',source:'search.maxPrice'}]};
  const detail={key:'listing.detail',tool:'approved.detail',fields:[{path:'id',source:'listing.key'}]};
  const directory={key:'directory.members',tool:'approved.members',fields:[{path:'limit',source:'directory.limit'},{path:'offset',source:'directory.offset'}]};
  assert.doesNotThrow(()=>service.vendorCapabilitySchema.parse(search));
  assert.doesNotThrow(()=>service.vendorCapabilitySchema.parse(detail));
  assert.doesNotThrow(()=>service.vendorCapabilitySchema.parse(directory));
  assert.throws(()=>service.vendorCapabilitySchema.parse({...search,fields:[{path:'email',source:'client.email'}]}));
  assert.throws(()=>service.vendorCapabilitySchema.parse({...detail,fields:[{path:'key',source:'request.idempotencyKey'}]}));
  assert.throws(()=>service.vendorCapabilitySchema.parse({...directory,fields:[{path:'offset',source:'directory.offset'}]}));
  assert.throws(()=>service.vendorCapabilitySchema.parse({...search,fields:[{path:'key',source:'credential'},{path:'limit',source:'search.limit'}]}));
});
