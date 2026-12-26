import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {verifyArchive} from '../lib/archive.js';
import {verifyCommitments,matchDisclosures,overdueUnrevealedCommitments} from '../lib/commitments.js';
import {validateHourly} from '../lib/hourly.js';
import {loadCommitments,loadManifest,loadRecords,STORAGE_FORMAT} from '../lib/store.js';
const [recordsArg,keyPath='trust/public-key.txt',rootPath='trust/freetsa-root.pem']=process.argv.slice(2);
const isDefaultArchive=!recordsArg||recordsArg==='data/records.json';
const config=JSON.parse(readFileSync('config.json','utf8'));
const trust={config,key:readFileSync(keyPath,'utf8').trim(),root:readFileSync(rootPath,'utf8')};
const verifiedTsaCache=new Map();
const records=isDefaultArchive?loadRecords():JSON.parse(readFileSync(recordsArg,'utf8'));
const result=await verifyArchive(records,trust,Date.now(),{verifiedTsaCache});
if(isDefaultArchive){
 validateHourly({schema_version:'6',event_type:'signal',deployment_id:config.deployment_id,symbol:'BTC-USDT-PERP',timeframe:'60',time_bucket_start:3600000,action:'buy',quantity:'1',disclosure_nonce:'0'.repeat(64)});
 const commitments=loadCommitments();
 const committed=await verifyCommitments(commitments,trust,Date.now(),{verifiedTsaCache});
 matchDisclosures(records,commitments);
 const overdue=overdueUnrevealedCommitments(commitments,records.length,config,Date.now());
 assert.equal(overdue.length,0,'Overdue unrevealed commitments: '+overdue.join(', '));
 committed.overdue_unrevealed_commitments=overdue.length;
 console.log(JSON.stringify(committed));
 const manifest=loadManifest();
 assert.equal(result.verified_records,manifest.published_seq);assert.equal(result.chain_hash,manifest.chain_hash);
 assert.equal(manifest.storage?.format,STORAGE_FORMAT);
 assert.equal(committed.commitments,manifest.storage.commitments_count);
 assert.equal(committed.chain_hash,manifest.storage.commitments_chain_hash);
 if(manifest.last_successful_sync_at!==undefined){
  const syncedAt=new Date(manifest.last_successful_sync_at);
  assert.equal(syncedAt.toISOString(),manifest.last_successful_sync_at);
  assert.equal(manifest.last_checked_utc_date,syncedAt.toISOString().slice(0,10));
 }
}
console.log(JSON.stringify(result,null,2));
