import {verifyArchive} from '../lib/archive.js';
import {verifyCommitments,matchDisclosures,overdueUnrevealedCommitments} from '../lib/commitments.js';
import {b64,hex} from '../lib/protocol.js';

const PAGE_SIZE=50;
const el=id=>document.getElementById(id),state=el('verification-status');
const yieldFrame=()=>new Promise(resolve=>setTimeout(resolve,0));

async function load(path,mode='json'){
 const r=await fetch(path,{cache:'no-store'});
 if(!r.ok)throw Error('Download failed: '+path);
 if(mode==='json')return r.json();
 if(mode==='buffer')return r.arrayBuffer();
 return r.text();
}

const date=value=>new Date(value).toISOString().replace('T',' ').replace(/\.\d{3}Z$/,' UTC');

function renderRows(items){
 const frag=document.createDocumentFragment();
 for(const r of items){
  const s=r.signal,tr=document.createElement('tr'),time=date(s.time_bucket_start)+' – '+date(s.time_bucket_start+3600000);
  for(const value of [r.record.seq,time,s.action,s.quantity]){const td=document.createElement('td');td.textContent=value;tr.append(td);}
  const td=document.createElement('td');
  for(const ext of ['json','tsq','tsr']){
   const a=document.createElement('a');
   a.href='data/records/'+r.record.seq+'.'+ext;
   a.download='signal-'+r.record.seq+'.'+ext;
   a.textContent=ext.toUpperCase();
   td.append(a);
  }
  tr.append(td);
  frag.append(tr);
 }
 el('records').append(frag);
}

try{
 const [config,key,root,manifest]=await Promise.all([
  load('config.json'),
  load('trust/public-key.txt','text'),
  load('trust/freetsa-root.pem','text'),
  load('data/manifest.json'),
 ]);
 const trust={config,key:key.trim(),root};
 const isChunked=manifest.storage?.format==='chunked-v1';
 const recordChunks=isChunked?[...(manifest.storage.records_chunks||[])]:[];
 const commitmentChunks=isChunked?[...(manifest.storage.commitments_chunks||[])]:[];
 const crlB64Cache=new Map();
 const loadedRecordChunks=new Map();

 async function getCrlB64(hash){
  if(!/^[0-9a-f]{64}$/.test(hash))throw Error('Invalid CRL hash');
  let val=crlB64Cache.get(hash);
  if(!val){
   const buf=await load('data/crls/'+hash+'.crl','buffer');
   const actual=hex(await crypto.subtle.digest('SHA-256',buf));
   if(actual!==hash)throw Error('CRL hash mismatch');
   val=b64(buf);
   crlB64Cache.set(hash,val);
  }
  return val;
 }

 async function hydrateList(items){
  const out=[];
  for(const item of items){
   if(item?.tsa?.crl_sha256&&!item.tsa.crl_b64){
    const crl_b64=await getCrlB64(item.tsa.crl_sha256);
    const {crl_sha256:_omit,...restTsa}=item.tsa;
    out.push({...item,tsa:{...restTsa,crl_b64}});
   }else{
    out.push(item);
   }
  }
  return out;
 }

 async function loadRecordChunk(index){
  let data=loadedRecordChunks.get(index);
  if(!data){
   data=await load(recordChunks[index].file);
   loadedRecordChunks.set(index,data);
  }
  return data;
 }

 let legacyRecords=null;
 let legacyCommitments=null;
 const totalRecords=isChunked?manifest.published_seq:0;
 const totalCommitments=isChunked?(manifest.storage.commitments_count??0):0;

 if(!isChunked){
  [legacyRecords,legacyCommitments]=await Promise.all([load('data/records.json'),load('data/commitments.json')]);
 }

 const displayTotalRecords=isChunked?totalRecords:legacyRecords.length;
 const displayTotalCommitments=isChunked?totalCommitments:legacyCommitments.length;

 el('count').textContent=displayTotalRecords;
 el('commitment-count').textContent=displayTotalCommitments;
 el('updated').textContent=manifest.last_successful_sync_at
  ?date(manifest.last_successful_sync_at)
  :manifest.last_checked_utc_date||'Not synced';
 el('fingerprint').textContent=config.public_key_spki_sha256;
 el('empty').hidden=displayTotalRecords!==0;

 let renderedCount=0;
 let nextChunkIdx=recordChunks.length-1;
 let pendingBuffer=[];

 async function renderNextPage(){
  if(isChunked){
   while(pendingBuffer.length<PAGE_SIZE&&nextChunkIdx>=0){
    const chunk=await loadRecordChunk(nextChunkIdx--);
    pendingBuffer.push(...[...chunk].reverse());
   }
   const batch=pendingBuffer.splice(0,PAGE_SIZE);
   renderRows(batch);
   renderedCount+=batch.length;
  }else{
   const start=displayTotalRecords-renderedCount;
   const end=Math.max(0,start-PAGE_SIZE);
   const batch=legacyRecords.slice(end,start).reverse();
   renderRows(batch);
   renderedCount+=batch.length;
  }
  const footer=el('pagination');
  if(displayTotalRecords>0){
   footer.hidden=false;
   el('pagination-status').textContent='Showing '+renderedCount+' of '+displayTotalRecords+' disclosed records';
   el('load-more').hidden=renderedCount>=displayTotalRecords;
  }
 }

 await renderNextPage();
 el('load-more').addEventListener('click',async()=>{
  el('load-more').disabled=true;
  try{await renderNextPage();}finally{el('load-more').disabled=false;}
 });

 state.textContent='Ready to verify.';
 el('verify').disabled=false;

 el('verify').addEventListener('click',async()=>{
  el('verify').disabled=true;
  state.className='';
  state.textContent='Loading proof chunks…';
  try{
   let records,commitments;
   if(isChunked){
    const rawRecords=[];
    for(let i=0;i<recordChunks.length;i++){
     const chunk=await loadRecordChunk(i);
     rawRecords.push(...chunk);
    }
    const rawCommitments=[];
    for(let i=0;i<commitmentChunks.length;i++){
     const chunk=await load(commitmentChunks[i].file);
     rawCommitments.push(...chunk);
    }
    state.textContent='Loading CRLs…';
    records=await hydrateList(rawRecords);
    commitments=await hydrateList(rawCommitments);
   }else{
    records=legacyRecords;
    commitments=legacyCommitments;
   }

   const verifiedTsaCache=new Map();
   const result=await verifyArchive(records,trust,Date.now(),{
    verifiedTsaCache,
    onProgress:async(done,total)=>{
     if(done%20===0||done===total){
      state.textContent='Verifying disclosed records ('+done+' / '+total+')…';
      await yieldFrame();
     }
    },
   });
   const committed=await verifyCommitments(commitments,trust,Date.now(),{
    verifiedTsaCache,
    onProgress:async(done,total)=>{
     if(done%20===0||done===total){
      state.textContent='Verifying commitments ('+done+' / '+total+')…';
      await yieldFrame();
     }
    },
   });
   matchDisclosures(records,commitments);
    const overdue=overdueUnrevealedCommitments(commitments,records.length,trust.config,Date.now());
    if(overdue.length)throw Error('Overdue unrevealed commitments: '+overdue.join(', '));
   if(result.verified_records!==manifest.published_seq||result.chain_hash!==manifest.chain_hash)throw Error('Checkpoint mismatch');
   state.className='success';
   state.textContent='Verified '+result.verified_records+' disclosed records and '+committed.commitments+' commitments. TSA pending: '+committed.pending_tsa+'. Overdue unrevealed commitments: '+overdue.length+'.';
  }catch(error){
   state.className='error';
   state.textContent='Verification failed: '+error.message;
  }finally{
   el('verify').disabled=false;
  }
 });
}catch{state.className='error';state.textContent='Loading failed.';}
