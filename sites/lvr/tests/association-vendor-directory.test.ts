import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectVendorDirectory,projectVendorMember } from '../lib/lvr/association-vendor-directory';
import { ProviderError } from '../lib/lvr/security';

const member={member_key:'source-123',member_mls_id:'000123',member_full_name:'Fixture Member',member_email:'member@example.com',member_status:'Active',office_mls_id:'OFFICE-1',provider_secret:'must-not-be-returned'};
test('selected vendor directory projects a real bounded page without exposing extra provider fields',()=>{
  const result=projectVendorDirectory({data:{data:[member],total:1,limit:25,offset:0},source:'Selected vendor'},'members',{limit:25,offset:0});
  assert.equal(result.items[0].key,'source-123');assert.equal(result.total,1);assert.equal(result.source,'Association marketplace');
  assert.ok(!JSON.stringify(result).includes('must-not-be-returned'));
  const reso=projectVendorDirectory({value:[{MemberKey:'source-123',MemberMlsId:'000123'}],'@odata.count':1},'members',{limit:25,offset:0});
  assert.equal(reso.items[0].key,'source-123');
});
test('selected vendor malformed or uncounted pages cannot fabricate empty or complete directory results',()=>{
  for(const raw of [{data:[]},{data:[member],total:2,limit:25,offset:0},{data:[member],total:1,limit:50,offset:0},{data:[{}],total:1,limit:25,offset:0},{error:'private-provider-detail',data:[],total:0,limit:25,offset:0}]){
    assert.throws(()=>projectVendorDirectory(raw,'members',{limit:25,offset:0}),ProviderError);
  }
});
test('selected vendor exact member lookup checks the requested source key or MLS ID',()=>{
  assert.equal(projectVendorMember({data:member},'source-123').memberId,'000123');
  assert.equal(projectVendorMember({data:member},'000123').key,'source-123');
  assert.throws(()=>projectVendorMember({data:member},'other-id'),ProviderError);
  assert.throws(()=>projectVendorMember({value:[member,member]},'000123'),ProviderError);
});
