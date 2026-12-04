import { z } from 'zod';
import type { Profile } from './types';
import type { AssociationVendor, AssociationVendorState, VendorCategory, VendorStatus } from './association-vendor-types';
import { all, database, first, json, LvrError, now, requireAdmin, uid, type Row } from './store';
import { validateEndpoint } from './security';

const publicHttps = z.string().trim().min(1).max(2_048).transform((value, context) => {
  try { return validateEndpoint(value); }
  catch {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Use a public HTTPS address without credentials, query parameters, or fragments.' });
    return z.NEVER;
  }
});
const optionalEndpoint = z.union([z.literal(''), publicHttps]);
const fieldPath = z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*){0,3}$/)
  .refine(value => !value.split('.').some(part => ['__proto__','prototype','constructor'].includes(part)), 'Use a safe field path.');
export const vendorCapabilitySchema = z.object({
  key: z.enum(['contact.create','transaction.create','listing.search','listing.detail','directory.members','directory.offices','member.detail']),
  tool: z.string().trim().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
  fields: z.array(z.object({path:fieldPath,source:z.enum(['client.name','client.email','transaction.title','request.idempotencyKey','search.city','search.postalCode','search.minPrice','search.maxPrice','search.bedrooms','search.limit','search.status','listing.key','directory.q','directory.offset','directory.limit','member.key'])}).strict()).min(1).max(16),
}).strict().superRefine((value,context)=>{
  const paths=value.fields.map(field=>field.path);
  if(paths.some((path,i)=>paths.some((other,j)=>i!==j&&(path===other||other.startsWith(`${path}.`)))))context.addIssue({code:'custom',message:'Action field paths must be unique and must not overlap.'});
  const allowed=value.key==='listing.search'
    ? ['search.city','search.postalCode','search.minPrice','search.maxPrice','search.bedrooms','search.limit','search.status']
    : value.key==='listing.detail' ? ['listing.key'] : value.key==='member.detail'?['member.key']
      : value.key.startsWith('directory.')?['directory.q','directory.offset','directory.limit']:['client.name','client.email','transaction.title','request.idempotencyKey'];
  if(value.fields.some(field=>!allowed.includes(field.source)))context.addIssue({code:'custom',message:'Use only the field sources available for this capability.'});
  const required=value.key==='listing.search'?'search.limit':value.key==='listing.detail'?'listing.key':value.key==='member.detail'?'member.key':value.key.startsWith('directory.')?'directory.limit':'request.idempotencyKey';
  if(!value.fields.some(field=>field.source===required))context.addIssue({code:'custom',message:`Map ${required} for this capability.`});
});
export const vendorTrestleMetadataSchema=z.object({
  TRESTLE_API_URL:optionalEndpoint.default(''),
  TRESTLE_RETS_ID:z.string().trim().max(300).refine(value=>!/[\x00-\x1f\x7f]/.test(value),'Use a plain-text RETS identifier.').default(''),
  TRESTLE_TOKEN_URL:optionalEndpoint.default(''),
}).strict();
export const vendorInputSchema = z.object({
  name: z.string().trim().min(2).max(100).refine(value => !/[\x00-\x1f\x7f]/.test(value), 'Use a plain-text vendor name.'),
  category: z.enum(['crm', 'transaction', 'listing', 'other']),
  description: z.string().trim().max(800),
  website: publicHttps,
  mcpEndpoint: optionalEndpoint,
  status: z.enum(['approved', 'review', 'suspended']),
  authMethod: z.literal('bearer').default('bearer'),
  capabilities: z.array(vendorCapabilitySchema).max(7).default([]).refine(items=>new Set(items.map(item=>item.key)).size===items.length,'Configure each action once.'),
  trestleMetadata:vendorTrestleMetadataSchema.default({}),
  monthlyPriceCents: z.number().int().min(0).max(100000).default(0).refine(value=>value===0||value>=100,'Use zero for no platform fee, or at least 100 cents.'),
}).strict();
const editSchema = vendorInputSchema.extend({ id: z.string().uuid(), revision: z.number().int().min(1) }).strict();
const removeSchema = z.object({ id: z.string().uuid(), revision: z.number().int().min(1) }).strict();

export function publicVendor(row: Row): AssociationVendor {
  return { id: row.id, name: row.name, category: row.category as VendorCategory, description: row.description,
    website: row.website, mcpEndpoint: row.mcp_endpoint, status: row.status as VendorStatus, revision: row.revision,
    authMethod:'bearer', capabilities:json(row.capabilities,[]), trestleMetadata:{TRESTLE_API_URL:'',TRESTLE_RETS_ID:'',TRESTLE_TOKEN_URL:'',...json(row.trestle_metadata,{})}, monthlyPriceCents:row.monthly_price_cents??0,
    createdAt: row.created_at, updatedAt: row.updated_at };
}
export async function associationVendorState(profile: Profile): Promise<AssociationVendorState> {
  requireAdmin(profile);
  return { items: (await all('SELECT * FROM association_vendors ORDER BY name_key LIMIT 500')).map(publicVendor) };
}
function normalizeName(name: string) { return name.normalize('NFKC').toLocaleLowerCase('en-US').replace(/\s+/g, ' '); }
function auditStatement(profile: Profile, action: string, detail: string) {
  return database().prepare('INSERT INTO audit_events (id,owner_id,brokerage_id,action,outcome,detail,created_at) VALUES (?,?,?,?,?,?,?)')
    .bind(uid(), profile.userId, profile.brokerageId, action, 'success', detail.slice(0, 350), now());
}
function invalidateSelectedAssociationVendor(vendorId:string){
  return database().prepare("UPDATE association_journeys SET input_hash='',lease_token=NULL,lease_until=NULL,updated_at=? WHERE id='association' AND changes()>0 AND EXISTS(SELECT 1 FROM vendor_listing_selections WHERE owner_id='association' AND vendor_id=?)").bind(now(),vendorId);
}
function isDuplicate(error: unknown) { return error instanceof Error && /UNIQUE constraint failed.*association_vendors\.name_key/i.test(error.message); }
async function ensureNameAvailable(nameKey: string, id?: string) {
  const existing = await first('SELECT id FROM association_vendors WHERE name_key=?', nameKey);
  if (existing && existing.id !== id) throw new LvrError('vendor_exists', 'This vendor is already in your directory. Edit its existing profile.', 409);
}
export async function createAssociationVendor(profile: Profile, input: unknown): Promise<AssociationVendorState> {
  requireAdmin(profile);
  const value = vendorInputSchema.parse(input), key = normalizeName(value.name);
  await ensureNameAvailable(key);
  const count = await first('SELECT count(*) AS total FROM association_vendors');
  if (Number(count?.total) >= 500) throw new LvrError('vendor_limit', 'The directory supports up to 500 vendor profiles.', 409);
  const id = uid(), timestamp = now();
  try {
    await database().batch([
      database().prepare('INSERT INTO association_vendors (id,name,name_key,category,description,website,mcp_endpoint,status,revision,auth_method,capabilities,trestle_metadata,monthly_price_cents,created_by,updated_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .bind(id,value.name,key,value.category,value.description,value.website,value.mcpEndpoint,value.status,1,value.authMethod,JSON.stringify(value.capabilities),JSON.stringify(value.trestleMetadata),value.monthlyPriceCents,profile.userId,profile.userId,timestamp,timestamp),
      auditStatement(profile, 'association_vendor_created', `${id} · ${value.name} · ${value.status}`),
    ]);
  } catch (error) {
    if (isDuplicate(error)) throw new LvrError('vendor_exists', 'This vendor is already in your directory. Refresh to see its profile.', 409);
    throw error;
  }
  return associationVendorState(profile);
}
async function currentVendor(id: string, revision: number) {
  const current = await first('SELECT * FROM association_vendors WHERE id=?', id);
  if (!current) throw new LvrError('vendor_not_found', 'This vendor was removed. Refresh the directory.', 404);
  if (current.revision !== revision) throw new LvrError('vendor_changed', 'This vendor changed in another session. Refresh before editing it.', 409);
  return current;
}
export async function updateAssociationVendor(profile: Profile, input: unknown): Promise<AssociationVendorState> {
  requireAdmin(profile);
  const value = editSchema.parse(input), key = normalizeName(value.name);
  await currentVendor(value.id, value.revision); await ensureNameAvailable(key,value.id);
  const timestamp = now();
  try {
    const results = await database().batch([
      database().prepare('UPDATE association_vendors SET name=?,name_key=?,category=?,description=?,website=?,mcp_endpoint=?,status=?,auth_method=?,capabilities=?,trestle_metadata=?,monthly_price_cents=?,revision=revision+1,updated_by=?,updated_at=? WHERE id=? AND revision=?')
        .bind(value.name,key,value.category,value.description,value.website,value.mcpEndpoint,value.status,value.authMethod,JSON.stringify(value.capabilities),JSON.stringify(value.trestleMetadata),value.monthlyPriceCents,profile.userId,timestamp,value.id,value.revision),
      database().prepare('INSERT INTO audit_events (id,owner_id,brokerage_id,action,outcome,detail,created_at) SELECT ?,?,?,?,?,?,? WHERE changes()>0')
        .bind(uid(),profile.userId,profile.brokerageId,'association_vendor_updated','success',`${value.id} · ${value.name} · ${value.status}`.slice(0,350),timestamp),
      invalidateSelectedAssociationVendor(value.id),
    ]);
    if (Number(results[0]?.meta?.changes) !== 1) throw new LvrError('vendor_changed', 'This vendor changed in another session. Refresh before editing it.', 409);
  } catch (error) {
    if (isDuplicate(error)) throw new LvrError('vendor_exists', 'This vendor name is already used by another profile.', 409);
    throw error;
  }
  return associationVendorState(profile);
}
export async function removeAssociationVendor(profile: Profile, input: unknown): Promise<AssociationVendorState> {
  requireAdmin(profile);
  const value=removeSchema.parse(input), current=await currentVendor(value.id,value.revision);
  const results=await database().batch([
    database().prepare('DELETE FROM association_vendors WHERE id=? AND revision=?').bind(value.id,value.revision),
    database().prepare('INSERT INTO audit_events (id,owner_id,brokerage_id,action,outcome,detail,created_at) SELECT ?,?,?,?,?,?,? WHERE changes()>0')
      .bind(uid(),profile.userId,profile.brokerageId,'association_vendor_removed','success',`${value.id} · ${current.name}`.slice(0,350),now()),
    invalidateSelectedAssociationVendor(value.id),
  ]);
  if(Number(results[0]?.meta?.changes)!==1)throw new LvrError('vendor_changed','This vendor changed in another session. Refresh before removing it.',409);
  return associationVendorState(profile);
}
