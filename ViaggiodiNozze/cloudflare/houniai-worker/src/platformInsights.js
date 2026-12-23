import { insightIntervals } from './liveInsights.js';

// Separate capability: a global administrator is not automatically the platform
// insights owner. Only an explicitly marked, verified Google account can read.
// This flag is in system_admins, which ordinary Firestore clients cannot write.
const ownsInsights = (account, admin) => Boolean(account?.localId && account.emailVerified === true &&
  account.providerUserInfo?.some(p => p.providerId === 'google.com') &&
  admin?.fields?.role?.stringValue === 'admin' && admin.fields.platformInsightsOwner?.booleanValue === true);

export async function platformInsightsSummary(request, env, security, now = Date.now()) {
  const origin = request.headers.get('Origin');
  const headers = { 'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN, 'Access-Control-Allow-Headers':'Content-Type, Authorization',
    'Access-Control-Allow-Methods':'POST, OPTIONS', 'Cache-Control':'no-store', 'Vary':'Origin' };
  const err = status => Response.json({ error:'Insights non disponibili.' }, { status, headers });
  if (!env.ALLOWED_ORIGIN || origin !== env.ALLOWED_ORIGIN) return err(403);
  if (new URL(request.url).pathname !== '/v1/platform-insights/summary') return err(404);
  if (request.method === 'OPTIONS') return new Response(null,{status:204,headers});
  if (request.method !== 'POST') return err(405);
  const token = /^Bearer ([\w.\-]{1,8192})$/.exec(request.headers.get('Authorization') || '')?.[1];
  if (!token) return err(401);
  try {
    const account = await security.lookupFirebaseAccount(token, env);
    if (!account?.localId) return err(401);
    if (account.emailVerified !== true || !account.providerUserInfo?.some(p => p.providerId === 'google.com')) return err(403);
    const admin = await security.getFirestoreDocument('system_admins/'+encodeURIComponent(account.localId),token,env);
    if (!ownsInsights(account,admin)) return err(403);
    if (!env.RATE_LIMITS) return err(503);
    if (Number(request.headers.get('Content-Length') || 0) > 256) return err(400);
    const raw=await request.text(); if(raw.length>256)return err(400);
    let input; try{input=JSON.parse(raw);}catch{return err(400);}
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length!==1) return err(400);
    let intervals; try {intervals=insightIntervals(now,input.timeZone);}catch{return err(400);}
    const db=env.RATE_LIMITS.withSession('first-primary');
    // Existing telemetry only. No raw identifiers, names, IP or GPS leave D1.
    const has = async name=>Boolean(await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?1").bind(name).first());
    const [liveAvailable,signupAvailable]=await Promise.all([has('live_insight_quarters'),has('push_dispatches')]);
    const rangeStart=intervals.at(-1).from, rangeEnd=intervals[0].to;
    const days=intervals.map(d=>({date:d.date,openings:null,browserTripPairs:null,observedRegistrations:null}));
    let live=null;
    if(liveAvailable){
      const bindings=intervals.flatMap(d=>[d.date,d.from,d.to]);
      const values=intervals.map(()=>'(?,?,?)').join(',');
      const cte=`WITH days(day,begin_ms,end_ms) AS (VALUES ${values}), daily AS (
        SELECT days.day, l.trip_id, l.visitor_hash, SUM(l.openings) AS n
        FROM days JOIN live_insight_quarters l ON l.quarter>=days.begin_ms AND l.quarter<days.end_ms
        GROUP BY days.day,l.trip_id,l.visitor_hash)`;
      const [summary,trend]=await Promise.all([
        db.prepare(`${cte}, pairs AS (SELECT trip_id,visitor_hash,COUNT(*) AS day_count,SUM(n) AS opens FROM daily GROUP BY trip_id,visitor_hash)
          SELECT COUNT(*) AS pairs, COALESCE(SUM(CASE WHEN day_count>1 THEN 1 ELSE 0 END),0) AS returning_pairs, COALESCE(SUM(opens),0) AS openings FROM pairs`).bind(...bindings).first(),
        db.prepare(`${cte} SELECT day, COUNT(*) AS pairs, COALESCE(SUM(n),0) AS openings FROM daily GROUP BY day`).bind(...bindings).all()
      ]);
      live={openings:Number(summary?.openings||0),browserTripPairs:Number(summary?.pairs||0),returningPairs:Number(summary?.returning_pairs||0)};
      for(const day of days){const row=trend.results.find(r=>r.day===day.date);day.openings=Number(row?.openings||0);day.browserTripPairs=Number(row?.pairs||0);}
    }
    let observedRegistrations=null;
    if(signupAvailable){
      // Already deduplicated and verified by the registration endpoint, but
      // historical or offline registrations may be missing. Do not call this Auth total.
      const query="SELECT COUNT(*) AS n FROM push_dispatches WHERE trip_id='@signup' AND dispatch_key GLOB 'signup:*' AND length(dispatch_key)=71 AND created_at>=?1 AND created_at<?2";
      const all=await db.prepare(query).bind(rangeStart,rangeEnd).first();
      observedRegistrations=Number(all?.n||0);
      for(let i=0;i<intervals.length;i++){const row=await db.prepare(query).bind(intervals[i].from,intervals[i].to).first();days[i].observedRegistrations=Number(row?.n||0);}
    }
    const app = security.getPlatformCounts ? await security.getPlatformCounts(token,env,rangeStart) : null;
    return Response.json({ days, live, observedRegistrations, app, geographyAvailable:false }, {headers});
  }catch(e){return err(e?.status===401||e?.status===403?e.status:503);}
}
