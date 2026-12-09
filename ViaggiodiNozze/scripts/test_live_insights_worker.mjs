import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {handleLiveInsights, insightIntervals} from '../cloudflare/houniai-worker/src/liveInsights.js';

const sqlite=new DatabaseSync(':memory:');
const db={
  prepare(sql) {
    return {
      sql, values:[],
      bind(...values) { this.values=values; return this; },
      async first(){return sqlite.prepare(this.sql).get(...this.values);},
      async run(){return sqlite.prepare(this.sql).run(...this.values);},
      async all(){return {results:sqlite.prepare(this.sql).all(...this.values)};},
    };
  },
  async batch(rows){return Promise.all(rows.map(row=>/^SELECT/.test(row.sql.trim())?row.all():row.run()));},
};
const base='https://casabr.github.io';
const env={ALLOWED_ORIGIN:base,RATE_LIMITS:{withSession:()=>db}};
const feeds=new Set(['trip-a','trip-b']);
const security={
  verifyFirebaseIdentity:async token => ({owner:'uid-owner', copilot:'uid-copilot',other:'uid-other'})[token],
  getServiceAccountToken:async()=> 'service',
  getFirestoreDocument:async (path, token)=>{
    let [type,trip]=path.split('/');
    if(type==='live_feeds'&&token==='service'&&feeds.has(trip))return {fields:{status:{stringValue:'active'}}};
    if(type==='trips'&&trip==='trip-a')return {fields:{ownerUid:{stringValue:'uid-owner'}}};
    if(type==='trips'&&trip==='trip-b')return {fields:{ownerUid:{stringValue:'uid-other'}}};
    return null;
  },
};
function call(action, input, {trip='trip-a',token,when='2026-12-09T12:15:00Z',origin=base,headers={}}={}) {
  return handleLiveInsights(new Request(`https://example.test/v1/live-insights/${trip}/${action}`,{method:'POST',
    headers:{Origin:origin,'Content-Type':'application/json','CF-Connecting-IP':'203.0.113.47',
      ...(token?{Authorization:'Bearer '+token}:{}),...headers},body:JSON.stringify(input)}),env,security,Date.parse(when));
}
const one='01'.repeat(16),two='02'.repeat(16);
const nz='Pacific/Auckland';
assert.equal((await call('summary',{timeZone:nz})).status,401);
assert.equal((await call('summary',{timeZone:nz},{token:'copilot'})).status,403);
assert.equal((await call('summary',{timeZone:nz},{token:'owner',trip:'trip-b'})).status,403);
assert.equal((await call('visit',{browser:one},{origin:'https://third-party.test'})).status,403);
assert.equal((await call('visit',{browser:'bad'})).status,400);
assert.equal((await call('visit',{browser:one},{trip:'missing'})).status,404);
assert.equal((await call('visit',{browser:one},{headers:{DNT:'1'}})).status,204);
assert.equal((await call('visit',{browser:one},{when:'2026-12-09T10:52:00Z'})).status,204); // 23:52 yesterday
assert.equal((await call('visit',{browser:one},{when:'2026-12-09T11:01:00Z'})).status,204); // 00:01 today
assert.equal((await call('visit',{browser:one},{when:'2026-12-09T11:11:00Z'})).status,204);
assert.equal((await call('visit',{browser:one})).status,204);
assert.equal((await call('visit',{browser:two})).status,204);
assert.equal((await call('visit',{browser:two},{trip:'trip-b'})).status,204);
const readable=await call('summary',{timeZone:nz},{token:'owner'});
assert.equal(readable.status,200);
const {days}=await readable.json();
assert.deepEqual(days.slice(0,2),[{date:'2026-12-10',visitors:2,openings:4,names:[]},{date:'2026-12-09',visitors:1,openings:1,names:[]}]);
assert.equal(days.length,7);
assert.ok(sqlite.prepare('SELECT visitor_hash FROM live_insight_quarters').all().every(x=>x.visitor_hash!==one&&x.visitor_hash!==two));
assert.equal(insightIntervals(Date.parse('2026-03-29T12:00:00Z'),'Europe/Rome')[0].to-insightIntervals(Date.parse('2026-03-29T12:00:00Z'),'Europe/Rome')[0].from,23*3600000);
assert.equal(insightIntervals(Date.parse('2026-12-09T12:00:00Z'),'Asia/Kathmandu')[0].from,Date.parse('2026-12-08T18:15:00Z'));

const consent='03'.repeat(16);
const never='04'.repeat(16);
assert.equal((await call('visit',{browser:one,name:'Falso'})).status,400);
assert.equal((await call('visit',{browser:one,nameToken:never})).status,204);
assert.equal((await call('name-consent',{enabled:true,name:'Nome prova',nameToken:consent},{headers:{DNT:'1'}})).status,403);
assert.equal((await call('name-consent',{enabled:true,name:'Nome prova',nameToken:consent})).status,200);
const summary = async (trip='trip-a',token='owner') => {
  const response=await call('summary',{timeZone:nz},{trip,token});
  assert.equal(response.status,200);
  return (await response.json()).days;
};
assert.deepEqual((await summary())[0].names, [],'Consent does not reveal prior openings');
await call('visit',{browser:one,nameToken:consent});
await call('visit',{browser:one,nameToken:consent},{trip:'trip-b'});
assert.deepEqual((await summary())[0].names, ['Nome prova']);
assert.deepEqual((await summary())[1].names, []);
assert.deepEqual((await summary('trip-b','other'))[0].names, [],'Token scoped to one trip');
assert.equal((await call('summary',{timeZone:nz},{token:'copilot'})).status,403);
const before=(await summary())[0];
assert.equal((await call('name-consent',{enabled:false,nameToken:consent},{headers:{DNT:'1'}})).status,204);
assert.deepEqual((await summary())[0],{...before,names:[]},'Revocation removes names but keeps aggregates');
await call('visit',{browser:one,nameToken:consent});
assert.deepEqual((await summary())[0].names, [],'Revoked token cannot create a named opening');
assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM live_insight_name_choices').get().n,0);
console.log('PASS owner-only, cross-trip isolation, revocation, no names/identity, two unique browsers across four openings, local midnight and DST, voluntary names only on later visits, revocation');
