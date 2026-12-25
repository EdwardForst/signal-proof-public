import {rmSync,mkdirSync,copyFileSync,cpSync,existsSync,writeFileSync} from 'node:fs';
import {build} from 'esbuild';
import {ZERO} from '../lib/archive.js';
import {loadCommitments,loadManifest,loadRecords} from '../lib/store.js';

rmSync('dist',{recursive:true,force:true});
// Publish only the listed verification files.
mkdirSync('dist/trust',{recursive:true});
mkdirSync('dist/data/records',{recursive:true});
for(const [src,dst] of [
 ['site/index.html','dist/index.html'],
 ['site/styles.css','dist/styles.css'],
 ['README.md','dist/README.md'],
 ['config.json','dist/config.json'],
 ['trust/public-key.txt','dist/trust/public-key.txt'],
 ['trust/freetsa-root.pem','dist/trust/freetsa-root.pem'],
 ['data/manifest.json','dist/data/manifest.json'],
])copyFileSync(src,dst);

if(existsSync('data/chunks'))cpSync('data/chunks','dist/data/chunks',{recursive:true});
if(existsSync('data/crls'))cpSync('data/crls','dist/data/crls',{recursive:true});

await build({entryPoints:['site/app.js'],bundle:true,format:'esm',platform:'browser',target:'es2022',outfile:'dist/app.js',minifySyntax:true,minifyWhitespace:true,minifyIdentifiers:false});

const records=loadRecords();
const commitments=loadCommitments();
const manifest=loadManifest();

// Materialize full JSON bundles into dist/ for direct download & legacy tooling compatibility.
writeFileSync('dist/data/records.json',JSON.stringify(records,null,2)+'\n');
writeFileSync('dist/data/commitments.json',JSON.stringify(commitments,null,2)+'\n');

for(const receipt of records){
 const base='dist/data/records/'+receipt.record.seq;
 writeFileSync(base+'.json',JSON.stringify(receipt,null,2)+'\n');
 writeFileSync(base+'.tsq',Buffer.from(receipt.tsa.query_b64,'base64'));
 writeFileSync(base+'.tsr',Buffer.from(receipt.tsa.response_b64,'base64'));
}
console.log('Built public site with '+records.length+' released records.');

const status={
 schema_version:1,
 last_successful_sync_at:manifest.last_successful_sync_at??null,
 commitments:{seq:commitments.length,chain_hash:commitments.at(-1)?.chain_hash??ZERO},
 disclosures:{seq:manifest.published_seq,chain_hash:manifest.chain_hash},
};
writeFileSync('dist/data/status.json',JSON.stringify(status,null,2)+'\n');
