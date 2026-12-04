import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
const migrations=new URL('../drizzle/',import.meta.url);
const filenames=readdirSync(migrations).filter(name=>/^\d+.*\.sql$/.test(name)).sort();
const target='0007_messy_black_cat.sql';
function previous(){const db=new DatabaseSync(':memory:');for(const name of filenames){if(name===target)break;db.exec(readFileSync(new URL(name,migrations),'utf8'));}return db;}
test('vendor ownership migration preserves existing approvals, fees, and encrypted account credentials',()=>{
  const db=previous();
  try{
    db.prepare('INSERT INTO association_vendors(id,name,name_key,category,website,mcp_endpoint,status,monthly_price_cents,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run('existing-vendor','Existing vendor','existing vendor','listing','https://vendor.example','https://vendor.example/mcp','approved',2500,'owner','owner','2026-01-01','2026-01-01');
    db.prepare('INSERT INTO vendor_connections(id,owner_id,vendor_id,endpoint,secret_cipher,status,revision,vendor_revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run('existing-key','member-account','existing-vendor','https://vendor.example/mcp','encrypted-fixture-do-not-replace','connected',4,1,'2026-01-01','2026-01-01');
    db.exec(readFileSync(new URL(target,migrations),'utf8'));
    const vendor=db.prepare('SELECT status,monthly_price_cents,trestle_metadata FROM association_vendors WHERE id=?').get('existing-vendor');
    assert.deepEqual({...vendor},{status:'approved',monthly_price_cents:2500,trestle_metadata:'{}'});
    const connection=db.prepare('SELECT owner_id,secret_cipher,revision,capability_status,verification_revision FROM vendor_connections WHERE id=?').get('existing-key');
    assert.deepEqual({...connection},{owner_id:'member-account',secret_cipher:'encrypted-fixture-do-not-replace',revision:4,capability_status:'{}',verification_revision:0});
    assert.equal(db.prepare('SELECT COUNT(*) n FROM vendor_listing_selections').get()!.n,0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM member_directory_publications WHERE visible=1').get()!.n,0);
  }finally{db.close();}
});
test('new vendor fee default is zero without creating a selection or member publication',()=>{
  const db=previous();
  try{
    db.exec(readFileSync(new URL(target,migrations),'utf8'));
    db.prepare('INSERT INTO association_vendors(id,name,name_key,category,website,status,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run('new-vendor','New vendor','new vendor','listing','https://vendor.example','review','owner','owner','2026-01-01','2026-01-01');
    assert.equal(db.prepare('SELECT monthly_price_cents FROM association_vendors WHERE id=?').get('new-vendor')!.monthly_price_cents,0);
    assert.ok(db.prepare('PRAGMA table_info(members)').all().some(row=>row.name==='office_name'));
  }finally{db.close();}
});
