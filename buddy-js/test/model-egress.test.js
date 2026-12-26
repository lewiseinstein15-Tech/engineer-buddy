import { test } from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import { Writable, PassThrough } from 'node:stream';
import { createModelEgress } from '../src/workers/model-egress.js';
function privateSocket() { const d=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-egress-'));fs.chmodSync(d,0o700);return path.join(d,'s'); }
function call(socket, {url='/v1/chat/completions',method='POST',body='{}',headers={}}={}) {return new Promise((resolve,reject)=>{const req=http.request({socketPath:socket,path:url,method,headers:{'content-type':'application/json',...headers}},res=>{let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode,text}));});req.on('error',reject);req.end(body);});}
function fakeHttps(capture, status=200) {return (url, options, cb)=> {const chunks=[]; const w=new Writable({write(c,e,done){chunks.push(c);done();},final(done){ capture.push({url:String(url),options,body:JSON.parse(Buffer.concat(chunks))});const r=new PassThrough();r.statusCode=status;r.headers={'content-type':'application/json','set-cookie':'private'};cb(r);r.end(status===200 ? '{"choices":[]}' : 'redirect body');done();}});return w;};}
const POSIX_ONLY = process.platform === 'win32' ? 'model egress requires POSIX socket permissions' : false;
test('model egress forwards only approved endpoint and model with host-held credential', {skip:POSIX_ONLY}, async()=>{
 const capture=[], sock=privateSocket(); const proxy=await createModelEgress({socketPath:sock,baseUrl:'https://models.example/api/v1',apiKey:'TOP_SECRET_CANARY',model:'example-model',maxRequests:5,request:fakeHttps(capture)});
 try {
  assert.equal((await call(sock,{url:'/v1/models'})).status,403);
  assert.equal((await call(sock,{body:JSON.stringify({model:'other',messages:[]})})).status,403);
  assert.equal((await call(sock,{body:JSON.stringify({model:'example-model',messages:[],max_tokens:2049})})).status,400);
  const out=await call(sock,{headers:{authorization:'Bearer attacker'},body:JSON.stringify({model:'example-model',messages:[{role:'user',content:'hello'}]})});
  assert.equal(out.status,200);assert.equal(out.text,'{"choices":[]}');assert.equal(out.text.includes('TOP_SECRET_CANARY'),false);
  assert.equal(capture[0].url,'https://models.example/api/v1/chat/completions'); assert.equal(capture[0].options.headers.authorization,'Bearer TOP_SECRET_CANARY'); assert.equal(capture[0].body.max_tokens,2048);
  assert.equal(proxy.requestCount,3);
 } finally {await proxy.close();} assert.equal(fs.existsSync(sock),false);
});
test('request budget and redirects fail closed',{skip:POSIX_ONLY},async()=>{
 const capture=[], sock=privateSocket();const proxy=await createModelEgress({socketPath:sock,baseUrl:'https://models.example/v1',apiKey:'key',model:'m',maxRequests:1,request:fakeHttps(capture,302)});
 try {assert.equal((await call(sock,{body:JSON.stringify({model:'m',messages:[]})})).status,502);assert.equal((await call(sock,{body:JSON.stringify({model:'m',messages:[]})})).status,429);assert.equal(capture.length,1);}finally{await proxy.close();}
});
test('requires HTTPS and a private socket directory',async()=>{
 await assert.rejects(createModelEgress({socketPath:privateSocket(),baseUrl:'http://models.example/v1',apiKey:'key',model:'m'}),/HTTPS/);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'buddy-public-'));fs.chmodSync(dir,0o755);
 await assert.rejects(createModelEgress({socketPath:path.join(dir,'s'),baseUrl:'https://models.example/v1',apiKey:'key',model:'m'}),/private/);
});
