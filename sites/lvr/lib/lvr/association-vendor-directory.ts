import type { DirectoryMember,DirectoryOffice } from './hetibank-directory';
import { projectTrestleMember,projectTrestleOffice,type TrestleDirectoryKind } from './providers';
import { ProviderError } from './security';

const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
function invalid():never{throw new ProviderError('DIRECTORY_RESPONSE_INVALID','The selected vendor did not return a valid directory response. No member or office records were accepted.');}
/** Known JSON/MCP wrappers only; provider bodies are never returned unprojected. */
function payload(input:unknown):Record<string,unknown>{
  let value=input;
  for(let depth=0;depth<6;depth++){
    if(!record(value)||value.error!=null||value.isError===true||value.ok===false||value.success===false)invalid();
    if(record(value.structuredContent)){value=value.structuredContent;continue;}
    if(record(value.data)){value=value.data;continue;}
    if(Array.isArray(value.content)&&!Array.isArray(value.data)&&!Array.isArray(value.value)){
      const text=value.content.filter(record).filter(item=>item.type==='text'&&typeof item.text==='string');
      if(text.length!==1||String(text[0].text).length>2_000_000)invalid();
      try{value=JSON.parse(String(text[0].text));continue;}catch{invalid();}
    }
    return value;
  }
  return invalid();
}
const memberMapping:Record<string,string>={member_key:'MemberKey',member_mls_id:'MemberMlsId',member_full_name:'MemberFullName',member_first_name:'MemberFirstName',member_last_name:'MemberLastName',member_email:'MemberEmail',member_mobile_phone:'MemberMobilePhone',member_phone:'MemberDirectPhone',member_state_license:'MemberStateLicense',member_status:'MemberStatus',member_type:'MemberType',office_key:'OfficeKey',office_mls_id:'OfficeMlsId',office_name:'OfficeName',modification_ts:'ModificationTimestamp'};
const officeMapping:Record<string,string>={office_key:'OfficeKey',office_mls_id:'OfficeMlsId',office_name:'OfficeName',office_email:'OfficeEmail',office_phone:'OfficePhone',city:'OfficeCity',office_status:'OfficeStatus'};
function remap(value:unknown,mapping:Record<string,string>):Record<string,unknown>{
  if(!record(value))invalid();
  const result={...value};
  for(const [source,target]of Object.entries(mapping))if(Object.hasOwn(value,source)&&!Object.hasOwn(result,target))result[target]=value[source];
  return result;
}
function optionalText(value:unknown):string|undefined{if(value===undefined||value===null||value==='')return undefined;if(typeof value!=='string'||value.length>2048)invalid();return value;}
function member(value:unknown):DirectoryMember{
  const row=remap(value,memberMapping),projected=projectTrestleMember(row);
  return {...projected,sourceSyncedAt:optionalText(row.last_synced_at),absentFromFeedAt:optionalText(row.absent_from_feed_at)};
}
function office(value:unknown):DirectoryOffice{
  const row=remap(value,officeMapping),projected=projectTrestleOffice(row);
  if(row.member_count!==undefined&&row.member_count!==null){if(typeof row.member_count!=='number'||!Number.isSafeInteger(row.member_count)||row.member_count<0)invalid();projected.memberCount=row.member_count;}
  return projected;
}
export function projectVendorDirectory(input:unknown,kind:TrestleDirectoryKind,request:{limit:number;offset:number}){
  const page=payload(input),rows=Array.isArray(page.value)?page.value:page.data,total=page['@odata.count']??page.total;
  if(!Array.isArray(rows)||rows.length>request.limit||typeof total!=='number'||!Number.isSafeInteger(total)||total<0||rows.length!==Math.min(request.limit,Math.max(total-request.offset,0))||(page.limit!==undefined&&page.limit!==request.limit)||(page.offset!==undefined&&page.offset!==request.offset))invalid();
  const items=kind==='members'?rows.map(member):rows.map(office);
  if(new Set(items.map(item=>item.key)).size!==items.length)invalid();
  return {items,total,limit:request.limit,offset:request.offset,hasMore:request.offset+items.length<total,retrievedAt:new Date().toISOString(),source:'Association marketplace' as const};
}
export function projectVendorMember(input:unknown,key:string):DirectoryMember{
  const value=payload(input);
  const collection=Array.isArray(value.value)?value.value:Array.isArray(value.data)?value.data:null;
  if(collection&&collection.length!==1)invalid();
  const projected=member(collection?collection[0]:value);
  if(projected.key!==key&&projected.memberId!==key)invalid();
  return projected;
}
