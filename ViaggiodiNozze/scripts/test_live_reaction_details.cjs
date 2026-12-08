const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const out = {};
const file = fs.readFileSync(path.resolve(__dirname,'../src/utils/liveReactionDetails.ts'),'utf8');
new Function('exports',ts.transpileModule(file,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(out);
const read = out.readLiveReactionNames;
const checkSession = ()=>{};
const author = {name:'Nome di prova',source:'declared'};
const response = (body,status=200) => ({ok:status<300,status,json:async()=>body});
const stall = () => new Promise(()=>{});
(async () => {
  const calls=[];
  const one=await read({fetchAuthorized:async()=>{calls.push('server');return response({names:[author]});},
    readLegacy:async()=>{calls.push('legacy');return {names:[],truncated:false};},checkSession,expectedCount:1});
  assert.deepEqual(one,{names:[author],truncated:false});
  assert.deepEqual(calls,['server']);
  for (const status of [401,403,429]) {
    await assert.rejects(read({fetchAuthorized:async()=>response({error:'Rifiutato'},status),
      readLegacy:async()=>{calls.push('unexpected desk');return {names:[author],truncated:false};},checkSession,expectedCount:1}),/Rifiutato/);
  }
  assert.deepEqual(calls,['server']);
  const fallback = await read({fetchAuthorized:async()=>response({},404),
    readLegacy:async()=>({names:[author],truncated:false}),checkSession,expectedCount:1});
  assert.deepEqual(fallback,{names:[author],truncated:false});
  const partial=await read({fetchAuthorized:async()=>response({names:[author]}),
    readLegacy:stall,checkSession,expectedCount:2,timeoutMs:30});
  assert.deepEqual(partial,{names:[author],truncated:true});
  await assert.rejects(read({fetchAuthorized:stall,checkSession:()=>{throw new Error('Non caricato')},expectedCount:1,timeoutMs:30}),/non ha risposto in tempo/);
  const c=new AbortController();
  const waiting=read({fetchAuthorized:stall,checkSession,expectedCount:1,signal:c.signal});
  c.abort();
  await assert.rejects(waiting,/Richiesta chiusa/);
  await assert.rejects(read({fetchAuthorized:async()=>response({names:[author]}),
    checkSession:()=>{throw new Error('Sessione cambiata')},expectedCount:1}),/Sessione cambiata/);
  const empty=await read({fetchAuthorized:async()=>response({names:[]}),checkSession,expectedCount:2});
  assert.deepEqual(empty,{names:[],truncated:true});
  console.log('PASS details: one authorized request, explicit refusal, legacy, bounded wait, cancellation and session guard.');
})().catch(err=>{console.error(err);process.exitCode=1;});
