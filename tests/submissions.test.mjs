import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync,readdirSync } from 'node:fs';
import { resolve,dirname } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
const root=resolve(import.meta.dirname,'..');
function fixture(){
  const sql=new DatabaseSync(':memory:');
  for(const file of readdirSync(root+'/drizzle').filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(root+'/drizzle/'+file,'utf8'));
  let admin=false,sheetFails=false,dbFails=false,sheetCalls=0;
  const jobs=[],cache=new Map();
  const env={PORTAL_SHEET_WEBHOOK_URL:'https://sheet.invalid',PORTAL_SHEET_SECRET:'test',DB:{
    prepare(query){let args=[];const s={bind(...a){args=a;return s;},async first(){return sql.prepare(query).get(...args)||null;},async all(){return {results:sql.prepare(query).all(...args)};},exec(){if(dbFails&&query.includes('INSERT INTO submissions'))throw Error('database unavailable');const r=sql.prepare(query).run(...args);return {meta:{changes:Number(r.changes)}};},async run(){return s.exec();}};return s;},
    async batch(items){sql.exec('BEGIN');try{const out=items.map(x=>x.exec());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}
  }};
  function load(file){file=resolve(root,file);if(cache.has(file))return cache.get(file);const exports={};cache.set(file,exports);const code=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
    const require=p=>p==='cloudflare:workers'?{env,waitUntil:p=>jobs.push(p)}:p==='@/lib/admin'?{isAdmin:()=>admin}:load(p.startsWith('@/')?p.slice(2)+'.ts':resolve(dirname(file),p+'.ts'));
    vm.runInNewContext(code,{exports,require,Response,Request,AbortSignal,crypto,URL,console:{error(){}},fetch:async()=>{sheetCalls++;if(sheetFails)throw Error('offline');return Response.json({ok:true});}});return exports;
  }
  const routes=load('app/api/submissions/route.ts'),settings=load('app/api/settings/route.ts'),sync=load('lib/sheet-sync.ts');
  const body={member:'Drew',sport:'NFL',odds:-110,season:'2026 Season',week:1,details:{team:'Saints',opponent:'Raiders',market:'Spread',line:'-2.5',eventDate:'2026-09-27'}};
  const call=(method,b,route=routes)=>route[method](new Request('https://portal.invalid/api/submissions',{method,headers:{origin:'https://portal.invalid'},...(method==='GET'?{}:{body:JSON.stringify(b)})}));
  return {sql,body,call,settings,sync,admin(v=true){admin=v;},failSheet(v=true){sheetFails=v;},failDb(){dbFails=true;},calls:()=>sheetCalls,async flush(){for(const p of jobs.splice(0))await p;}};
}
test('a failed sheet cannot prevent durable portal saves; retry recovers',async()=>{const f=fixture();f.failSheet();const r=await f.call('POST',f.body);assert.equal(r.status,201);await f.flush();assert.equal(f.sql.prepare('SELECT count(*) n FROM submissions').get().n,1);assert.equal(f.sql.prepare('SELECT attempts FROM sheet_outbox').get().attempts,1);f.failSheet(false);await f.sync.drainSync(true);assert.equal(f.sql.prepare('SELECT count(*) n FROM sheet_outbox').get().n,0);});
test('repeat submission is idempotent and weekly duplicate stays blocked',async()=>{const f=fixture();assert.equal((await f.call('POST',f.body)).status,201);await f.flush();assert.equal((await f.call('POST',f.body)).status,200);assert.equal((await f.call('POST',{...f.body,odds:-150})).status,409);assert.equal(f.sql.prepare('SELECT count(*) n FROM submissions').get().n,1);});
test('member edits are audited; stale edits cannot overwrite new changes',async()=>{const f=fixture();const pick=await (await f.call('POST',f.body)).json();await f.flush();const edit={...f.body,id:pick.id,revision:0,confirmOwnPick:true,odds:-120};assert.equal((await f.call('PUT',edit)).status,200);await f.flush();assert.equal((await f.call('PUT',edit)).status,409);assert.equal(f.sql.prepare('SELECT odds FROM submissions').get().odds,-120);assert.equal(f.sql.prepare('SELECT count(*) n FROM pick_changes').get().n,2);});
test('unconfirmed members cannot edit; public grading and archived edits are denied',async()=>{const f=fixture();const pick=await (await f.call('POST',f.body)).json();await f.flush();assert.equal((await f.call('PUT',{...f.body,id:pick.id,revision:0})).status,403);assert.equal((await f.call('PATCH',{id:pick.id,revision:0,status:'Hit'})).status,403);f.sql.exec('UPDATE portal_settings SET active_week=2');assert.equal((await f.call('PUT',{...f.body,id:pick.id,revision:0,confirmOwnPick:true})).status,403);});
test('admin can grade archived picks with evidence without moving active week',async()=>{const f=fixture();const pick=await (await f.call('POST',f.body)).json();await f.flush();f.sql.exec('UPDATE portal_settings SET active_week=2');f.admin();assert.equal((await f.call('PATCH',{id:pick.id,revision:0,status:'Miss',result:'Raiders 35–27 Saints',reason:'Did not cover',source:'https://example.com/result'})).status,200);await f.flush();assert.equal(f.sql.prepare('SELECT active_week FROM portal_settings').get().active_week,2);assert.match(f.sql.prepare('SELECT evidence FROM submissions').get().evidence,/35/);});
test('pending picks block rollover; reviewed week advances exactly once',async()=>{const f=fixture();const pick=await (await f.call('POST',f.body)).json();await f.flush();f.admin();const b={action:'finalizeAndAdvance',season:'2026 Season',week:1,reviewedMissing:true,reviewedTicket:true,reviewVersion:0,reviewCount:1};assert.equal((await f.call('PATCH',b,f.settings)).status,400);await f.call('PATCH',{id:pick.id,revision:0,status:'Void',reason:'Event cancelled'});await f.flush();assert.equal((await f.call('PATCH',{...b,reviewVersion:1},f.settings)).status,200);assert.equal((await f.call('PATCH',{...b,reviewVersion:1},f.settings)).status,409);assert.equal(f.sql.prepare('SELECT active_week FROM portal_settings').get().active_week,2);assert.equal(f.sql.prepare('SELECT count(*) n FROM submissions').get().n,1);});
test('database failure rolls back pick, audit, and outbox',async()=>{const f=fixture();f.failDb();assert.equal((await f.call('POST',f.body)).status,503);assert.equal(f.sql.prepare('SELECT count(*) n FROM sheet_outbox').get().n,0);assert.equal(f.calls(),0);});
test('stale week does not file a submission into a different week',async()=>{const f=fixture();assert.equal((await f.call('POST',{...f.body,week:0})).status,409);assert.equal(f.calls(),0);});
test('removal preserves audit and permits a replacement',async()=>{const f=fixture();const p=await (await f.call('POST',f.body)).json();await f.flush();f.admin();assert.equal((await f.call('DELETE',{id:p.id,revision:0,reason:'Wrong pick'})).status,200);await f.flush();assert.equal((await f.call('POST',f.body)).status,201);await f.flush();assert.equal(f.sql.prepare("SELECT count(*) n FROM pick_changes WHERE action='remove'").get().n,1);});
test('members can replace a lost pick this week; the original stays in the history',async()=>{const f=fixture();const p=await (await f.call('POST',f.body)).json();await f.flush();f.admin();assert.equal((await f.call('PATCH',{id:p.id,revision:0,status:'Miss',reason:'Did not cover'})).status,200);await f.flush();f.admin(false);
  const replacement={...f.body,id:p.id,revision:1,confirmOwnPick:true,odds:150,details:{team:'Bears',opponent:'Packers',market:'Moneyline',eventDate:'2026-09-28'}};
  assert.equal((await f.call('PUT',{...replacement,confirmOwnPick:false})).status,403);
  const r=await f.call('PUT',replacement);assert.equal(r.status,200);await f.flush();
  const row=f.sql.prepare('SELECT status,selection,odds,evidence,revision FROM submissions').get();
  assert.deepEqual({...row},{status:'Pending',selection:'Bears ML vs Packers',odds:150,evidence:'{}',revision:2});
  const change=f.sql.prepare("SELECT action,actor,reason,before_json FROM pick_changes WHERE action='replace'").get();
  assert.equal(change.actor,'Drew (honor system)');assert.match(change.reason,/Replaced Saints -2\.5 vs Raiders \(-110\) after it lost/);
  const before=JSON.parse(change.before_json);assert.equal(before.status,'Miss');assert.equal(before.selection,'Saints -2.5 vs Raiders');
  assert.equal(f.sql.prepare('SELECT count(*) n FROM submissions').get().n,1);});
test('members cannot replace winning picks or lost picks from past weeks',async()=>{const f=fixture();const p=await (await f.call('POST',f.body)).json();await f.flush();f.admin();await f.call('PATCH',{id:p.id,revision:0,status:'Hit',reason:'Covered'});await f.flush();f.admin(false);
  const replacement={...f.body,id:p.id,revision:1,confirmOwnPick:true,odds:150,details:{team:'Bears',opponent:'Packers',market:'Moneyline',eventDate:'2026-09-28'}};
  assert.equal((await f.call('PUT',replacement)).status,403);
  f.admin();await f.call('PATCH',{id:p.id,revision:1,status:'Miss',reason:'Regraded'});await f.flush();f.admin(false);f.sql.exec('UPDATE portal_settings SET active_week=2');
  assert.equal((await f.call('PUT',{...replacement,revision:2})).status,403);
  assert.equal(f.sql.prepare('SELECT status FROM submissions').get().status,'Miss');assert.equal(f.sql.prepare("SELECT count(*) n FROM pick_changes WHERE action='replace'").get().n,0);});
test('members cannot take the other side of another member\'s pick',async()=>{const f=fixture();
  const game={opponent:'New York Giants',eventDate:'2026-09-27'};
  assert.equal((await f.call('POST',{...f.body,member:'Brooks',details:{...game,team:'New Orleans Saints',market:'Moneyline'}})).status,201);await f.flush();
  for(const [member,details] of [['Shan',{team:'Giants',opponent:'Saints',market:'Spread',line:'+1.5',eventDate:'2026-09-27'}],['Kith',{team:'New York Giants',opponent:'New Orleans Saints',market:'Moneyline',eventDate:'2026-09-27'}]]){
    const r=await f.call('POST',{...f.body,member,details});assert.equal(r.status,409,member);assert.match((await r.json()).error,/other side of Brooks's pick \(New Orleans Saints ML vs New York Giants\)/);}
  // Same side, another game, or another week's date is fine.
  assert.equal((await f.call('POST',{...f.body,member:'Nav',details:{...game,team:'New Orleans Saints',market:'Spread',line:'-1.5'}})).status,201);await f.flush();
  assert.equal((await f.call('POST',{...f.body,member:'Fab',details:{team:'New York Giants',opponent:'Dallas Cowboys',market:'Moneyline',eventDate:'2026-09-27'}})).status,201);await f.flush();
  // Editing into the other side is blocked too; the commissioner can still record it.
  const jp=await (await f.call('POST',{...f.body,member:'Jp',details:{team:'Bears',opponent:'Packers',market:'Moneyline',eventDate:'2026-09-27'}})).json();await f.flush();
  assert.equal((await f.call('PUT',{...f.body,member:'Jp',id:jp.id,revision:0,confirmOwnPick:true,details:{team:'Giants',opponent:'Saints',market:'Moneyline',eventDate:'2026-09-27'}})).status,409);
  f.admin();assert.equal((await f.call('POST',{...f.body,member:'Shan',details:{team:'Giants',opponent:'Saints',market:'Spread',line:'+1.5',eventDate:'2026-09-27'}})).status,201);});
test('over and under on the same total or prop are contradictory',async()=>{const f=fixture();
  const total={team:'Raiders',opponent:'Saints',market:'Game total',line:'43.5',eventDate:'2026-09-27'};
  assert.equal((await f.call('POST',{...f.body,member:'Brooks',details:{...total,description:'Over'}})).status,201);await f.flush();
  assert.equal((await f.call('POST',{...f.body,member:'Shan',details:{...total,team:'Saints',opponent:'Raiders',description:'Under'}})).status,409);
  const prop={team:'Josh Allen',opponent:'Dolphins',market:'Player prop',line:'1.5',eventDate:'2026-09-27'};
  assert.equal((await f.call('POST',{...f.body,member:'Kith',details:{...prop,description:'Over passing touchdowns'}})).status,201);await f.flush();
  assert.equal((await f.call('POST',{...f.body,member:'Nav',details:{...prop,description:'Under passing touchdowns'}})).status,409);
  assert.equal((await f.call('POST',{...f.body,member:'Nav',details:{...prop,line:'225.5',description:'Under passing yards'}})).status,201);});
test('admins see the Odds API balance and weekly caps; members do not',async()=>{const f=fixture();
  f.sql.exec("INSERT INTO odds_usage (week_start,credits,remaining) VALUES ('2026-01-05',12,321)");
  const member=await (await f.call('GET')).json();assert.equal(member.credits,undefined);
  f.admin();const admin=await (await f.call('GET')).json();
  assert.equal(admin.credits.remaining,321);assert.equal(admin.credits.linesCap,65);assert.equal(admin.credits.scoresCap,40);
  assert.equal(typeof admin.credits.linesWeek,'number');assert.equal(typeof admin.credits.scoresWeek,'number');});
test('a pick keeps a valid Eastern start time and drops a malformed one',async()=>{const f=fixture();
  const p=await (await f.call('POST',{...f.body,details:{...f.body.details,startTime:'19:30'}})).json();await f.flush();
  assert.equal(JSON.parse(f.sql.prepare('SELECT details FROM submissions').get().details).startTime,'19:30');
  assert.equal((await f.call('PUT',{...f.body,id:p.id,revision:0,confirmOwnPick:true,details:{...f.body.details,startTime:'7:30 PM'}})).status,200);
  assert.equal(JSON.parse(f.sql.prepare('SELECT details FROM submissions').get().details).startTime,undefined);
});
test('a feed pick sent without a start time takes it from the cached feed',async()=>{const f=fixture();
  f.sql.prepare("INSERT INTO odds_cache (sport_key,payload,fetched_at,attempt_at) VALUES ('americanfootball_nfl',?,1,1)").run(JSON.stringify([{id:'e1',commence:'2026-09-28T00:20:00Z',home:'Raiders',away:'Saints',h2h:[],spreads:[],totals:[]}]));
  assert.equal((await f.call('POST',{...f.body,details:{...f.body.details,feedAt:'2026-09-25T12:00:00.000Z'}})).status,201);
  assert.equal(JSON.parse(f.sql.prepare('SELECT details FROM submissions').get().details).startTime,'20:20');
});
test('admins see each recorded week\'s base payer; members do not',async()=>{const f=fixture();
  f.sql.exec(readFileSync(resolve(import.meta.dirname,'../corrections/2026-12-16-base-dues-weeks-12-15.sql'),'utf8'));
  f.sql.exec(readFileSync(resolve(import.meta.dirname,'../corrections/2026-12-16-base-dues-weeks-12-15.sql'),'utf8'));
  assert.equal(f.sql.prepare('SELECT count(*) n FROM base_dues').get().n,4);
  assert.equal((await (await f.call('GET')).json()).basePayers,undefined);
  f.admin();const b=(await (await f.call('GET')).json()).basePayers;
  assert.deepEqual(b.map(x=>`${x.week}:${x.member}`),['12:Griff','13:Jp','14:Seed','15:Jp']);
  f.sql.exec(readFileSync(resolve(import.meta.dirname,'../corrections/2026-12-16-week-12-base-settled.sql'),'utf8'));
  const after=(await (await f.call('GET')).json()).basePayers;
  assert.equal(after.find(x=>x.week===12).settledNote,'Someone else handled the bet that week');assert.equal(after.find(x=>x.week===13).settledNote,undefined);
});
