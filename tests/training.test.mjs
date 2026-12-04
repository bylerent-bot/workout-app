import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
const source=readFileSync(new URL('../app.js',import.meta.url),'utf8');
function app(seed={},fetcher=async()=>({ok:true,status:200,json:async()=>({})})){
 const data=new Map(Object.entries(seed).map(([k,v])=>[k,typeof v==='string'?v:JSON.stringify(v)]));
 const elements=new Map();
 const timers=[];
 const el=id=>{if(!elements.has(id))elements.set(id,{id,value:'',innerHTML:'',textContent:'',style:{},classList:{add(){},remove(){}},focus(){}});return elements.get(id)};
 const ctx=vm.createContext({AbortController,console,Date,Math,Map,Set,URL,Promise,JSON,Number,String,Object,Array,parseInt,parseFloat,Blob,
  localStorage:{getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k)},
  document:{getElementById:el,addEventListener(){},body:{dataset:{},classList:{add(){},remove(){}}}},
  location:{hash:'',pathname:'/',hostname:'localhost'},history:{replaceState(){}},navigator:{onLine:true},window:{scrollTo(){}},
  addEventListener(){},setTimeout(fn,ms){timers.push({fn,ms});return timers.length},clearTimeout(id){if(timers[id-1])timers[id-1].cleared=true},setInterval(){return 1},clearInterval(){},
  fetch:fetcher,alert(){},confirm:()=>true,prompt:()=>null});
 vm.runInContext(source,ctx);
 const run=code=>vm.runInContext(code,ctx);
 return{run,el,data,timers};
}
const block={id:'squat',name:'Hack squat',type:'sets',sets:2,targetReps:8,targetWeight:null,rest:120};
const workout={id:'test-a',title:'Legs',place:'Test gym',time:'45 min',blocks:[block]};
function setup(a){a.run(`ALLSESS=${JSON.stringify([workout])};S=ALLSESS[0];ensureSession();startWorkout()`)}

test('existing log survives upgrade and unfinished workout does not rotate at midnight',()=>{
 const a=app({wlog:{'test-a':{revealed:true,revealedAt:'2026-01-01',completed:false,blocks:{squat:{sets:[{w:'100',r:'8',done:true}],skipped:false}}}},offer:{d:'2026-01-01',sid:'test-a'}});
 setup(a);assert.equal(a.run('pickDailySession().id'),'test-a');assert.equal(a.run('log[S.id].revealedAt'),'2026-01-01');
});
test('first start is one action and does not reset an existing start time',()=>{
 const a=app();setup(a);const first=a.run('log[S.id].revealedAt');a.run('startWorkout()');assert.equal(a.run('log[S.id].revealedAt'),first);assert.match(a.el('app').innerHTML,/Set 1 weight/);
});
test('set edits survive reload and are isolated by session and unit',()=>{
 const a=app();setup(a);a.run("draft({id:'w_squat_0',value:'135'})");
 const b=app(Object.fromEntries(a.data));setup(b);assert.equal(b.run("draftValue('w_squat_0','')"),'135');
 b.run("localStorage.setItem('unit','kg')");assert.equal(b.run("draftValue('w_squat_0','')"),'');
 b.run("S={...S,id:'other'};localStorage.setItem('unit','lb')");assert.equal(b.run("draftValue('w_squat_0','')"),'');
});
test('logging saves locally, queues immediately, clears draft and respects rest',()=>{
 const a=app();setup(a);a.el('w_squat_0').value='135';a.el('r_squat_0').value='8';a.run("draft({id:'w_squat_0',value:'135'});logSet('squat',0)");
 assert.equal(a.run('log[S.id].blocks.squat.sets[0].w'),'135');assert.equal(a.run('outbox().length'),1);assert.equal(a.run('tTotal'),120);assert.equal(a.run("draftValue('w_squat_0','missing')"),'missing');
 assert.match(a.run('syncLabel()'),/Saved on this device/);
});
test('notes survive rating rerender and reload',()=>{
 const a=app();setup(a);a.run("saveNotes('Keep this note');pick('rpe',7)");assert.match(a.el('app').innerHTML,/Keep this note/);
 const b=app(Object.fromEntries(a.data));setup(b);assert.equal(b.run('log[S.id].notes'),'Keep this note');assert.equal(b.run('log[S.id].rpe'),7);
});
test('invalid reps or weight never become logged sets',()=>{
 for(const [w,r] of [['-2','8'],['30','-1'],['30','2.5'],['abc','8'],['30','0']]){
  const a=app();setup(a);a.el('w_squat_0').value=w;a.el('r_squat_0').value=r;a.run("logSet('squat',0)");assert.equal(a.run('log[S.id].blocks.squat.sets.length'),0);
 }
});
test('unit conversion changes display without changing stored weight',()=>{
 const a=app();setup(a);a.run("log[S.id].blocks.squat.sets=[{w:'100',u:'lb',r:'8',done:true}];localStorage.setItem('unit','kg');render()");
 assert.match(a.el('app').innerHTML,/value="45.36"/);assert.equal(a.run('log[S.id].blocks.squat.sets[0].w'),'100');
});
test('queued data is not falsely shown as synced and survives failed network',async()=>{
 const a=app({synccfg:'https://example.invalid|test'},async()=>{throw new Error('offline')});setup(a);a.run("log[S.id].blocks.squat.sets[0]={w:'100',r:'8',done:true};saveNotes('Pending')");assert.match(a.run('syncLabel()'),/sync pending/);
 await a.run('flushOutbox()');assert.equal(a.run('outbox().length'),1);assert.equal(a.run('log[S.id].synced'),false);
});
test('successful partial save marks synced only after server acknowledgement',async()=>{
 const a=app({synccfg:'https://example.invalid|test'});setup(a);a.run("log[S.id].blocks.squat.sets[0]={w:'100',r:'8',done:true};saveNotes('Ready')");assert.match(a.run('syncLabel()'),/pending/);
 await a.run('flushOutbox()');assert.equal(a.run('outbox().length'),0);assert.equal(a.run('syncLabel()'),'Synced');
});
test('new snapshot created while request is in flight survives first acknowledgement',async()=>{
 const responses=[];const a=app({synccfg:'https://example.invalid|test'},()=>new Promise(resolve=>responses.push(resolve)));setup(a);
 a.run("log[S.id].blocks.squat.sets[0]={w:'100',r:'8',done:true};saveNotes('First')");const flush=a.run('flushOutbox()');a.run("saveNotes('Second')");responses[0]({ok:true,status:200});
 for(let n=0;n<8;n++)await Promise.resolve();
 assert.equal(a.run('log[S.id].synced'),false);assert.equal(a.run("outbox()[0].body.log.notes"),'Second');
 if(responses[1])responses[1]({ok:true,status:200});await flush;assert.equal(a.run('syncLabel()'),'Synced');
});
test('rejected saves stay visible as needing attention',async()=>{
 const a=app({synccfg:'https://example.invalid|test'},async()=>({ok:false,status:400}));setup(a);a.run("log[S.id].blocks.squat.sets[0]={w:'100',r:'8',done:true};saveNotes('Keep locally')");await a.run('flushOutbox()');
 assert.match(a.run('syncLabel()'),/needs attention/);assert.equal(a.run('log[S.id].notes'),'Keep locally');
});
test('history uses archived definitions and keeps reps with weights',()=>{
 const prior={...workout,id:'older'};
 const a=app({sessionArchive:{older:prior},wlog:{older:{completed:true,completedAt:'2026-10-01',blocks:{squat:{sets:[{w:'120',r:'10',u:'lb',done:true}]}}}}});setup(a);
 assert.equal(a.run('lastExercise(S.blocks[0]).sid'),'older');a.run('render()');assert.match(a.el('app').innerHTML,/120 lb × 10/);
});
test('finish queues final snapshot and reopening queues correction',async()=>{
 const a=app();setup(a);a.el('w_squat_0').value='120';a.el('r_squat_0').value='8';a.run("logSet('squat',0)");a.el('notes').value='Done';await a.run('finish(true)');
 assert.equal(a.run('log[S.id].completed'),true);assert.equal(a.run("outbox().find(x=>x.id==='s:test-a').body.log.completed"),true);
 a.run('unfinish()');assert.equal(a.run("outbox().find(x=>x.id==='s:test-a').body.log.completed"),false);
});
test('explicit plan selection preserves previous unfinished work',()=>{
 const a=app();setup(a);a.run("saveNotes('First session');ALLSESS.push({...S,id:'test-b'});chooseSession('test-b')");
 assert.equal(a.run('S.id'),'test-b');assert.equal(a.run("log['test-a'].notes"),'First session');
});
test('all published workout types render without a crash',()=>{
 const sessions=JSON.parse(readFileSync(new URL('../data/sessions.json',import.meta.url),'utf8')).sessions;
 const a=app();a.run(`ALLSESS=${JSON.stringify(sessions)}`);
 for(const s of sessions){a.run(`S=ALLSESS.find(x=>x.id===${JSON.stringify(s.id)});ensureSession();log[S.id].revealed=true;render()`);assert.ok(a.el('app').innerHTML.length>100)}
});

test('friend standings render server data and escape user content',async()=>{
 const a=app({synccfg:'https://example.invalid|test'},async url=>({ok:true,json:async()=>url.endsWith('/me')?{pid:'test',name:'Tester'}:url.includes('/scoreboard')?{board:[{pid:'test',name:'<img onerror=bad>',week:10,today:2},{pid:'friend',name:'Friend',week:12,today:3}]}:[]}));
 a.run("view='rivalry'");await a.run('renderRivalry()');assert.match(a.el('app').innerHTML,/<h1>Friends<\/h1>/);assert.match(a.el('app').innerHTML,/&lt;img onerror=bad&gt;/);assert.doesNotMatch(a.el('app').innerHTML,/<img onerror=bad>/);
});
test('late friend response cannot replace another tab',async()=>{
 const pending=[];const a=app({synccfg:'https://example.invalid|test',me:{pid:'test',profile:{onboarded:true}}},url=>new Promise(resolve=>pending.push(()=>resolve({ok:true,json:async()=>url.endsWith('/me')?{pid:'test'}:url.includes('/scoreboard')?{board:[]}:[]}))));
 a.run("view='rivalry'");const loading=a.run('renderRivalry()');a.run("go('more')");for(const done of pending)done();await loading;
 assert.match(a.el('app').innerHTML,/<h1>More<\/h1>/);
});
test('rest can be disabled without starting a timer',()=>{
 const a=app();setup(a);a.run("setRest('squat',0)");a.el('w_squat_0').value='40';a.el('r_squat_0').value='8';a.run("logSet('squat',0)");assert.equal(a.run('tEnd'),0);
});

test('finishing a partial workout asks inline before changing the log',async()=>{
 const a=app();setup(a);await a.run('finish()');assert.equal(a.run('log[S.id].completed'),false);assert.match(a.el('finishConfirm').innerHTML,/Save & finish/);
});

test('extra workouts keep completed and future logs intact and survive reload',async()=>{
 const a=app();setup(a);a.run("log[S.id].completed=true;log[S.id].completedAt='2026-12-02';log[S.id].notes='Original';store.save(log);startExtraWorkout('test-a')");
 const id=a.run('S.id');assert.match(id,/^extra-/);assert.equal(a.run("log['test-a'].notes"),'Original');assert.equal(a.run("log['test-a'].completed"),true);
 assert.equal(a.run('log[S.id].completed'),false);a.run("log[S.id].blocks.squat.sets[0]={w:'100',r:'8',done:true};saveNotes('Extra session')");
 assert.equal(a.run('outbox()[0].body.definition.id'),id);
 const b=app(Object.fromEntries(a.data),async()=>({ok:true,json:async()=>({sessions:[workout]})}));await b.run('init()');
 assert.equal(b.run('S.id'),id);assert.equal(b.run('log[S.id].notes'),'Extra session');
 b.el('notes').value='Extra session';await b.run('finish(true)');assert.equal(b.run('outbox()[0].body.definition.id'),id);
});
test('selecting a planned workout works after completing another on the same day',()=>{
 const a=app();setup(a);a.run("log[S.id].completed=true;log[S.id].completedAt=new Date().toISOString();ALLSESS.push({...S,id:'future'});chooseSession('future')");assert.equal(a.run('pickDailySession().id'),'future');
});
test('reported completion preserves local sets and does not invent performance',()=>{
 const a=app();setup(a);a.run("log[S.id].blocks.squat.sets=[{done:true,w:'40',r:'8'}];S.completionReport={id:'report-one',date:'2026-12-02'};applyReportedCompletions()");
 assert.equal(a.run('log[S.id].completed'),true);assert.equal(a.run('log[S.id].blocks.squat.sets.length'),1);assert.equal(a.run('localDate(log[S.id].completedAt)'),'2026-12-02');
 a.run('log[S.id].completed=false;applyReportedCompletions()');assert.equal(a.run('log[S.id].completed'),false);
});
test('extra workout definitions restore from account backup after reinstall',async()=>{
 const extra={...workout,id:'extra-restore',extra:true};const a=app({synccfg:'https://example.invalid|test',me:{pid:'patrick',admin:true}},async()=>({ok:true,json:async()=>({logs:[{key:'log:1',log:{type:'session-log',sessionId:extra.id,definition:extra,log:{completed:true,completedAt:'2026-12-02',blocks:{}}}}]})}));
 await a.run('restoreFromServer()');assert.equal(a.run('extraSessions()[0].id'),extra.id);assert.equal(a.run('sessionLibrary()[0].id'),extra.id);
});
test('rep range shows beside the set count, read from the prescription when no target is set',()=>{
 const a=app();
 assert.equal(a.run("blockSummary({type:'sets',sets:2,targetReps:null,targetWeight:null,detail:'2 sets × 6–10 reps. Rest 3 min. Keep 2–3 reps in reserve.'})"),'2 sets × 6–10 reps');
 assert.equal(a.run("blockSummary({type:'sets',sets:3,targetReps:8,targetWeight:null,detail:'3 sets × 6–10 reps.'})"),'3 sets × 8 reps');
 assert.equal(a.run("blockSummary({type:'sets',sets:1,targetReps:null,targetWeight:null,detail:'One hard set, max 5 reps of warm-up first.'})"),'1 set');
 assert.equal(a.run("blockSummary({type:'check',sets:1,detail:'two warm-up sets of 5–8'})"),'Complete at your pace');
 const sessions=JSON.parse(readFileSync(new URL('../data/sessions.json',import.meta.url),'utf8')).sessions;
 for(const s of sessions)for(const b of s.blocks)if(b.type==='sets')assert.match(a.run(`repRange(${JSON.stringify(b)})`),/^\d+(–\d+)?$/,`${s.id} ${b.name}`);
});
test('workout screen states the load rule from the session notes and escapes it',()=>{
 const a=app();const w={...workout,notes:'Friday template. Choose your working weight from warm-up sets. Record actual reps and weight. Increase by the smallest increment once every set reaches the top of its range. Dumbbell weights are per hand. Then <b>x</b>.'};
 a.run(`ALLSESS=${JSON.stringify([w])};S=ALLSESS[0];ensureSession();startWorkout()`);const h=a.el('app').innerHTML;
 assert.match(h,/class="progression-note">Choose your working weight from warm-up sets\. Increase by the smallest increment once every set reaches the top of its range\. Dumbbell weights are per hand\.<\/p>/);
 assert.match(h,/Session notes/);assert.doesNotMatch(h,/<b>x<\/b>/);
 const b=app();setup(b);assert.doesNotMatch(b.el('app').innerHTML,/progression-note|Session notes/);
 assert.equal(b.run("progressionLine({progression:'Add 5 lb when all sets hit 10.',notes:'Increase by nothing.'})"),'Add 5 lb when all sets hit 10.');
});
test('export covers the whole history and works with no current session',()=>{
 let shared=null;const a=app({wlog:{'old-1':{revealed:true,completed:true,completedAt:'2026-08-09T12:00:00Z',blocks:{}},'test-a':{revealed:true,completed:true,completedAt:'2026-12-02',blocks:{}}}});
 a.run('S=null;navigator.share=x=>{globalThis.__shared=x}');a.run('exportLog()');shared=JSON.parse(a.run('__shared.text'));
 assert.deepEqual(shared.sessions.map(x=>x.sessionId),['old-1','test-a']);
 const b=app();b.run('S=null');b.run('exportLog()');assert.match(b.el('toast').textContent,/No workouts logged yet/);
});
test('a workout opened by mistake can be left before any set is logged, and never after',()=>{
 const two=[workout,{...workout,id:'test-b',title:'Push'}];
 const a=app();a.run(`ALLSESS=${JSON.stringify(two)};S=ALLSESS[0];ensureSession()`);a.run("chooseSession('test-b')");
 assert.match(a.el('app').innerHTML,/Leave without saving/);a.run('discardWorkout()');
 assert.equal(a.run('S.id'),'test-a');assert.equal(a.run("log['test-b'].revealed"),false);assert.equal(a.run("log['test-b'].revealedAt"),undefined);assert.equal(a.run("localStorage.getItem('offer')"),null);
 a.run("startExtraWorkout('test-a')");const xid=a.run('S.id');assert.match(xid,/^extra-/);a.run('discardWorkout()');
 assert.equal(a.run(`ALLSESS.some(s=>s.id===${JSON.stringify(xid)})`),false);assert.equal(a.run('extraSessions().length'),0);assert.equal(a.run(`log[${JSON.stringify(xid)}]`),undefined);assert.equal(a.run('S.id'),'test-a');
 const b=app();setup(b);b.el('w_squat_0').value='135';b.el('r_squat_0').value='8';b.run("logSet('squat',0)");
 assert.doesNotMatch(b.el('app').innerHTML,/Leave without saving/);b.run('discardWorkout()');assert.equal(b.run('log[S.id].blocks.squat.sets[0].w'),'135');assert.equal(b.run('log[S.id].revealed'),true);
});
test('start time resets for a workout opened on an earlier day with nothing logged',()=>{
 const a=app({wlog:{'test-a':{revealed:true,revealedAt:'2026-01-01T10:00:00.000Z',completed:false,blocks:{}}}});setup(a);
 assert.notEqual(a.run('log[S.id].revealedAt'),'2026-01-01T10:00:00.000Z');assert.match(a.run('elapsedMin(log[S.id])'),/^[01] MIN$/);
});
test('two workouts finished on one day both count toward the day score',()=>{
 const a=app();const now=new Date().toISOString();const sets=[{w:'100',r:'10',done:true}];
 const two=[workout,{...workout,id:'test-b'}];
 a.run(`ALLSESS=${JSON.stringify(two)};log={'test-a':{completed:true,completedAt:${JSON.stringify(now)},blocks:{squat:{sets:${JSON.stringify(sets)}}}},'test-b':{completed:true,completedAt:${JSON.stringify(now)},blocks:{squat:{sets:${JSON.stringify(sets)}}}}}`);
 a.run("SCORING=window.SCORING={workUnits:x=>x.volumeLb,dayScore:x=>({total:x.today.volumeLb,parts:{},workUnits:x.today.volumeLb})}");
 assert.equal(a.run('computeDayScore().score.total'),2000);
});
test('a finished rest cannot cancel the next rest, and a bad rest value falls back',()=>{
 const a=app();
 a.run("globalThis.__fns=[];setTimeout=f=>{__fns.push(f);return __fns.length};clearTimeout=id=>{if(id)__fns[id-1]=null};globalThis.__stops=0;const __orig=stopTimer;stopTimer=()=>{__stops++;__orig()}");
 a.run('startTimer(30);tEnd=Date.now()-1;tick()');assert.equal(a.run('__fns.filter(Boolean).length'),1);
 a.run('__stops=0;startTimer(30)');a.run('__fns.filter(Boolean).forEach(f=>f())');assert.equal(a.run('__stops'),0);
 assert.equal(a.run("restFor({name:'x',rest:'90s'})"),90);assert.equal(a.run("restFor({name:'y',rest:'abc'})"),90);assert.equal(a.run("restFor({name:'z',rest:0})"),0);
});
test('returning to the app reloads on a new day, refreshes the plan at most every five minutes, and never mid-workout or mid-typing',()=>{
 const a=app();a.run(`ALLSESS=${JSON.stringify([workout])};S=ALLSESS[0];ensureSession()`);
 assert.equal(a.run('shouldReload()'),false);
 a.run('initDay=today();lastLoadAt=Date.now()');assert.equal(a.run('shouldReload()'),false);
 a.run('lastLoadAt=Date.now()-6*60*1000');assert.equal(a.run('shouldReload()'),true);
 a.run("document.activeElement={tagName:'INPUT'}");assert.equal(a.run('shouldReload()'),false);a.run('document.activeElement=null');
 a.run('startWorkout()');assert.equal(a.run('shouldReload()'),false);
 a.run("initDay='2026-01-01'");assert.equal(a.run('shouldReload()'),true);
});
test('a note or rating alone is kept on the device and not sent until work is logged',()=>{
 const a=app();setup(a);a.run("saveNotes('warm-up felt stiff');pick('rpe',6)");
 assert.equal(a.run('outbox().length'),0);
 const b=app(Object.fromEntries(a.data));setup(b);assert.equal(b.run('log[S.id].notes'),'warm-up felt stiff');assert.equal(b.run('log[S.id].rpe'),6);
 b.el('w_squat_0').value='135';b.el('r_squat_0').value='8';b.run("logSet('squat',0);saveNotes('better')");
 assert.equal(b.run('outbox().length'),1);assert.equal(b.run('outbox()[0].body.log.notes'),'better');
});
test('overview keeps a prescribed load beside the rep range, and the load rule survives abbreviations',()=>{
 const a=app();const w={...workout,blocks:[{...block,targetReps:8,targetWeight:221}]};
 a.run(`ALLSESS=${JSON.stringify([w])};S=ALLSESS[0];ensureSession();view='home';renderHome()`);
 assert.match(a.el('app').innerHTML,/<small>8 reps · 221 lb<\/small>/);
 assert.equal(a.run("progressionLine({notes:'Monday template. Increase by 2.5 lb e.g. on rows. Use approx. 5 lb per hand.'})"),'Increase by 2.5 lb e.g. on rows. Use approx. 5 lb per hand.');
});
test('an exercise can be swapped for this workout only, before any set is logged, and history follows the swap',()=>{
 const two={...workout,blocks:[block,{...block,id:'press',name:'Leg press'}]};
 const a=app();a.run(`ALLSESS=${JSON.stringify([two,{...two,id:'test-b'}])};S=ALLSESS[0];ensureSession();startWorkout()`);
 assert.match(a.el('app').innerHTML,/Swap exercise/);
 a.run("ADJ={kind:'swap',bid:'squat'};render()");a.el('swapName').value='  Pendulum squat <b> ';a.run("swapExercise('squat')");
 assert.equal(a.run('blocksOf(S)[0].name'),'Pendulum squat <b>');assert.equal(a.run('S.blocks[0].name'),'Hack squat');assert.equal(a.run('ALLSESS[1].blocks[0].name'),'Hack squat');
 const h=a.el('app').innerHTML;assert.match(h,/Pendulum squat &lt;b&gt;/);assert.doesNotMatch(h,/Pendulum squat <b>/);assert.match(h,/In place of Hack squat/);assert.match(h,/Back to Hack squat/);
 assert.equal(a.run('outbox().length'),0);
 a.el('w_squat_0').value='200';a.el('r_squat_0').value='8';a.run("logSet('squat',0)");
 assert.equal(a.run('outbox()[0].body.log.swaps.squat.name'),'Pendulum squat <b>');
 a.el('swapName').value='Other';a.run("swapExercise('squat');undoSwap('squat')");assert.equal(a.run('blocksOf(S)[0].name'),'Pendulum squat <b>');
 a.el('w_squat_1').value='200';a.el('r_squat_1').value='8';a.el('w_press_0').value='300';a.el('r_press_0').value='10';a.el('w_press_1').value='300';a.el('r_press_1').value='10';
 a.run("logSet('squat',1);logSet('press',0);logSet('press',1);finish(true)");
 const names=a.run('JSON.stringify(exerciseHistory().map(g=>g.name))');assert.deepEqual(JSON.parse(names),['Leg press','Pendulum squat <b>']);
 const b=app(Object.fromEntries(a.data));b.run(`ALLSESS=${JSON.stringify([two,{...two,id:'test-b'}])};S=ALLSESS[1];ensureSession();startWorkout()`);
 assert.equal(b.run('blocksOf(S)[0].name'),'Hack squat');assert.equal(b.run("blocksOf(ALLSESS[0])[0].name"),'Pendulum squat <b>');
});
test('an exercise and extra sets can be added mid-workout, count toward finishing, sync, and can be removed before logging',async()=>{
 const a=app();setup(a);a.run("ADJ={kind:'add'};render()");a.el('addName').value='Hip adduction machine';a.el('addSets').value='3';a.run('addExercise()');
 const id=a.run('blocksOf(S)[1].id');assert.match(id,/^add-/);assert.equal(a.run('S.blocks.length'),1);assert.equal(a.run('blocksOf(S).length'),2);assert.equal(a.run('blocksOf(S)[1].sets'),3);
 assert.match(a.el('app').innerHTML,/Hip adduction machine/);assert.match(a.el('app').innerHTML,/Remove this exercise/);
 a.run(`removeAdded(${JSON.stringify(id)})`);assert.equal(a.run('blocksOf(S).length'),1);assert.equal(a.run('log[S.id].added'),undefined);
 a.el('addName').value='Hip adduction machine';a.el('addSets').value='1';a.run('addExercise()');const id2=a.run('blocksOf(S)[1].id');
 a.run("addSet('squat')");assert.equal(a.run('blocksOf(S)[0].sets'),3);assert.equal(a.run('S.blocks[0].sets'),2);
 a.run("removeSet('squat')");assert.equal(a.run('blocksOf(S)[0].sets'),2);a.run("removeSet('squat')");assert.equal(a.run('blocksOf(S)[0].sets'),2);
 a.run("addSet('squat')");
 for(const i of [0,1,2]){a.el('w_squat_'+i).value='100';a.el('r_squat_'+i).value='8';a.run(`logSet('squat',${i})`)}
 a.run("removeSet('squat')");assert.equal(a.run('blocksOf(S)[0].sets'),3);
 await a.run('finish()');assert.equal(a.run('log[S.id].completed'),false);assert.match(a.el('finishConfirm').innerHTML,/1 sets remaining/);
 a.el('w_'+id2+'_0').value='90';a.el('r_'+id2+'_0').value='12';a.run(`logSet(${JSON.stringify(id2)},0)`);a.run(`removeAdded(${JSON.stringify(id2)})`);assert.equal(a.run('blocksOf(S).length'),2);
 await a.run('finish()');assert.equal(a.run('log[S.id].completed'),true);
 assert.equal(a.run('sessionStats(log[S.id]).vol'),3*800+90*12);
 const body=a.run("JSON.stringify(outbox().find(e=>e.id==='s:test-a').body.log)");const L=JSON.parse(body);assert.equal(L.added[0].name,'Hip adduction machine');assert.equal(L.extraSets.squat,1);
 const b=app(Object.fromEntries(a.data));b.run(`ALLSESS=${JSON.stringify([workout])};S=ALLSESS[0];render()`);assert.ok(b.run("exerciseHistory().some(g=>g.name==='Hip adduction machine')"));
});
test('leaving a workout clears swaps and additions made before any set was logged',()=>{
 const a=app();a.run(`ALLSESS=${JSON.stringify([workout,{...workout,id:'test-b'}])};S=ALLSESS[0];ensureSession();chooseSession('test-b')`);
 a.el('swapName').value='Smith squat';a.run("swapExercise('squat')");a.el('addName').value='Calf press';a.run("addExercise();addSet('squat')");
 assert.match(a.el('app').innerHTML,/Leave without saving/);a.run('discardWorkout()');
 assert.equal(a.run("JSON.stringify(Object.keys(log['test-b']).sort())"),JSON.stringify(['blocks','completed','revealed']));assert.equal(a.run("Object.keys(log['test-b'].blocks).join()"),'squat');
 assert.equal(a.run("blocksOf(ALLSESS[1])[0].name"),'Hack squat');
});
test('a swap drops the old prescribed weight and typed drafts, and an open form does not follow to another workout',()=>{
 const w={...workout,blocks:[{...block,targetReps:8,targetWeight:221}]};
 const a=app();a.run(`ALLSESS=${JSON.stringify([w,{...w,id:'test-b'}])};S=ALLSESS[0];ensureSession();startWorkout()`);
 a.run("draft({id:'w_squat_1',value:'310'});ADJ={kind:'swap',bid:'squat'};render()");
 a.run("ADJ.name='Leg ext';render()");assert.match(a.el('app').innerHTML,/id="swapName"[^>]*value="Leg ext"/);
 a.el('swapName').value='Leg extension';a.run("swapExercise('squat')");
 assert.equal(a.run('blocksOf(S)[0].targetWeight'),null);assert.equal(a.run('blocksOf(S)[0].targetReps'),8);
 assert.doesNotMatch(a.el('app').innerHTML,/id="w_squat_[01]"[^>]*value="(221|310)"/);
 a.run("draft({id:'w_squat_0',value:'90'});undoSwap('squat')");assert.equal(a.run("draftValue('w_squat_0','none')"),'none');
 a.run("draft({id:'w_squat_0',value:'95'});discardWorkout()");assert.equal(a.run("Object.keys(DRAFTS).length"),0);
 a.run("startWorkout();ADJ={kind:'swap',bid:'squat'};render();go('overview');chooseSession('test-b')");
 assert.equal(a.run('ADJ'),null);assert.doesNotMatch(a.el('app').innerHTML,/id="swapName"/);
 a.run("ADJ={kind:'swap',bid:'squat'};render()");a.el('w_squat_0').value='200';a.el('r_squat_0').value='8';a.run("logSet('squat',0)");
 assert.doesNotMatch(a.el('app').innerHTML,/id="swapName"/);
 a.el('swapName').value='Other';a.run("swapExercise('squat')");assert.equal(a.run('ADJ'),null);assert.equal(a.run('blocksOf(S)[0].name'),'Hack squat');
});

const queued=a=>{setup(a);a.run("log[S.id].blocks.squat.sets[0]={w:'100',r:'8',done:true};saveNotes('x')")};
test('a send that never settles does not block later attempts once the lock expires',async()=>{
 let calls=0;const a=app({synccfg:'https://example.invalid|test'},()=>{calls++;return calls===1?new Promise(()=>{}):Promise.resolve({ok:true,status:200,json:async()=>({})})});queued(a);
 a.run('flushOutbox()');assert.equal(calls,1);await a.run('flushOutbox()');assert.equal(calls,1);assert.match(a.run('syncLabel()'),/sync pending/);
 a.run('flushingAt=Date.now()-60000');await a.run('flushOutbox()');assert.equal(calls,2);assert.equal(a.run('outbox().length'),0);assert.equal(a.run('syncLabel()'),'Synced');
});
test('a failed send is retried on a timer with no further taps, then stops once the queue is empty',async()=>{
 let fail=true,calls=0;const a=app({synccfg:'https://example.invalid|test'},async()=>{calls++;if(fail)throw new Error('offline');return{ok:true,status:200,json:async()=>({})}});queued(a);
 await a.run('flushOutbox()');assert.equal(a.run('outbox().length'),1);
 const live=()=>a.timers.filter(t=>!t.cleared&&!t.fired&&[5000,15000,60000,300000].includes(t.ms));
 assert.equal(live().length,1);assert.equal(live()[0].ms,5000);
 let t=live()[0];t.fired=true;await t.fn();await a.run('Promise.resolve()');await new Promise(r=>setImmediate(r));
 assert.equal(live().length,1);assert.equal(live()[0].ms,15000);
 fail=false;t=live()[0];t.fired=true;await t.fn();await new Promise(r=>setImmediate(r));
 assert.equal(a.run('outbox().length'),0);assert.equal(live().length,0);assert.equal(a.run('syncLabel()'),'Synced');assert.ok(calls>=3);
});
test('a refused sync key keeps the sets queued and tapping the status line says why',async()=>{
 const a=app({synccfg:'https://example.invalid|test'},async()=>({ok:false,status:401}));queued(a);
 await a.run('retrySync()');assert.equal(a.run('outbox().length'),1);assert.equal(a.run("j('outbox_dead',[]).length"),0);
 assert.match(a.el('toast').textContent,/sync key was not accepted/);a.run("view='workout';render()");assert.match(a.el('app').innerHTML,/<button id="saveState"[^>]*onclick="retrySync\(\)"/);
});
test('startup sends queued sets before the plan has loaded',async()=>{
 const order=[];const a=app({synccfg:'https://example.invalid|test',me:{pid:'patrick',admin:true}},async(url,o)=>{order.push((o?.method||'GET')+' '+String(url).replace('https://example.invalid',''));return{ok:true,status:200,json:async()=>({})}});
 queued(a);await a.run('flushOutbox()');order.length=0;a.run("log[S.id].blocks.squat.sets[1]={w:'100',r:'8',done:true};autoSync()");
 const p=a.run('init()');assert.equal(order[0],'POST /log');await p;
});

const two=a=>a.run("sv('outbox',[{id:'a',body:{n:1},v:1,route:'/log'},{id:'b',body:{n:2},v:2,route:'/log'}])");
const tick=()=>new Promise(r=>setImmediate(r));
test('a pass that is taken over stops: its late failure sends nothing more and no older copy lands last',async()=>{
 const posts=[],pend=[];const a=app({synccfg:'https://example.invalid|test'},(u,o)=>{const n=JSON.parse(o.body).n;posts.push(n);return new Promise((res,rej)=>{pend.push({res,rej,n});o.signal?.addEventListener('abort',()=>rej(new Error('aborted')))})});
 two(a);a.run('flushOutbox()');assert.deepEqual(posts,[1]);
 a.run("sv('outbox',[{id:'a',body:{n:1},v:1,route:'/log'},{id:'b',body:{n:3},v:3,route:'/log'}]);flushingAt=Date.now()-60000");
 const p=a.run('flushOutbox()');await tick();assert.deepEqual(posts,[1,1]);
 pend[1].res({ok:true,status:200});await tick();pend[2].res({ok:true,status:200});await p;await tick();
 assert.deepEqual(posts,[1,1,3]);assert.equal(a.run('outbox().length'),0);
});
test('tapping the status line never posts over a live send, and an answer to a superseded pass still counts',async()=>{
 const posts=[],pend=[];const a=app({synccfg:'https://example.invalid|test'},(u,o)=>{posts.push(JSON.parse(o.body).n);return new Promise(res=>pend.push(res))});
 two(a);const p=a.run('flushOutbox()');await a.run('retrySync()');assert.deepEqual(posts,[1]);assert.match(a.el('toast').textContent,/Already sending/);
 pend[0]({ok:true,status:200});await tick();pend[1]({ok:true,status:200});await p;assert.deepEqual(posts,[1,2]);assert.equal(a.run('outbox().length'),0);
});
test('the 20 second timer aborts a hung send and leaves the entry queued for the retry timer',async()=>{
 const a=app({synccfg:'https://example.invalid|test'},(u,o)=>new Promise((res,rej)=>o.signal.addEventListener('abort',()=>rej(new Error('aborted')))));
 a.run("sv('outbox',[{id:'a',body:{n:1},v:1,route:'/log'}])");const p=a.run('flushOutbox()');
 const t=a.timers.find(t=>t.ms===20000&&!t.cleared);assert.ok(t);t.fn();await p;
 assert.equal(a.run('outbox().length'),1);assert.equal(a.run('lastSyncErr'),'network');assert.equal(a.run('flushingAt'),0);assert.ok(a.timers.some(t=>t.ms===5000&&!t.cleared));
});
test('a server refusal is not reported as synced, and a finished workout can still be retried by tapping',async()=>{
 const a=app({synccfg:'https://example.invalid|test'},async()=>({ok:false,status:413}));queued(a);
 await a.run('retrySync()');assert.equal(a.run("j('outbox_dead',[]).length"),1);assert.match(a.el('toast').textContent,/refused/);
 await a.run('retrySync()');assert.match(a.el('toast').textContent,/refused this workout/);
 a.run("log[S.id].completed=true;view='workout';render()");assert.match(a.el('app').innerHTML,/<button id="saveState"[^>]*onclick="retrySync\(\)"/);
});
