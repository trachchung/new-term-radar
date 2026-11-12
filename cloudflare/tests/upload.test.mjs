import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { timingSafeEqual } from 'node:crypto';
const code=fs.readFileSync(new URL('../src/index.js',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace('export class','class').replace('export default','globalThis.worker=');
function setup(){
 const data=new Map([['reports/2026-10-22/daily-1.md','existing daily']]);
 const bucket={list:async({prefix})=>({objects:[...data.keys()].filter(k=>k.startsWith(prefix)).map(key=>({key,uploaded:new Date(),size:data.get(key).length})),truncated:false}),put:async(key,value,options)=>{assert.equal(options.onlyIf.get('If-None-Match'),'*');if(data.has(key))return null;data.set(key,value);return {key};},get:async key=>data.has(key)?{body:data.get(key)}:null};
 const c=vm.createContext({Container:class{},getContainer(){throw Error('must not run container')},page:'',styles:'',client:'',TextEncoder,TextDecoder,Uint8Array,Headers,Request,Response,URL,crypto:{subtle:{timingSafeEqual}}});vm.runInContext(code,c);
 const env={UPLOAD_TOKEN:'upload-secret-fake',VIEW_TOKEN:'viewer-secret-fake',STATE:bucket};
 const call=(body={date:'2026-10-22',markdown:'# Grok\nA keyword'},token=env.UPLOAD_TOKEN,path='/api/upload',type='application/json')=>c.worker.fetch(new Request('https://radar.test'+path,{method:path.startsWith('/api/upload')?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':type},...(path.startsWith('/api/upload')?{body:typeof body==='string'?body:JSON.stringify(body)}:{})}),env);
 return{data,env,call};
}
test('upload token cannot read or run; view token cannot upload',async()=>{const s=setup();assert.equal((await s.call({},s.env.VIEW_TOKEN)).status,401);for(const path of ['/api/tracking','/api/reports','/api/report?date=2026-10-22&kind=daily&batch=1','/run?cmd=daily'])assert.equal((await s.call({},s.env.UPLOAD_TOKEN,path)).status,401);});
test('strict input validation and bounded body',async()=>{const s=setup();for(const body of [{date:'2026-02-30',markdown:'x'},{date:'../bad',markdown:'x'},{markdown:''},{markdown:'x',kind:'daily'},null,'{'])assert.equal((await s.call(body)).status,400);assert.equal((await s.call({markdown:'x'},s.env.UPLOAD_TOKEN,'/api/upload','text/plain')).status,415);assert.equal((await s.call({markdown:'中'.repeat(100000)})).status,413);assert.equal((await s.call({markdown:s.env.UPLOAD_TOKEN})).status,400);});
test('dry run saves nothing; missing or reused upload credentials fail closed',async()=>{const s=setup();assert.equal((await s.call(undefined,s.env.UPLOAD_TOKEN,'/api/upload?dry_run=1')).status,200);assert.equal(s.data.size,1);s.env.UPLOAD_TOKEN=s.env.VIEW_TOKEN;assert.equal((await s.call()).status,503);delete s.env.UPLOAD_TOKEN;assert.equal((await s.call()).status,503);});
test('concurrent uploads append unique Grok batches and preserve original reports',async()=>{const s=setup();const replies=await Promise.all(Array.from({length:8},(_,i)=>s.call({date:'2026-10-22',markdown:'keyword '+i})));const saved=await Promise.all(replies.map(async r=>{assert.equal(r.status,201);return r.json();}));assert.equal(new Set(saved.map(x=>x.batch)).size,8);assert.equal(s.data.get('reports/2026-10-22/daily-1.md'),'existing daily');assert.equal(s.data.size,9);const list=await(await s.call({},s.env.VIEW_TOKEN,'/api/reports')).json();assert.equal(list.reports.filter(r=>r.kind==='grok').length,8);const report=await s.call({},s.env.VIEW_TOKEN,saved[0].report_url);assert.equal(await report.text(),'keyword 0');});
