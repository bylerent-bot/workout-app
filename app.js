
const $=id=>document.getElementById(id);
// escape anything dynamic that rides innerHTML — server/model/user strings are data, not markup
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const safeUrl=u=>{try{const x=new URL(u);return x.protocol==='https:'?x.href:null}catch(e){return null}};
const MONTHS=['JANUARY','FEBRUARY','MARCH','APRIL','MAY','JUNE','JULY','AUGUST','SEPTEMBER','OCTOBER','NOVEMBER','DECEMBER'];
const DAYS=['SUN','MON','TUE','WED','THU','FRI','SAT'];
const store={
  get k(){return 'wlog'},
  // corruption guard: every save keeps a second copy; a mangled wlog falls back to it
  load(){
    try{const v=JSON.parse(localStorage.getItem(this.k));if(v&&typeof v==='object')return v}catch(e){}
    try{const b=JSON.parse(localStorage.getItem(this.k+'_bak'));if(b&&typeof b==='object')return b}catch(e){}
    return{};
  },
  save(d){const s=JSON.stringify(d);localStorage.setItem(this.k,s);try{localStorage.setItem(this.k+'_bak',s)}catch(e){/* quota — primary still saved */}}
};
let S=null, ALLSESS=[], log=store.load(), sec=0, tint=null, tTotal=90, view='home';
const DEFAULT_ENDPOINT='https://train-sync.byler-train.workers.dev';

if(location.hash.startsWith('#cfg=')){
  localStorage.setItem('synccfg', location.hash.slice(5));
  history.replaceState(null,'',location.pathname);
}
function cfg(){const c=localStorage.getItem('synccfg');return c?c.split('|'):null}
/* player identity — cached at connect. An UNCONNECTED not-yet-refreshed install defaults to
   Patrick's plan; a CONNECTED one with no cached identity (fresh #cfg link, /me still 401ing
   on KV lag) must NOT default to admin — that handed friends Patrick's program + loads. */
function me(){return j('me',cfg()?{pid:'',admin:false,name:'',profile:{}}:{pid:'patrick',admin:true,name:'Patrick',profile:{}})}
function prof(){return {foodTarget:140,foodFloor:100,age:43,...(me().profile||{})}}
// non-admin uploads live under p/<pid>/ on R2 — build the REAL key client-side so
// feedback lookups (meals, suggest, clips, gear) match what the coach loop sees
function mkey(k){const m=me();return m.admin?k:(k.startsWith(`p/${m.pid}/`)?k:`p/${m.pid}/`+k)}
async function refreshMe(){
  const c=cfg();if(!c)return;
  try{
    const r=await fetch(c[0]+'/me',{headers:{'Authorization':'Bearer '+c[1]}});
    if(r.ok)sv('me',await r.json());
  }catch(e){/* offline — cached identity stands */}
}
function today(){const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
function j(k,f){try{return JSON.parse(localStorage.getItem(k))??f}catch(e){return f}}
function sv(k,v){localStorage.setItem(k,JSON.stringify(v))}

/* a deleted/reinstalled app loses localStorage; the worker keeps every log. When local
   history is EMPTY but we're connected, pull it back — otherwise the queue rewinds to the
   first session and fuel/baselines vanish (bit Patrick 8/5 after a reinstall). */
let restoreTried=false;
async function restoreFromServer(){
  const c=cfg();
  // trigger = NO completed session locally (a merely-revealed one still means fresh install);
  // per-sid, a local entry only yields to a COMPLETED server record so in-progress work survives
  if(!c||restoreTried||Object.values(log).some(v=>v&&v.completed))return;
  restoreTried=true;
  let b;
  try{
    const r=await fetch(c[0]+'/logs',{headers:{'Authorization':'Bearer '+c[1]}});
    if(!r.ok){restoreTried=false;return} // failed fetch must not latch — retry next init
    b=await r.json();
  }catch(e){restoreTried=false;return}
  const entries=(b.logs||[]).slice().sort((a,x)=>a.key<x.key?-1:1); // key carries the ts — later wins
  for(const e of entries){
    const o=e.log||{}, inner=o.log||{};
    if(o.type==='session-log'&&o.sessionId&&inner&&typeof inner==='object'){
      if(!log[o.sessionId]||inner.completed)log[o.sessionId]=inner;
      if(o.definition?.extra&&o.definition.id===o.sessionId){
        const extras=extraSessions();if(!extras.some(s=>s.id===o.sessionId)){extras.push(o.definition);sv('extraSessions:'+me().pid,extras)}
        if(!ALLSESS.some(s=>s.id===o.sessionId))ALLSESS.push(o.definition);
        const archive=j('sessionArchive',{});archive[o.sessionId]=o.definition;sv('sessionArchive',archive);
      }
    }
    else if(inner.type==='nutrition'&&inner.date){sv('fuel:'+inner.date,{g:inner.protein_g||0,items:inner.items||[]})}
    else if(inner.type==='adhoc-session'&&inner.date){
      const k='adhoc:'+inner.date,list=j(k,[]),t=(inner.what||'')+'|'+(inner.minutes||0);
      if(!list.some(a=>a.t===t)){list.push({min:inner.minutes||0,what:inner.what||'',t,synced:true});sv(k,list)}
    }
  }
  if(Object.keys(log).length)store.save(log);
}

/* the coach can log ad-hoc work SERVER-side (e.g. Patrick chats a class screenshot and the
   coach posts the entry) — every launch merges new server adhoc entries so the phone
   knows about them and scores today. Cursor-incremental; dedupe matches logAdhoc's t key. */
async function mergeServerAdhoc(){
  const c=cfg();if(!c)return;
  const cur=localStorage.getItem('logsCursor')||'';
  let b;
  try{
    const r=await fetch(c[0]+'/logs?after='+encodeURIComponent(cur),{headers:{'Authorization':'Bearer '+c[1]}});
    if(!r.ok)return;
    b=await r.json();
  }catch(e){return}
  const entries=(b.logs||[]).slice().sort((a,x)=>a.key<x.key?-1:1);
  let scoreToday=false;
  for(const e of entries){
    const inner=((e.log||{}).log)||{};
    if(inner.type==='adhoc-session'&&inner.date){
      const k='adhoc:'+inner.date,list=j(k,[]),t=(inner.what||'')+'|'+(inner.minutes||0);
      if(!list.some(a=>a.t===t)){
        list.push({min:inner.minutes||0,what:inner.what||'',t,synced:true});sv(k,list);
        if(inner.date===today())scoreToday=true;
      }
    }
  }
  if(entries.length)localStorage.setItem('logsCursor',entries[entries.length-1].key);
  if(scoreToday)recomputeToday();
}

let loadFailed=false, awaitingCoach=false;
let initDay=null, lastLoadAt=0; // local day of the last full load; time of the last successful plan fetch
// On return to the app: always reload on a new local day. On the same day, refresh the plan at most every five
// minutes, and never while a workout is open or a field has focus (a reload re-renders the screen).
function shouldReload(){
  if(!initDay)return false;if(initDay!==today())return true;
  const L=S&&log[S.id],mid=!!(L&&L.revealed&&!L.completed);
  const typing=/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName||'');
  return !mid&&!typing&&Date.now()-lastLoadAt>5*60*1000;
}
async function init(){
  loadFailed=false;initDay=today();
  flushOutbox(); // before the plan loads: a slow connection must not hold queued sets back
  await refreshMe();
  let sess=null;
  const c=cfg();
  if(c){ // per-player queue from the worker wins when the coach has published one
    try{
      const r=await fetch(c[0]+'/sessions',{headers:{'Authorization':'Bearer '+c[1]}});
      if(r.ok){const b=await r.json();if(b&&Array.isArray(b.sessions)){sess=b.sessions;sv('sesscache',b.sessions);lastLoadAt=Date.now()}}
    }catch(e){}
  }
  // the static queue is PATRICK'S program (his loads, his pec gate) — never hand it to
  // another player. A friend with no published queue waits for the coach instead.
  if(!sess&&me().admin){
    try{
      const r=await fetch('data/sessions.json?_='+Date.now());
      if(!r.ok)throw new Error(r.status);
      sess=(await r.json()).sessions;
    }catch(e){sess=j('sesscache',null)}
  }
  if(!sess&&!me().admin)sess=j('sesscache',null);
  awaitingCoach=false;
  if(sess){ALLSESS=[...sess,...extraSessions().filter(x=>!sess.some(y=>y.id===x.id))];sv('sesscache',sess);const archive=j('sessionArchive',{});for(const x of sess)archive[x.id]=x;sv('sessionArchive',archive)}
  else{ALLSESS=[]; if(cfg()&&!me().admin)awaitingCoach=true; else loadFailed=true}
  await restoreFromServer();
  await mergeServerAdhoc();
  applyReportedCompletions();
  S=pickDailySession();
  flushOutbox();
  if(j('classq',[]).length){checkClassQueue().then(ch=>{if(ch&&view==='today')route()});pollClass()}
  route();
}
/* Keep unfinished sessions in place. Plan allows an explicit switch. */
function pickDailySession(){
  const offered=j('offer',null);
  const held=offered&&ALLSESS.find(x=>x.id===offered.sid);
  // An unfinished workout stays next, even after midnight or a missed day.
  if(held&&!log[held.id]?.completed)return held;
  const started=ALLSESS.find(x=>log[x.id]?.revealed&&!log[x.id]?.completed);if(started)return started;
  const done=ALLSESS.find(x=>log[x.id]?.completedAt&&localDate(log[x.id].completedAt)===today()&&log[x.id].completed);
  if(done)return done;
  return ALLSESS.find(x=>!log[x.id]?.completed)||null;
}

const ICONS={home:'<path d="m3 10 9-7 9 7v10H3Z"/><path d="M9 20v-7h6v7"/>',plan:'<rect x="4" y="5" width="16" height="16" rx="3"/><path d="M8 3v4m8-4v4M4 11h16m-12 4h2m4 0h2"/>',progress:'<path d="M4 3v17h17M8 15l4-5 4 2 5-7"/>',rivalry:'<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 4v3"/>',more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'};
function icon(k){return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[k]||ICONS.more}</svg>`}
function go(v){ADJ=null;view=v;route();window.scrollTo({top:0,behavior:'instant'})}
function tabbar(){
  const active=view==='today'?'home':['fuel','vault','gear'].includes(view)?'more':view;
  $('tabbar').innerHTML=[['home','Today'],['plan','Plan'],['progress','Progress'],['rivalry','Friends'],['more','More']].map(([v,l])=>`<button ${active===v?'aria-current="page"':''} onclick="go('${v}')">${icon(v)}<span>${l}</span></button>`).join('');
}
let VVIEW=localStorage.getItem('vview')||'film';
let routeVersion=0;
function route(){
  routeVersion++;
  if(obNeeded()){$('tabbar').innerHTML='';return renderOnboard()}
  tabbar();
  document.body.dataset.view=view;
  ({home:renderHome,today:render,plan:renderPlan,progress:renderProgress,rivalry:renderRivalry,more:renderMore,fuel:renderFuel,vault:renderVault,gear:renderGear}[view]||renderHome)();
}
function renderVault(){({film:renderReview,progress:renderProgress,gear:renderGear,trophy:renderTrophy}[VVIEW]||renderReview)()}
function vaultNav(){return `<button class="text-button" onclick="go('more')">← More</button><div class="subnav">${[['film','Form review'],['gear','Equipment'],['trophy','Achievements']].map(([v,l])=>`<button class="${VVIEW===v?'on':''}" onclick="VVIEW='${v}';sv('vview',v);renderVault()">${l}</button>`).join('')}</div>`}
function pageHeading(label,title,sub=''){return `<div class="page-heading"><p class="eyebrow">${label}</p><h1>${title}</h1>${sub?`<p class="muted">${sub}</p>`:''}</div>`}
function renderMore(){
  $('app').innerHTML=pageHeading('TRAINING','More')+connectBanner()+`<div class="menu-list">${[['fuel','Nutrition','Meals and protein'],['film','Form review','Clips and coaching feedback'],['gear','Equipment','Your gym and available equipment'],['trophy','Achievements','Your training milestones']].map(([v,l,d])=>`<button onclick="${v==='fuel'?"go('fuel')":`VVIEW='${v}';go('vault')`}"><span><strong>${l}</strong><small>${d}</small></span><span aria-hidden="true">↗</span></button>`).join('')}</div><div class="card settings"><h2>Preferences</h2>${unitBtn()}${cfg()?'<button class="btn small" onclick="startOnboard()">Edit training profile</button>':''}<button class="btn small" onclick="exportLog()">Export workout log</button></div>`;
}

/* ---------- UNITS ---------- */
const KG2LB=2.20462;
function unit(){return localStorage.getItem('unit')||'lb'}
function toggleUnit(){localStorage.setItem('unit',unit()==='lb'?'kg':'lb');route()}
function unitBtn(){return `<button class="unit-button" onclick="toggleUnit()" aria-label="Switch weight unit, currently ${unit()}">${unit().toUpperCase()} ⇄</button>`}
function setLbs(st){const w=parseFloat(st&&st.w);if(!w)return 0;return (st.u==='kg')?w*KG2LB:w}
function both(lbs){if(!lbs)return '—';const kg=lbs/KG2LB;
  return unit()==='kg'?`${Math.round(kg*10)/10} KG · ${Math.round(lbs)} LB`:`${Math.round(lbs)} LB · ${Math.round(kg*10)/10} KG`}
function targetIn(lbs){if(lbs==null)return '';return unit()==='kg'?String(Math.round(lbs/KG2LB*2)/2):String(lbs)}

/* ---------- FUEL STRIP (home) ---------- */
function fuelStrip(){
  const f=j('fuel:'+today(),{g:0,items:[]});
  const T=prof().foodTarget;
  const pct=Math.min(100,Math.round(f.g/T*100));
  return `<div class="card" style="padding:12px 16px;cursor:pointer" onclick="view='fuel';route()">
    <div style="display:flex;justify-content:space-between;align-items:baseline">
      <span class="label lit">FUEL</span>
      <span><span class="num" style="font-size:24px">${f.g}</span><span class="label">/${T}G</span></span></div>
    <div class="track ${f.g>=T?'hit':f.g<(prof().foodFloor)?'low':''}" style="margin:8px 0 2px;height:12px"><i style="width:${pct}%"></i></div></div>`;
}
function howto(b){
  const q=b.howto||('how to '+b.name.replace(/\(.*?\)/g,'').replace(/\s[—-]\s.*$/,'').trim()+' exercise proper form');
  const url=(b.howto&&safeUrl(b.howto))||'https://www.youtube.com/results?search_query='+encodeURIComponent(q);
  return `<a href="${esc(url)}" target="_blank" rel="noopener" class="how-link" aria-label="How to do ${esc(b.name)}">How-to ↗</a>`;
}

function connectBanner(){
  return cfg()?'':`<div class="connection-note"><span><strong>Saved on this device</strong><small>Connect to back up workouts and train with friends.</small></span><button class="text-button" onclick="connect()">Connect</button></div>`;
}

function connect(){
  let v=prompt('Paste your setup key (or the full link)');
  if(!v)return;
  v=v.replace(/["'\s]/g,'');
  if(v.includes('#cfg='))v=v.split('#cfg=')[1];
  let c;
  if(v.includes('|'))c=v;
  else{
    const tok=(v.match(/[a-f0-9]{32,}/i)||[])[0];
    if(!tok){alert('No key in that paste. Paste the whole code you were sent.');return}
    c=DEFAULT_ENDPOINT+'|'+tok;
  }
  const [ep,tok]=c.split('|');
  // /me works for EVERY player — /pull is admin-only and rejected valid friend tokens
  fetch(ep+'/me',{headers:{'Authorization':'Bearer '+tok}}).then(async r=>{
    if(r.ok){localStorage.setItem('synccfg',c);sv('me',await r.json());alert('Connected.');init()}
    else alert('Server rejected that key. Re-copy the whole code and paste it again.');
  }).catch(()=>alert('Can\'t reach the server. Get signal and try again.'));
}

/* ---------- TODAY ---------- */
function sealCard(kicker,btn){
  // the rotated pick is for TODAY whatever the session's authored date says
  const d=new Date();
  return `<div class="sealwrap">
    <div class="label">${kicker}</div>
    <div class="seal">
      <div class="day num">${d.getDate()}</div>
      <div class="mon">${MONTHS[d.getMonth()]}</div>
      <hr class="dotted">
      <div class="label lit">${S.place.toUpperCase()}</div>
      <div class="label" style="margin-top:8px">${S.time.toUpperCase()}</div>
    </div>${btn}</div>`;
}
function render(){
  if(!S){renderHome();return}
  const L=ensureSession();
  if(L.completed)return renderDone();
  if(!L.revealed){renderHome();return}
  const isDone=b=>{const x=L.blocks[b.id];return x.skipped||(x.sets.filter(st=>st?.done).length>=blockTotal(b))};
  const open=blocksOf(S).find(b=>!isDone(b));
  const active=(EXP&&blocksOf(S).find(b=>b.id===EXP))||open||blocksOf(S)[blocksOf(S).length-1];
  const done=blocksOf(S).reduce((n,b)=>n+L.blocks[b.id].sets.filter(st=>st?.done).length,0);
  const total=blocksOf(S).reduce((n,b)=>n+blockTotal(b),0);
  let h=`<div class="workout-top"><button class="text-button" onclick="go('home')">← Overview</button><button id="saveState" class="save-state" onclick="retrySync()">${syncLabel()}</button></div>
    <div class="workout-title"><p class="eyebrow">IN SESSION <span id="whElapsed">${elapsedMin(L)}</span></p><h1>${esc(sessionTitle(S))}</h1></div>
    <div class="workout-progress"><div class="progress-track"><i style="width:${total?Math.min(100,done/total*100):0}%"></i></div><span>${done} / ${total} sets</span></div>${progressionLine(S)?`<p class="progression-note">${esc(progressionLine(S))}</p>`:''}${S.notes?`<details class="exercise-extra session-notes"><summary>Session notes</summary><p class="muted">${esc(S.notes)}</p></details>`:''}`;
  for(const [bi,b] of blocksOf(S).entries()){
    const bl=L.blocks[b.id],finished=isDone(b);
    if(b.id!==active.id){h+=`<button class="exercise-collapsed" onclick="EXP='${esc(b.id)}';render()"><span class="exercise-number ${finished?'complete':''}">${finished?'✓':String(bi+1).padStart(2,'0')}</span><span><strong>${esc(b.name)}</strong><small>${bl.skipped?'Skipped':`${bl.sets.filter(x=>x?.done).length} of ${blockTotal(b)} sets`}</small></span><span class="chevron">⌄</span></button>`;continue}
    const last=lastExercise(b);
    h+=`<section class="exercise-active"><div class="section-top"><span class="eyebrow">EXERCISE ${bi+1} OF ${blocksOf(S).length}</span>${howto(b)}</div><h2>${esc(b.name)}</h2><p class="prescription">${esc(b.detail||'')}</p>${adjustControls(b,L)}
      ${last?`<div class="last-result"><span>Last time <small>${shortDate(last.at)}</small></span><strong>${esc(formatSets(last.sets))}</strong></div>`:'<p class="first-time">No previous sets logged for this exercise.</p>'}`;
    if(bl.skipped){h+=`<p class="muted">Skipped for this workout.</p><button class="btn small" onclick="undoSkip('${esc(b.id)}')">Add back to workout</button></section>`;continue}
    if(b.type==='timed'){
      const d=bl.sets[0]||{},m={min:['Time','min:sec'],cal:['Calories','cal'],m:['Distance','m']}[b.metric||'min']||['Result',''];
      h+=`<label class="field-label" for="t_${b.id}">${m[0]} (${m[1]})</label><div class="measure-row"><input id="t_${b.id}" inputmode="numeric" value="${esc(draftValue(`t_${b.id}`,d.time??''))}" placeholder="${b.metric==='min'||!b.metric?'0:00':'0'}" oninput="${(b.metric||'min')==='min'?'timeIn(this)':'draft(this)'}"><button class="btn primary" onclick="logTimed('${b.id}')">${d.done?'Update':'Log result'}</button></div>`;
    }else if(b.type==='measure'){
      const d=bl.sets[0]||{};
      h+=(b.measures||[]).map(m=>`<label class="field-label" for="m_${b.id}_${m.id}">${esc(m.label)} · ${esc(m.unit||'')}</label><input class="measure-input" id="m_${b.id}_${m.id}" inputmode="decimal" value="${esc(draftValue(`m_${b.id}_${m.id}`,d[m.id]??''))}" oninput="draft(this)">`).join('')+`<button class="btn primary" onclick="logMeasure('${b.id}')">Save measurements</button>`;
    }else if(b.type==='check'){
      h+=`<button class="btn ${bl.sets[0]?.done?'':'primary'}" onclick="logCheck('${b.id}')">${bl.sets[0]?.done?'Completed ✓ · Undo':'Mark complete'}</button>`;
    }else{
      const work=b.type==='work';
      h+=`<div class="set-labels ${work?'work':''}"><span>SET</span><span>${unit().toUpperCase()}${work?' (OPT.)':''}</span>${work?'':'<span>REPS</span>'}<span>LOG</span></div>`;
      for(let i=0;i<b.sets;i++){
        const d=bl.sets[i]||{},prev=bl.sets[i-1],hist=last?.sets[i];
        const weight=d.w!=null?weightIn(d):prev?.done?weightIn(prev):b.targetWeight!=null?targetIn(b.targetWeight):hist?weightIn(hist):'';
        const reps=d.r??(prev?.done?prev.r:null)??b.targetReps??hist?.r??'';
        h+=`<div class="set-row ${d.done?'logged':''} ${work?'work':''}"><span class="set-number">${i+1}</span>
          <input aria-label="Set ${i+1} weight in ${unit()}" id="w_${b.id}_${i}" inputmode="decimal" placeholder="0" value="${esc(draftValue(`w_${b.id}_${i}`,weight))}" oninput="draft(this)">
          ${work?'':`<input aria-label="Set ${i+1} reps" id="r_${b.id}_${i}" inputmode="numeric" placeholder="0" value="${esc(draftValue(`r_${b.id}_${i}`,reps))}" oninput="draft(this)">`}
          <button class="set-log" aria-label="${d.done?'Update':'Log'} set ${i+1}" onclick="${work?'logWork':'logSet'}('${b.id}',${i})">${d.done?'✓':'+'}</button></div>`;
      }
    }
    if(['sets','work'].includes(b.type||'sets')&&!bl.skipped)h+=`<div class="set-adjust"><button class="text-button" onclick="addSet('${esc(b.id)}')">+ Add a set</button>${canRemoveSet(b,L)?`<button class="text-button" onclick="removeSet('${esc(b.id)}')">Remove last set</button>`:''}</div>`;
    h+=`<div class="exercise-tools"><label>Rest <select aria-label="Rest time" onchange="setRest('${b.id}',this.value)">${[...new Set([0,30,60,90,120,150,180,240,300,restFor(b)])].sort((a,b)=>a-b).map(n=>`<option value="${n}" ${restFor(b)===n?'selected':''}>${n===0?'Off':n<60?n+'s':(n/60)+' min'}</option>`).join('')}</select></label><button class="text-button" onclick="skipBlock('${b.id}')">Skip exercise</button></div>
      <details class="exercise-extra"><summary>Form video & coaching</summary>${S.formCue?`<p class="muted">${esc(S.formCue)}</p>`:''}<button class="btn small" onclick="film('${b.id}')">${bl.uploading?'Uploading…':bl.uploads?.length?'Add another clip':'Add a form video or photo'}</button><input type="file" id="f_${b.id}" accept="video/*,image/*" hidden onchange="gotClip('${b.id}',this)">${bl.uploads?.length?'<p class="good">Uploaded. Feedback appears in More → Form review.</p>':''}${bl.uploadError?'<p class="warn">Upload failed. Your clip has not been saved.</p>':''}</details></section>`;
  }
  h+=ADJ?.kind==='add'?`<section class="adjust-form"><label class="field-label" for="addName">Exercise to add</label><input class="measure-input" id="addName" maxlength="80" placeholder="Exercise or machine name" autocomplete="off" value="${esc(ADJ.name||'')}" oninput="if(ADJ)ADJ.name=this.value"><label class="field-label" for="addSets">Sets</label><select id="addSets" aria-label="Number of sets" onchange="if(ADJ)ADJ.sets=+this.value">${[1,2,3,4,5,6].map(n=>`<option value="${n}" ${n===(ADJ.sets||2)?'selected':''}>${n}</option>`).join('')}</select><button class="btn primary" onclick="addExercise()">Add to this workout</button><button class="btn small" onclick="ADJ=null;render()">Cancel</button></section>`:`<button class="btn small add-exercise" onclick="ADJ={kind:'add'};render();$('addName')?.focus()">+ Add an exercise</button>`;
  h+=`<section class="session-wrap"><h2>Finish workout</h2><p class="muted">You can add an effort rating, energy rating or note before finishing.</p><div class="rating-grid"><label>Effort<select aria-label="Session effort" onchange="pick('rpe',Number(this.value)||null)"><option value="">Optional</option>${Array.from({length:10},(_,i)=>`<option value="${i+1}" ${L.rpe===i+1?'selected':''}>${i+1} / 10${i===9?' · Maximum':''}</option>`).join('')}</select></label><label>Energy<select aria-label="Session energy" onchange="pick('feel',Number(this.value)||null)"><option value="">Optional</option>${Array.from({length:10},(_,i)=>`<option value="${i+1}" ${L.feel===i+1?'selected':''}>${i+1} / 10</option>`).join('')}</select></label></div><label class="field-label" for="notes">Workout note</label><textarea id="notes" placeholder="Anything to remember next time?" oninput="saveNotes(this.value)">${esc(L.notes||'')}</textarea><button class="btn primary" onclick="finish()">Finish workout <span>✓</span></button><div id="finishConfirm" aria-live="polite"></div>${hasLoggedWork(L)?'':`<button class="btn small" onclick="discardWorkout()">Leave without saving</button>`}<p class="autosave-note">Logged sets and notes save automatically on this device.</p></section>`;
  $('app').innerHTML=h;
}

let EXP=null; // user-expanded block override (cleared on every log action)
function elapsedMin(L){
  if(!L.revealedAt)return '0 MIN';
  return Math.max(0,Math.round((Date.now()-new Date(L.revealedAt))/60000))+' MIN';
}
setInterval(()=>{const el=$('whElapsed');if(el&&S&&log[S.id]&&log[S.id].revealed&&!log[S.id].completed)el.textContent=elapsedMin(log[S.id])},30000);
/* ad-hoc / class work — a day the coach didn't program still counts (engine floor: 20 min) */
function adhocCard(){
  const list=j('adhoc:'+today(),[]);
  return `<div class="card" style="border-style:dotted;background:transparent">
    <div class="label" style="margin-bottom:10px">+ Outside work — class, run, game, anything</div>
    <input id="adWhat" style="width:100%;background:transparent;border:none;border-bottom:2px solid var(--ctrl);color:var(--bone);font:16px var(--fbody);outline:none;padding:8px 0;margin-bottom:10px" placeholder="e.g. jiu jitsu, 5k, pickup ball">
    <div style="display:flex;gap:10px;align-items:center">
      <input id="adMin" inputmode="numeric" placeholder="MIN" size="4" style="width:88px;flex:none;min-width:0;background:transparent;border:none;border-bottom:2px solid var(--ctrl);color:var(--bone);font-family:var(--fnum);font-weight:900;font-size:22px;text-align:center;outline:none;padding:8px 0">
      <button class="btn small" style="flex:1;margin:0" onclick="logAdhoc()">Log it</button></div>
    <button class="btn small" style="width:100%;margin:12px 0 0" onclick="$('classIn').click()">+ Snap the board — whiteboard / class screenshot</button>
    <input type="file" id="classIn" accept="image/*" multiple style="display:none" onchange="gotClass(this)">
    ${j('classq',[]).filter(q=>q.date===today()).map(()=>`<div class="label" style="margin-top:10px">Reading the board. It logs itself in about 5 minutes.</div>`).join('')}
    ${list.map(a=>`<div class="statrow"><span>${esc(a.what)}</span><span class="label" style="font-size:11px">${a.min} min${a.synced?' · Sent':' · Queued'}</span></div>`).join('')}</div>`;
}
async function logAdhoc(){
  const min=parseInt($('adMin').value);
  if(!min){$('adMin').focus();return}
  const what=$('adWhat').value.trim()||'Outside work';
  const k='adhoc:'+today();
  const list=j(k,[]);list.push({min,what,t:what+'|'+min,synced:false});sv(k,list);
  toastMsg(min>=(window.SCORING?SCORING.T.adhocMinMinutes:20)?'COUNTS AS A SESSION. BANKED.':'LOGGED. SHORT OF A SESSION.');
  route();
  await queuePost('adhoc',{sessionId:'adhoc',log:{type:'adhoc-session',date:today(),minutes:min,what}},{store:k,t:what+'|'+min});
  recomputeToday();
}
/* class-board screenshot lane — snap the whiteboard / a SugarWOD shot, the coach reads it
   into an ad-hoc entry (what + minutes) and it scores the day like any outside work */
async function gotClass(input){
  const files=[...input.files];if(!files.length)return;
  const c=cfg();
  if(!c){alert('Connect first (Today tab) — photo can\'t upload.');return}
  const [endpoint,token]=c;
  const note=prompt('Your score / time? (optional)')||'';
  const group=mkey(`class/${today()}-${Date.now()}`);
  try{
    let firstKey=null;
    for(let i=0;i<files.length;i++){
      const f=files[i];
      const key=`${group}/p${i+1}.${fileExt(f,'jpg')}`;
      const res=await fetch(endpoint+'/upload?key='+encodeURIComponent(key),{method:'POST',
        headers:{'Authorization':'Bearer '+token,'Content-Type':f.type||'image/jpeg'},body:f});
      const rj=res.ok?await res.json():null;
      if(!(rj&&rj.size===f.size))throw new Error('upload failed');
      if(!firstKey)firstKey=rj.key||key;
    }
    if(note){
      await fetch(endpoint+'/upload?key='+encodeURIComponent(group+'/note.txt'),{method:'POST',
        headers:{'Authorization':'Bearer '+token,'Content-Type':'text/plain'},body:note});
    }
    const q=j('classq',[]);q.push({key:firstKey,date:today()});sv('classq',q);
    toastMsg('BOARD SENT. COACH IS READING IT.');
    route();pollClass();
  }catch(e){alert('Upload failed — try again.')}
}
async function checkClassQueue(){
  const q=j('classq',[]);const c=cfg();
  if(!q.length||!c)return false;
  const [endpoint,token]=c;
  try{
    const fb=await fetch(endpoint+'/feedback',{headers:{'Authorization':'Bearer '+token}}).then(r=>r.json());
    let changed=false;const remain=[];
    for(const it of q){
      const f=fb[it.key];
      if(!f){remain.push(it);continue}
      try{
        const m=JSON.parse(f.notes.match(/\{.*\}/s)[0]);
        const min=parseInt(m.minutes)||0,what=(m.what||'').trim();
        if(min>0&&what){
          const k='adhoc:'+it.date,list=j(k,[]),t=what+'|'+min;
          if(!list.some(a=>a.t===t)){
            list.push({min,what,t,synced:false});sv(k,list);
            queuePost('adhoc',{sessionId:'adhoc',log:{type:'adhoc-session',date:it.date,minutes:min,what,note:m.note||''}},{store:k,t});
          }
          toastMsg(min>=(window.SCORING?SCORING.T.adhocMinMinutes:20)?'BOARD LOGGED. COUNTS AS A SESSION.':'BOARD LOGGED. SHORT OF A SESSION.');
        }else{
          // coach couldn't read a workout out of it — drop it, don't poll forever
          toastMsg(m.note||'Couldn\'t read the board. Log it by hand.');
        }
        changed=true;
      }catch(e){remain.push(it)}
    }
    sv('classq',remain);
    if(changed){recomputeToday();if(view==='today')route()}
    return changed;
  }catch(e){return false}
}
let classTimer=null;
function pollClass(){
  clearInterval(classTimer);
  classTimer=setInterval(async()=>{
    if(!j('classq',[]).length){clearInterval(classTimer);return}
    await checkClassQueue();
  },20000);
}
function requestsCard(){
  const reqs=j('movereqs',[]);
  return `<div class="card" style="border-style:dotted;background:transparent">
    <div class="label" style="margin-bottom:10px">+ Request a movement</div>
    <div style="display:flex;gap:10px">
      <input id="mreq" style="flex:1;background:transparent;border:none;border-bottom:2px solid var(--ctrl);color:var(--bone);font:16px var(--fbody);outline:none;padding:8px 0" placeholder="e.g. farmer carries, sled pushes">
      <button class="go head" style="border:2px solid var(--ctrl);padding:0 18px;min-height:48px" onclick="sendReq()">Send</button></div>
    ${reqs.map(r=>`<div class="statrow"><span>${esc(r.t)}</span><span class="label" style="font-size:11px">${esc(r.d)}${r.synced?' · Sent':' · Queued'}</span></div>`).join('')}</div>`;
}
async function sendReq(){
  const t=$('mreq').value.trim();if(!t)return;
  const reqs=j('movereqs',[]);
  reqs.push({t,d:today(),synced:false});sv('movereqs',reqs);
  render();
  await queuePost('movereq',{sessionId:'movement-request',log:{type:'movement-request',date:today(),request:t}},{store:'movereqs',t});
}
function scale(k,sel){let s='';for(let i=1;i<=10;i++)s+=`<button class="${sel===i?'sel':''}" onclick="pick('${k}',${i})">${i}</button>`;return s}
function pick(k,v){log[S.id][k]=v;store.save(log);if(hasLoggedWork(log[S.id]))autoSync();render()}
function reveal(){log[S.id].revealed=true;log[S.id].revealedAt=new Date().toISOString();store.save(log);render()}
const DRAFTS=j('setdrafts',{}); // typed-but-not-logged values survive rerenders (film uploads, unit toggles)
function draft(el){DRAFTS[`${S.id}:${unit()}:${el.id}`]=el.value;sv('setdrafts',DRAFTS)}
function logSet(bid,i){
  const bl=log[S.id].blocks[bid];
  const r=$(`r_${bid}_${i}`).value.trim();
  if(!Number.isInteger(Number(r))||Number(r)<=0){toastMsg('Enter a positive whole number of reps.');$(`r_${bid}_${i}`).focus();return}
  if(!validWeight($(`w_${bid}_${i}`).value))return;
  if(!r){$(`r_${bid}_${i}`).focus();return} // no reps = not a set; weight may be blank (bodyweight moves)
  bl.sets[i]={w:$(`w_${bid}_${i}`).value.trim(),u:unit(),r,done:true,at:new Date().toISOString()};
  delete DRAFTS[`w_${bid}_${i}`];delete DRAFTS[`r_${bid}_${i}`];
  const lb=Math.round(setLbs(bl.sets[i])*(parseFloat(r)||0));
  toastMsg('Set saved');
  advanceExercise(bid);clearBlockDrafts(bid,i);store.save(log);autoSync();startTimer(restFor(blocksOf(S).find(b=>b.id===bid)));render();
}
function logCheck(bid){
  const bl=log[S.id].blocks[bid];
  const d=bl.sets[0];
  bl.sets[0]=d&&d.done?undefined:{done:true,at:new Date().toISOString()}; // tappable both ways
  if(!bl.sets[0])bl.sets=[];
  advanceExercise(bid);store.save(log);autoSync();render();
}
function logWork(bid,i){
  const b=blocksOf(S).find(x=>x.id===bid);
  if(!validWeight($(`w_${bid}_${i}`).value))return;
  const bl=log[S.id].blocks[bid];
  bl.sets[i]={w:$(`w_${bid}_${i}`).value.trim(),u:unit(),done:true,at:new Date().toISOString()};
  delete DRAFTS[`w_${bid}_${i}`];
  advanceExercise(bid);clearBlockDrafts(bid,i);store.save(log);autoSync();startTimer(restFor(b));render();
}
// time entry: digits only, first two = minutes — typing 0834 renders 08:34 live
function maskTime(v){
  const d=v.replace(/\D/g,'').slice(0,4);
  return d.length>2?d.slice(0,2)+':'+d.slice(2):d;
}
function timeIn(el){el.value=maskTime(el.value);draft(el)}
function logTimed(bid){
  const bl=log[S.id].blocks[bid];
  const b=blocksOf(S).find(x=>x.id===bid);
  let t=$(`t_${bid}`).value.trim();
  if(!t){$(`t_${bid}`).focus();return}
  if(((b&&b.metric)||'min')==='min')t=maskTime(t);
  bl.sets[0]={time:t,metric:(b&&b.metric)||'min',done:true,at:new Date().toISOString()};
  clearDraft(`t_${bid}`);
  advanceExercise(bid);store.save(log);autoSync();render();
}
function logMeasure(bid){
  const b=blocksOf(S).find(x=>x.id===bid);
  const d={done:true,at:new Date().toISOString()};
  for(const m of (b.measures||[])){d[m.id]=$(`m_${bid}_${m.id}`).value;clearDraft(`m_${bid}_${m.id}`)}
  log[S.id].blocks[bid].sets[0]=d;
  advanceExercise(bid);store.save(log);autoSync();render();
}
/* ---------- OUTBOX (every write survives a dead zone; retried until 2xx) ---------- */
function outbox(){return j('outbox',[])}
let obSeq=0;
function queuePost(kind,body,mark,route,defer=false){
  const ob=outbox();
  // one queued entry per session log — newer snapshot replaces older; scores dedupe per day
  const eid=kind==='session'?'s:'+body.sessionId:kind==='score'?'sc:'+body.day:kind+':'+Date.now()+':'+Math.random().toString(36).slice(2,7);
  const i=ob.findIndex(e=>e.id===eid);
  const entry={id:eid,body,v:Date.now()+(++obSeq/1000),mark,route};
  if(i>=0)ob[i]=entry;else ob.push(entry);
  sv('outbox',ob);
  if(defer)return;
  return flushOutbox();
}
function markSynced(mark){ // flip the local record's QUEUED tag only after the server said 2xx
  if(!mark)return;
  const list=j(mark.store,[]);
  const it=list.find(x=>x.t===mark.t&&!x.synced);
  if(it){it.synced=true;sv(mark.store,list);if((mark.store==='movereqs'&&view==='today')||(mark.store==='gearnotes'&&view==='gear'))route()}
}
// A send that never settles (iOS suspending the app mid-request) must not block every later
// attempt, so the lock is a start time that expires, each request has a timeout, and anything
// still queued after a pass is retried on a timer instead of waiting for the next tap.
let flushingAt=0,flushRun=0,flushAC=null,retryT=null,retryN=0,lastSyncErr='',parkedN=0;
const SEND_TIMEOUT=20000,LOCK_EXPIRES=45000,RETRY_STEPS=[5000,15000,60000,300000];
function sendWithTimeout(url,opts){
  if(typeof AbortController==='undefined')return fetch(url,opts);
  const ac=flushAC=new AbortController(),t=setTimeout(()=>ac.abort(),SEND_TIMEOUT);
  return fetch(url,{...opts,signal:ac.signal}).finally(()=>clearTimeout(t));
}
function scheduleRetry(){
  clearTimeout(retryT);retryT=null;
  if(!cfg()||!outbox().length){retryN=0;return}
  retryT=setTimeout(()=>{retryT=null;flushOutbox()},RETRY_STEPS[Math.min(retryN++,RETRY_STEPS.length-1)]);
}
async function retrySync(){
  if(!cfg()){toastMsg('Sync is not set up on this phone. Your sets are saved here.',1);return}
  if(!outbox().length){toastMsg(S&&!log[S.id]?.synced&&j('outbox_dead',[]).some(e=>e.body?.sessionId===S.id)?'The server refused this workout. It is still saved on this phone.':'Nothing is waiting to sync.',1);return}
  // never post over a live send: the same entry would go twice, or an older copy could land last
  if(flushingAt&&Date.now()-flushingAt<LOCK_EXPIRES){toastMsg('Already sending. Your sets are saved here.',1);return}
  const parked0=parkedN;retryN=0;toastMsg('Trying to sync…',1);await flushOutbox();
  if(parkedN>parked0)toastMsg('The server refused this entry. Your sets are still saved on this phone.',1);
  else if(!outbox().length)toastMsg('Synced.');
  else toastMsg(lastSyncErr==='401'?'This phone’s sync key was not accepted. Your sets are saved here.':lastSyncErr==='server'?'Server error. Your sets are saved here and will retry.':'No answer from the server. Your sets are saved here and will retry.',1);
}
async function flushOutbox(depth=0){
  if(flushingAt&&Date.now()-flushingAt<LOCK_EXPIRES)return;const c=cfg();if(!c)return;
  const run=++flushRun;flushingAt=Date.now();
  if(flushAC){const old=flushAC;flushAC=null;old.abort()} // a pass that outlived its lock must not land its request late
  const passStart=Date.now();
  const [endpoint,token]=c;
  try{
    for(const e of outbox()){
      if(run!==flushRun)return; // superseded: the newer pass owns the queue
      if(!outbox().some(x=>x.id===e.id&&x.v===e.v))continue; // sent or replaced since this pass read the queue
      flushingAt=Date.now(); // the lock covers one send, not the whole pass
      try{
        const res=await sendWithTimeout(endpoint+(e.route||'/log'),{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},
          body:JSON.stringify(e.body)});
        if(!res.ok){
          if(run!==flushRun)return;
          lastSyncErr=res.status===401?'401':res.status>=500?'server':'';
          // 4xx = the server will NEVER take this entry — park it so it can't poison the
          // queue forever. 401 excepted (fresh player tokens can lag ~60s in KV). 5xx retries.
          if(res.status>=400&&res.status<500&&res.status!==401){
            parkedN++;sv('outbox_dead',[...j('outbox_dead',[]),{...e,status:res.status,diedAt:Date.now()}].slice(-20));
            sv('outbox',outbox().filter(x=>!(x.id===e.id&&x.v===e.v)));
          }
          continue;
        }
        // remove ONLY the exact version we sent — if Finish replaced this entry mid-flight, the newer snapshot survives
        sv('outbox',outbox().filter(x=>!(x.id===e.id&&x.v===e.v)));
        lastSyncErr='';
        markSynced(e.mark);
        if(e.body.sessionId&&e.body.log&&log[e.body.sessionId]&&!outbox().some(x=>x.id===e.id)){
          log[e.body.sessionId].synced=true;store.save(log);
          updateSaveState();
        }
        if(run!==flushRun)return; // the answer still counted; the newer pass carries on
      }catch(err){if(run!==flushRun)return;lastSyncErr='network'/* no answer, keep it queued */}
    }
  }finally{if(run===flushRun){flushingAt=0;updateSaveState()}}
  if(run!==flushRun)return;
  // work that arrived during the pass gets one immediate follow-up flush
  if(depth<1&&outbox().some(x=>x.v>=passStart))await flushOutbox(depth+1);
  if(depth<1)scheduleRetry();
}
addEventListener('online',()=>flushOutbox());
addEventListener('pageshow',()=>flushOutbox());
document.addEventListener('visibilitychange',()=>{if(!document.hidden){
  flushOutbox();
  // the radio is often not back yet on the first tick after a resume
  setTimeout(()=>{if(outbox().length){retryN=0;flushOutbox()}},2500);
  // iOS keeps a suspended PWA alive across midnight — resumed on a NEW local day, re-pick
  if(shouldReload())init();
  // iOS also freezes the feedback polls on background — restart any with work still queued
  // (suggest picks that landed while suspended were otherwise never fetched; 8/8 bit Patrick)
  if(j('suggestq',[]).length)pollSuggest();
  if(j('mealq',[]).length)pollMeals();
  if(j('classq',[]).length)pollClass();
}});
let autoT=null;
function autoSync(){
  if(!S)return;
  const L=log[S.id];L.synced=false;L.updatedAt=new Date().toISOString();store.save(log);
  // Queue synchronously before any network work. Closing the app cannot lose the pending save.
  queuePost('session',{type:'session-log',sessionId:S.id,definition:S.extra?S:undefined,log:{...L,partial:!L.completed}},null,null,true);
  clearTimeout(autoT);autoT=setTimeout(flushOutbox,500);
  updateSaveState();
}

function skipBlock(bid){

  log[S.id].blocks[bid].skipped=true;store.save(log);advanceExercise(bid);toastMsg('Exercise skipped. Tap it to add it back.');
  autoSync(); // skips matter to programming — get them on the wire like any set
  render();
}
let tFin=null; // pending 'time is up' cleanup, cancelled when a new rest starts
let tEnd=0; // wall-clock deadline — survives iOS suspending the PWA mid-rest
function startTimer(n){n=Number(n);if(!n||n<0){stopTimer();return}clearTimeout(tFin);tTotal=n;tEnd=Date.now()+n*1000;const T=$('timer');T.classList.add('on');T.classList.remove('fin');document.body.classList.add('resting');tick();clearInterval(tint);tint=setInterval(tick,1000)}
function bump30(){tEnd+=30000;tTotal+=30;$('timer').classList.remove('fin');tick()}
function tick(){
  const sec=Math.round((tEnd-Date.now())/1000);
  if(sec<=0){ // time — flip the sheet pine, buzz, then clear
    clearInterval(tint);
    $('tval').textContent='0:00';$('timer').classList.add('fin');
    if(navigator.vibrate)navigator.vibrate([180,80,180]);
    clearTimeout(tFin);tFin=setTimeout(()=>{$('timer').classList.remove('fin');stopTimer()},1800);
    return;
  }
  $('tval').textContent=Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0');
  $('tdrain').style.width=(100*(1-sec/tTotal))+'%';
}
function stopTimer(){clearInterval(tint);clearTimeout(tFin);$('timer').classList.remove('on');document.body.classList.remove('resting')}
function film(bid){$(`f_${bid}`).click()}
function fileExt(f,fallback){
  const byType={'image/jpeg':'jpg','image/png':'png','image/heic':'heic','image/heif':'heif','image/webp':'webp','video/quicktime':'mov','video/mp4':'mp4'}[f.type];
  const byName=(f.name&&f.name.includes('.'))?f.name.split('.').pop().toLowerCase():null;
  return byType||byName||fallback;
}
async function gotClip(bid,input){
  const f=input.files[0];if(!f)return;
  const bl=log[S.id].blocks[bid];
  bl.uploading=true;bl.uploadError=false;store.save(log);render();
  const c=cfg();
  if(!c){bl.uploading=false;bl.uploadError=true;store.save(log);render();return}
  const [endpoint,token]=c;
  try{
    const n=(bl.uploads||[]).length+1;
    const isImg=(f.type||'').startsWith('image');
    if(!f.size)throw new Error('empty file');
    const key=mkey(`${S.id}/${bid}-clip${n}-${Date.now()}.${fileExt(f,isImg?'jpg':'mov')}`);
    // File streams as the request body — no ArrayBuffer copy (a 4K clip would double in memory and can kill the PWA)
    const res=await fetch(endpoint+'/upload?key='+encodeURIComponent(key),{method:'POST',
      headers:{'Authorization':'Bearer '+token,'Content-Type':f.type||(isImg?'image/jpeg':'video/quicktime')},body:f});
    const rj=res.ok?await res.json():null;
    if(rj&&rj.size===f.size){(bl.uploads=bl.uploads||[]).push(rj.key||key)}
    else bl.uploadError=true;
  }catch(e){bl.uploadError=true}
  bl.uploading=false;store.save(log);render();
}
async function finish(confirmed=false){
  const L=log[S.id];
  const anyDone=Object.values(L.blocks).some(bl=>(bl.sets||[]).some(s=>s&&s.done));

  const remaining=blocksOf(S).reduce((n,b)=>n+(L.blocks[b.id].skipped?0:Math.max(0,blockTotal(b)-L.blocks[b.id].sets.filter(st=>st?.done).length)),0);
  if(!confirmed&&(!anyDone||remaining)){
    $('finishConfirm').innerHTML=`<div class="finish-confirm"><p>${anyDone?`${remaining} sets remaining. Save what you’ve logged?`:'No sets logged yet. Save an empty workout?'}</p><button class="btn primary" onclick="finish(true)">Save & finish</button><button class="btn small" onclick="$('finishConfirm').innerHTML=''">Keep training</button></div>`;
    $('finishConfirm').scrollIntoView?.({block:'nearest',behavior:'smooth'});return;
  }
  clearTimeout(autoT); // delayed partial autosave must not fire after the final log
  L.completed=true;L.completedAt=new Date().toISOString();L.synced=false;stopTimer();
  L.notes=$('notes')?$('notes').value:L.notes;
  store.save(log);
  const ds=computeDayScore();
  if(ds){L.dayScore=ds.score.total;L.dayScoreDay=ds.day;store.save(log);postScore(ds)}
  sync();renderDone();
  if(navigator.vibrate)navigator.vibrate([60,40,120]);
}
function unfinish(){ // 10-min undo window for a fat-fingered FINISH
  const L=log[S.id];L.completed=false;delete L.completedAt;L.synced=false;
  store.save(log);autoSync();render();
}
function sessionStats(L){
  let vol=0;
  for(const bid in L.blocks)for(const st of (L.blocks[bid].sets||[])){
    const w=setLbs(st),r=parseFloat(st&&st.r);
    if(w&&r)vol+=w*r;
  }
  let dur=null;
  if(L.revealedAt&&L.completedAt)dur=Math.round((new Date(L.completedAt)-new Date(L.revealedAt))/60000);
  return {vol,dur};
}
function renderDone(){
  const L=log[S.id],{vol,dur}=sessionStats(L);
  const count=Object.values(L.blocks).reduce((n,b)=>n+b.sets.filter(st=>st?.done).length,0);
  $('app').innerHTML=pageHeading('SUMMARY','Workout complete')+`<section class="completion-card"><span class="completion-check">✓</span><h2>${esc(sessionTitle(S))}</h2><div class="completion-stats"><div><strong>${count}</strong><span>sets logged</span></div><div><strong>${dur??'–'}</strong><span>minutes</span></div><div><strong>${Math.round(vol).toLocaleString()}</strong><span>lb total volume</span></div></div><button id="saveState" class="save-state" onclick="retrySync()">${syncLabel()}</button></section>${weekCard()}<button class="btn primary" onclick="go('progress')">View progress →</button><button class="btn small" onclick="go('home')">Back to Today</button>${(L.completedAt&&Date.now()-new Date(L.completedAt)<600000)?'<button class="text-button centered" onclick="unfinish()">Reopen workout to make a correction</button>':''}`;
}

async function sync(){
  await queuePost('session',{type:'session-log',sessionId:S.id,definition:S.extra?S:undefined,log:log[S.id]});
}
/* ---------- THE GAME — IRON CIRCUIT core (loadout receipt, scoring, rivalry, trophies) ---------- */
function toastMsg(t,long){const el=$('toast');el.textContent=t;el.classList.remove('on','long');void el.offsetWidth;el.classList.add('on');if(long)el.classList.add('long')}
// LOADOUT RECEIPT — volume restamped as real-world objects (design-pack OBJECT_SYSTEM.md).
// Reference weights are round game values, not claims about specific models.
const OBJECTS=[
  ['safe-500','CAST-IRON SAFE','SAFES',500],['piano-700','CONCERT PIANO','PIANOS',700],
  ['vending-900','LOADED VENDING MACHINE','VENDING MACHINES',900],['gold-1000','36 GOLD BARS','GOLD STACKS',1000],
  ['motorcycle-1200','FULL-DRESS TOURING BIKE','TOURING BIKES',1200],['dragster-1800','DRAGSTER','DRAGSTERS',1800],
  ['sedan-3200','SPORT SEDAN','SEDANS',3200],['pickup-4800','FULL-SIZE PICKUP','PICKUPS',4800],
  ['armored-suv-6500','ARMORED SUV','ARMORED SUVS',6500],['container-8500','EMPTY 20-FT CONTAINER','CONTAINERS',8500],
  ['monster-truck-12000','MONSTER TRUCK','MONSTER TRUCKS',12000],['city-bus-28000','CITY BUS','CITY BUSES',28000]
];
function pickLoadout(vol){ // largest object with vol >= .85w; count 2-9 else promote; greedy mixed tail
  if(!vol||vol<400)return null;
  let pick=null;
  for(const o of OBJECTS)if(vol>=o[3]*0.85)pick=o;
  if(!pick)return null;
  // if count would exceed 9, promote to the next object up when one exists
  let i=OBJECTS.indexOf(pick);
  while(i<OBJECTS.length-1&&vol/OBJECTS[i][3]>9)i++;
  pick=OBJECTS[i];
  const items=[];let rem=vol;
  const n=Math.max(1,Math.floor(rem/pick[3]));
  items.push({o:pick,n});rem-=n*pick[3];
  // one greedy tail object keeps the story honest without absurd decimals (max 3 objects incl. leftover chip)
  for(let k=OBJECTS.indexOf(pick)-1;k>=0&&items.length<2;k--){
    const m=Math.floor(rem/OBJECTS[k][3]);
    if(m>=1){items.push({o:OBJECTS[k],n:m});rem-=m*OBJECTS[k][3];break}
  }
  return {items,leftover:Math.round(rem)};
}
function loadoutStamp(vol){
  const L=pickLoadout(vol);
  if(!L)return vol?`<hr class="dotted"><div class="label">TOTAL IRON: ${both(vol)} — not even a safe. Move more shit.</div>`:'';
  const top=L.items[0];
  return `<div class="lreceipt">
    <div class="object"><img src="assets/objects/${top.o[0]}.svg" alt="Pixel art ${esc(top.o[1].toLowerCase())}">
      <div class="equiv">You lifted<strong>${top.n} ${esc(top.n===1?top.o[1]:top.o[2])}</strong><span class="exact">${esc(both(vol))} TOTAL IRON</span></div></div>
    <div class="lchips">${L.items.map(x=>`<span><b>${x.n}</b> ${esc(x.n===1?x.o[1]:x.o[2])}</span>`).join('')}
      ${L.leftover>40?`<span><b>${L.leftover}</b> LB LEFT OVER</span>`:''}</div></div>`;
}
// benchmark shit-talk on the DONE screen — real numbers only (game/benchmarks.js, verified-only)
function benchTalkFor(L){
  if(!window.BENCHTALK||!S)return '';
  const lines=[];
  for(const b of blocksOf(S)){
    const bl=L.blocks[b.id];if(!bl)continue;
    const name=b.name.toLowerCase();
    if(/deadlift/.test(name)){
      let best=0;for(const st of (bl.sets||[]))best=Math.max(best,setLbs(st));
      if(best)lines.push(BENCHTALK.bestLine('deadlift_1rm_lb',best));
    }else if(/push-?up/.test(name)){
      let reps=0;for(const st of (bl.sets||[]))reps=Math.max(reps,parseInt(st&&st.r)||0);
      if(reps)lines.push(BENCHTALK.bestLine('pushups_2min',reps));
    }else if(/pull-?up|chin-?up/.test(name)){
      let reps=0;for(const st of (bl.sets||[]))reps=Math.max(reps,parseInt(st&&st.r)||0);
      if(reps)lines.push(BENCHTALK.bestLine('pullups_max',reps));
    }else if(/sit-?up/.test(name)){
      let reps=0;for(const st of (bl.sets||[]))reps=Math.max(reps,parseInt(st&&st.r)||0);
      if(reps)lines.push(BENCHTALK.bestLine('situps_2min',reps));
    }
  }
  const good=lines.filter(Boolean);
  if(!good.length)return '';
  return `<div class="talk"><b>VS THE PROS</b>${good.map(esc).join('<br>')}</div>`;
}
/* day score — engine in game/scoring.js; history built from local completed sessions */
function hardMinutesOf(L,sess){
  let min=0;
  for(const b of blocksOf(sess)){
    const bl=L.blocks[b.id];if(!bl||!bl.sets[0]||!bl.sets[0].done)continue;
    if(b.type==='timed'&&(b.metric||'min')==='min'){
      const t=String(bl.sets[0].time||'').split(':');
      if(t.length===2)min+=parseInt(t[0])+parseInt(t[1])/60;
      else if(t.length===1&&parseInt(t[0]))min+=parseInt(t[0]); // colon-less entry = whole minutes
    }
  }
  return Math.round(min);
}
function dayHistory(beforeDate){
  const hist=[];
  for(const s of ALLSESS){
    const L2=log[s.id];
    if(!L2||!L2.completed||!L2.completedAt)continue;
    if(L2.completedAt.slice(0,10)>=beforeDate)continue;
    const {vol}=sessionStats(L2);
    hist.push({workUnits:SCORING?SCORING.workUnits({volumeLb:vol,hardMinutes:hardMinutesOf(L2,s)}):0});
  }
  return hist;
}
function localDate(iso){if(/^\d{4}-\d{2}-\d{2}$/.test(iso))return iso;const d=new Date(iso);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
function sessionsForDay(d){return ALLSESS.map(s=>({s,L:log[s.id]})).filter(x=>x.L&&x.L.completed&&x.L.completedAt&&localDate(x.L.completedAt)===d)}
function sessionForDay(d){ // the completed session filed under LOCAL date d, if any
  for(const s of ALLSESS){
    const L=log[s.id];
    if(L&&L.completed&&L.completedAt&&localDate(L.completedAt)===d)return{s,L};
  }
  return null;
}
// today's whole picture: programmed session + ad-hoc work + fuel. Called at finish AND
// whenever fuel/ad-hoc changes, so rest days and late meals still move the board.
function computeDayScore(){
  if(!window.SCORING)return null;
  const d=today(); // LOCAL date — completedAt is UTC and files evening sessions under tomorrow
  const all=sessionsForDay(d),done=all[0]||null; // two workouts in one day both count
  const ad=j('adhoc:'+d,[]);
  const f=j('fuel:'+d,{g:0,items:[]});
  if(!done&&!ad.length&&!f.g)return null; // nothing happened yet — nothing to post
  const adMin=ad.reduce((s,a)=>s+(a.min||0),0);
  const vol=all.reduce((n,x)=>n+sessionStats(x.L).vol,0)+ad.reduce((s,a)=>s+(a.vol||0),0);
  const hard=all.reduce((n,x)=>n+hardMinutesOf(x.L,x.s),0)+adMin;
  const weights=j('weights',[]);
  const bw=weights.length?weights[weights.length-1].w:null;
  const P=prof();
  const s=SCORING.dayScore({
    session:{completed:!!done,adhocMinutes:adMin},
    food:{planMet:f.g>=P.foodTarget},
    today:{volumeLb:vol,hardMinutes:hard},
    profile:{bodyweightLb:bw,age:P.age},
    history:dayHistory(d),
    extras:{}
  });
  return {day:d,score:s};
}
function recomputeToday(){const ds=computeDayScore();if(ds)postScore(ds)}
function postScore(ds){
  if(!ds)return;
  const scores=j('dayscores',{});
  scores[ds.day]={total:ds.score.total,parts:ds.score.parts,workUnits:ds.score.workUnits};
  sv('dayscores',scores);
  queuePost('score',{day:ds.day,score:scores[ds.day]},null,'/score');
}
/* ---------- ONBOARDING — first run for a new player ("create your fighter") ----------
   Runs once, after connect, when /me says the profile isn't onboarded. Captures the intake
   the COACH needs to program for them (nobody inherits Patrick's numbers), writes it to the
   worker profile, and posts an intake record down the pipe so the coach loop can build
   their first block. Patrick is admin — he only sees this if his own profile lacks the flag. */
const OBQ=[
  {k:'name', t:'What should we call you?', sub:'Your name in the training group.', type:'text', ph:'Mike'},
  {k:'stats', t:'Training profile', sub:'Used for your training profile and scoring.', type:'stats'},
  {k:'daysPerWeek', t:'Training days per week', sub:'How many days can you regularly train each week?', type:'pick',
   opts:[['2','2 DAYS'],['3','3 DAYS'],['4','4 DAYS'],['5','5 DAYS'],['6','6 DAYS']]},
  {k:'equipment', t:'Where you train', sub:'Decides what can be programmed.', type:'pick',
   opts:[['commercial gym','FULL GYM'],['home gym','HOME GYM'],['minimal','MINIMAL / TRAVEL'],['crossfit box','CROSSFIT BOX']]},
  {k:'goal', t:'What you’re working toward', sub:'This determines the balance of strength training and conditioning.', type:'pick',
   opts:[['size','BUILD MUSCLE'],['engine','BUILD ENGINE'],['both','BOTH'],['lean','LEAN OUT']]},
  {k:'experience', t:'Your training experience', sub:'Your experience helps determine the starting exercises and workload.', type:'pick',
   opts:[['new','NEW TO LIFTING'],['returning','COMING BACK'],['experienced','EXPERIENCED'],['athlete','COMPETED BEFORE']]},
  {k:'limits', t:'Anything to work around?', sub:'Anything that hurts, anything a doctor told you not to do. Blank if none.', type:'area', ph:'e.g. bad right shoulder, no overhead pressing'},
  {k:'foodTarget', t:'Your protein target', sub:'Calculated from your bodyweight. Change it if you want.', type:'protein'},
];
let OBI=0;
function ob(){return j('obdraft',{})}
function obSet(k,v){const d=ob();d[k]=v;sv('obdraft',d)}
let OBFORCE=false; // set when re-running setup deliberately from Progress
function obNeeded(){ // has the connected player finished intake?
  if(OBFORCE)return true;
  const m=me();
  if(m.admin)return false; // the coach's plan lives in the vault — never block him with intake
  return !!cfg() && !(m.profile&&m.profile.onboarded);
}
function startOnboard(){OBFORCE=true;OBI=0;const m=me();sv('obdraft',{...(m.profile||{}),name:m.name});route()}
function renderOnboard(){
  const d=ob(), q=OBQ[OBI], last=OBI===OBQ.length-1;
  const dots=OBQ.map((_,i)=>`<span style="width:${i===OBI?'22px':'10px'};height:10px;background:${i<=OBI?'var(--volt)':'var(--line2)'};border:2px solid #000;display:inline-block"></span>`).join('');
  let body='';
  if(q.type==='text'){
    body=`<input id="obv" value="${esc(d.name??me().name??'')}" placeholder="${esc(q.ph||'')}" style="width:100%;background:transparent;border:none;border-bottom:3px solid var(--ctrl);color:var(--bone);font-family:var(--fhead);font-weight:900;font-style:italic;font-size:30px;text-transform:uppercase;outline:none;padding:10px 0">`;
  }else if(q.type==='area'){
    body=`<textarea id="obv" placeholder="${esc(q.ph||'')}" style="min-height:90px">${esc(d.limits||'')}</textarea>`;
  }else if(q.type==='stats'){
    body=`<div style="display:flex;gap:12px">
      <div style="flex:1"><div class="label">AGE</div>
        <input id="obAge" inputmode="numeric" value="${esc(d.age??'')}" style="width:100%;background:transparent;border:none;border-bottom:3px solid var(--ctrl);color:var(--bone);font-family:var(--fnum);font-weight:900;font-size:34px;text-align:center;outline:none;padding:6px 0"></div>
      <div style="flex:1"><div class="label">BODYWEIGHT (LB)</div>
        <input id="obBw" inputmode="decimal" value="${esc(d.bodyweightLb??'')}" style="width:100%;background:transparent;border:none;border-bottom:3px solid var(--ctrl);color:var(--bone);font-family:var(--fnum);font-weight:900;font-size:34px;text-align:center;outline:none;padding:6px 0"></div></div>
      <div class="label" style="margin-top:18px">SEX — used for load and nutrition norms</div>
      <div class="segs" style="margin-top:8px">${[['m','MALE'],['f','FEMALE'],['x','SKIP']].map(([v,l])=>`<button class="${(d.sex||'')===v?'on':''}" onclick="obSet('sex','${v}');renderOnboard()">${l}</button>`).join('')}</div>`;
  }else if(q.type==='pick'){
    body=q.opts.map(([v,l])=>`<button class="btn ${d[q.k]===v?'primary':''}" style="margin-bottom:10px" onclick="obSet('${q.k}','${v}');renderOnboard()">${l}</button>`).join('');
  }else if(q.type==='protein'){
    const bw=parseFloat(d.bodyweightLb)||0;
    const sug=bw?Math.round(bw*0.8/5)*5:140; // ~1.75 g/kg
    if(d.foodTarget==null)obSet('foodTarget',sug);
    const cur=ob().foodTarget??sug;
    body=`<div style="text-align:center">
      <input id="obv" inputmode="numeric" value="${esc(cur)}" style="width:190px;background:transparent;border:none;border-bottom:3px solid var(--ctrl);color:var(--volt);font-family:var(--fnum);font-weight:900;font-style:italic;font-size:64px;text-align:center;outline:none;padding:6px 0">
      <div class="label" style="margin-top:8px">GRAMS OF PROTEIN A DAY</div>
      ${bw?`<div class="label" style="margin-top:14px;color:var(--dim)">${sug} suggested for ${Math.round(bw)} lb. Floor gets set at ${Math.round(sug*0.7)}.</div>`:''}</div>`;
  }
  $('app').innerHTML=`<div style="padding:6px 0 14px;text-align:center">
      <div class="pix" style="font-size:11px">Training profile</div>
      <div style="margin-top:12px;display:flex;gap:5px;justify-content:center">${dots}</div></div>
    <div class="card">
      <h1 style="font-size:28px;margin:0 0 6px">${q.t}</h1>
      <p style="color:var(--dim);font-size:14px;margin:0 0 18px">${q.sub}</p>
      ${body}</div>
    <button class="btn primary" onclick="obNext()">${last?'Save profile':'Continue'}</button>
    ${OBI>0?`<button class="btn small" onclick="OBI--;renderOnboard()">BACK</button>`:''}`;
}
function obNext(){
  const q=OBQ[OBI];
  if(q.type==='text'){const v=($('obv').value||'').trim();if(!v){$('obv').focus();return}obSet('name',v)}
  if(q.type==='area')obSet('limits',($('obv').value||'').trim());
  if(q.type==='protein'){const v=parseInt($('obv').value);if(!v){$('obv').focus();return}obSet('foodTarget',v)}
  if(q.type==='stats'){
    const a=parseInt($('obAge').value),b=parseFloat($('obBw').value);
    if(!a||!b){( !a?$('obAge'):$('obBw')).focus();return}
    obSet('age',a);obSet('bodyweightLb',b);
  }
  if(q.type==='pick'&&!ob()[q.k])return; // must choose
  if(OBI<OBQ.length-1){OBI++;renderOnboard();return}
  finishOnboard();
}
async function finishOnboard(){
  const d=ob();
  d.foodFloor=Math.round((d.foodTarget||140)*0.7);
  const c=cfg();if(!c){alert('Connect first.');return}
  const [endpoint,token]=c;
  try{
    const r=await fetch(endpoint+'/me/profile',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},body:JSON.stringify(d)});
    if(!r.ok)throw new Error('HTTP '+r.status);
    const b=await r.json();
    sv('me',{...me(),name:d.name,profile:b.profile});
  }catch(e){alert("Couldn't save your setup. Get signal and try again.");return}
  // bodyweight seeds the score curve immediately; intake rides the pipe to the coach
  const w=j('weights',[]);
  if(d.bodyweightLb)  {w.push({d:today(),w:parseFloat(d.bodyweightLb)});sv('weights',w)}
  await queuePost('intake',{sessionId:'intake',log:{type:'intake',date:today(),...d}});
  localStorage.removeItem('obdraft');OBI=0;OBFORCE=false;
  toastMsg('YOU\'RE IN.');
  view='home';await init();
}
/* the wordmark's rule IS a barbell — loaded bar, gold plates, hard black outline to match the skin */
function barbellSVG(){
  const P=(x,w,h)=>`<rect x="${x}" y="${28-h/2}" width="${w}" height="${h}" rx="2" fill="url(#pl)" stroke="#000" stroke-width="3"/>`;
  return `<svg class="bell" viewBox="0 0 320 56" role="img" aria-label="Loaded barbell">
    <defs>
      <linearGradient id="pl" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#FFF3A8"/><stop offset=".45" stop-color="#FFC523"/><stop offset="1" stop-color="#D9660F"/>
      </linearGradient>
      <linearGradient id="br" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#F2F6FF"/><stop offset=".5" stop-color="#A9B4D6"/><stop offset="1" stop-color="#5A6690"/>
      </linearGradient>
    </defs>
    <rect x="6" y="23" width="308" height="10" rx="2" fill="url(#br)" stroke="#000" stroke-width="3"/>
    ${P(30,9,22)}${P(43,11,34)}${P(58,15,48)}
    ${P(247,15,48)}${P(266,11,34)}${P(281,9,22)}
    <rect x="76" y="20" width="7" height="16" fill="#2E3555" stroke="#000" stroke-width="2"/>
    <rect x="237" y="20" width="7" height="16" fill="#2E3555" stroke="#000" stroke-width="2"/>
  </svg>`;
}
/* ---------- HOME — the marquee front page ---------- */
function lastHaul(){ // most recent completed session's volume + its loadout object
  let best=null;
  for(const s of ALLSESS){
    const L=log[s.id];
    if(L&&L.completed&&L.completedAt&&(!best||L.completedAt>best.at)){
      best={at:L.completedAt,vol:sessionStats(L).vol};
    }
  }
  if(!best||!best.vol)return null;
  return {...best,loadout:pickLoadout(best.vol)};
}
function renderHome(){
  const L=S&&log[S.id],completed=L?.completed;
  const date=new Date().toLocaleDateString([],{weekday:'long',month:'short',day:'numeric'});
  let h=pageHeading(esc(date),'Today’s workout');
  if(S){
    const total=blocksOf(S).reduce((n,b)=>n+blockTotal(b),0);
    const done=Object.values(L?.blocks||{}).reduce((n,b)=>n+b.sets.filter(st=>st?.done).length,0);
    h+=`<section class="session-hero"><div class="section-top"><span class="eyebrow">${completed?'COMPLETED TODAY':L?.revealed?'IN PROGRESS':'UP NEXT'}</span><span class="session-type">${esc(S.place||'Your gym')}</span></div><h2>${esc(sessionTitle(S))}</h2><p class="hero-meta">${esc(S.time||'At your pace')} <span>·</span> ${blocksOf(S).length} exercises <span>·</span> ${total} sets</p><div class="hero-divider"></div><div class="hero-bottom"><span>${completed?'Workout saved.':L?.revealed?`${done} sets logged.`:'No sets logged yet.'}</span><span class="hero-arrow" aria-hidden="true">↗</span></div><button class="btn primary" onclick="${completed?"go('today')":"startWorkout()"}">${completed?'View workout':L?.revealed?'Resume workout':'Start workout'} <span aria-hidden="true">→</span></button></section>
      <div class="section-top section-heading"><h2>The workout</h2><button class="text-button" onclick="go('plan')">View plan ↗</button></div><div class="preview-list">${blocksOf(S).map((b,i)=>`<div class="preview-row"><span class="exercise-number">${String(i+1).padStart(2,'0')}</span><div><strong>${esc(b.name)}</strong><small>${esc(b.type==='sets'&&repRange(b)?repRange(b)+' reps'+(b.targetWeight!=null?' · '+targetIn(b.targetWeight)+' '+unit():''):blockSummary(b))}</small></div><span class="preview-sets">${blockTotal(b)} <small>${blockTotal(b)===1?'set':'sets'}</small></span></div>`).join('')}</div>`;
  }else h+=`<section class="card empty-state"><h2>${loadFailed?'Your plan is unavailable':awaitingCoach?'No training plan yet':'Training block complete'}</h2><p>${loadFailed?'Reconnect and try again. Any saved workouts are still on this device.':awaitingCoach?'Your coach has your setup. Check back for your first training block.':'There are no workouts left in your current block. You can still log another activity below.'}</p><button class="btn small" onclick="init()">Refresh plan</button></section>`;
  h+=`<button class="btn" onclick="go('plan')">Choose another workout</button>`;
  h+=weekCard()+connectBanner()+`<details class="other-activity"><summary>Log a walk, class or other activity <span>+</span></summary>${adhocCard()}</details>`;
  $('app').innerHTML=h;
}
function weekCard(){const count=weekCount(),target=weekTarget();return `<section class="week-card"><div><p class="eyebrow">THIS WEEK</p><h2>${count} <span>/ ${target} sessions</span></h2></div><div class="week-dots" aria-label="${count} of ${target} weekly sessions">${Array.from({length:Math.max(target,count)},(_,i)=>`<i class="${i<count?'filled':''}">${i<count?'✓':i+1}</i>`).join('')}</div></section>`}
function renderPlan(){
  $('app').innerHTML=pageHeading('TRAINING','Workout plan','Choose any workout on any day, including rest days. Starting a planned workout moves it forward; an extra workout gets its own log.')+
    `<section class="card"><h2>Extra workout</h2><p class="muted">Choose a workout to repeat without using a future session. If the same muscles are still sore or your performance is down, choose another workout or rest.</p>${[...new Map(ALLSESS.filter(s=>!s.extra).map(s=>[s.templateId||sessionTitle(s).replace(/ · Week \d+$/,''),s])).values()].map(s=>`<button class="btn small" onclick="startExtraWorkout('${s.id}')">${esc(s.templateId||sessionTitle(s).replace(/ · Week \d+$/,''))}</button>`).join('')}</section><div class="plan-list">${ALLSESS.map((s,i)=>{const L=log[s.id];return `<details class="plan-card" ${s.id===S?.id?'open':''}><summary><span class="exercise-number">${String(i+1).padStart(2,'0')}</span><span><small>${L?.completed?'Completed':s.id===S?.id?'Next workout':'Upcoming'}</small><strong>${esc(sessionTitle(s))}</strong></span><span class="chevron">⌄</span></summary><div class="plan-body"><p class="muted">${esc(s.place||'Your gym')} · ${esc(s.time||'')}</p>${s.date?`<p class="program-date">Program dated ${esc(s.date)}</p>`:''}${blocksOf(s).map(b=>`<div class="plan-exercise"><strong>${esc(b.name)}</strong><span>${esc(blockSummary(b))}</span></div>`).join('')}${L?.completed?`<p class="muted">Completed ${shortDate(L.completedAt)}</p>`:`<button class="btn ${s.id===S?.id?'primary':'small'}" onclick="chooseSession('${s.id}')">${s.id===S?.id?'Start / resume workout':'Train this workout'}</button>`}</div></details>`}).join('')||'<p class="muted">Your published workouts will appear here.</p>'}</div>`;
}
function chooseSession(id){const next=ALLSESS.find(s=>s.id===id);if(!next)return;if(log[id]?.completed)return startExtraWorkout(id);S=next;EXP=null;sv('offer',{d:today(),sid:id});startWorkout()}
function extraSessions(){return j('extraSessions:'+me().pid,[])}
function startExtraWorkout(id){
  const source=ALLSESS.find(s=>s.id===id);if(!source)return;
  const base=JSON.parse(JSON.stringify(source));
  base.id='extra-'+Date.now()+'-'+Math.random().toString(36).slice(2,9);
  base.templateId=source.templateId||sessionTitle(source).replace(/ · Week \d+$/,'');
  base.title=base.templateId+' · Extra';base.extra=true;base.date=today();
  delete base.completionReport;
  sv('extraSessions:'+me().pid,[...extraSessions(),base]);
  const archive=j('sessionArchive',{});archive[base.id]=base;sv('sessionArchive',archive);
  ALLSESS.push(base);chooseSession(base.id);
}
function applyReportedCompletions(){
  const seen=j('completionReports:'+me().pid,{});
  for(const s of ALLSESS){
    const r=s.completionReport;if(!r||seen[r.id])continue;
    const L=log[s.id]||(log[s.id]={blocks:{},revealed:false});
    if(!L.completed){L.completed=true;L.completedAt=r.date;L.completionSource='User report';}
    seen[r.id]=true;
  }
  store.save(log);sv('completionReports:'+me().pid,seen);
}
/* In-workout changes. The plan stays as published; what was actually done is kept on the session's own log
   (swaps, added, extraSets), so history, sync and restore all see the workout as it was trained. */
function blocksOf(s){
  const base=s?.blocks||[],L=s&&log[s.id];
  if(!L||(!L.swaps&&!L.added&&!L.extraSets))return base;
  return base.map(b=>{
    let x=b;const sw=L.swaps?.[b.id],ex=Number(L.extraSets?.[b.id])||0;
    if(sw)x={...x,name:sw.name,exerciseId:undefined,howto:undefined,targetWeight:null,swappedFrom:b.name,detail:`${blockTotal(b)+ex} ${blockTotal(b)+ex===1?'set':'sets'}${repRange(b)?' × '+repRange(b)+' reps':''}. In place of ${b.name}.`};
    if(ex>0)x={...x,sets:blockTotal(b)+ex};
    return x;
  }).concat(Array.isArray(L.added)?L.added:[]);
}
let ADJ=null; // open inline form: {kind:'swap',bid} or {kind:'add'}
function blockHasSets(L,bid){return (L.blocks?.[bid]?.sets||[]).some(st=>st&&st.done)}
function adjustSaved(){const L=log[S.id];ADJ=null;if(hasLoggedWork(L))autoSync();else store.save(log);render()}
function swapExercise(bid){
  const L=ensureSession(),name=String($('swapName')?.value||'').trim().slice(0,80),b=(S.blocks||[]).find(x=>x.id===bid);
  if(!b)return;
  if(blockHasSets(L,bid)){ADJ=null;toastMsg('Sets are already logged for this exercise.');render();return}
  if(!name){toastMsg('Enter the exercise you are doing instead.');return}
  if(name.toLowerCase()===b.name.trim().toLowerCase()){undoSwap(bid);return}
  (L.swaps||={})[bid]={name,from:b.name};clearAllBlockDrafts(bid);adjustSaved();
}
function undoSwap(bid){const L=log[S.id];if(!L?.swaps?.[bid]||blockHasSets(L,bid)){ADJ=null;render();return}delete L.swaps[bid];if(!Object.keys(L.swaps).length)delete L.swaps;clearAllBlockDrafts(bid);adjustSaved()}
function addExercise(){
  const L=ensureSession(),name=String($('addName')?.value||'').trim().slice(0,80),sets=Math.min(8,Math.max(1,parseInt($('addSets')?.value)||2));
  if(!name){toastMsg('Enter the exercise name.');return}
  const id='add-'+Date.now().toString(36)+Math.random().toString(36).slice(2,5);
  (L.added||=[]).push({id,name,type:'sets',sets,targetReps:null,targetWeight:null,rest:120,film:false,added:true,detail:'Added during this workout.'});
  L.blocks[id]={sets:[],skipped:false};EXP=id;adjustSaved();
}
function removeAdded(bid){const L=log[S.id];if(!L?.added||blockHasSets(L,bid))return;L.added=L.added.filter(b=>b.id!==bid);if(!L.added.length)delete L.added;delete L.blocks[bid];if(EXP===bid)EXP=null;adjustSaved()}
function addSet(bid){
  const L=ensureSession(),own=(L.added||[]).find(b=>b.id===bid);
  if(own)own.sets=Math.min(12,(Number(own.sets)||1)+1);
  else{const b=(S.blocks||[]).find(x=>x.id===bid);if(!b||!['sets','work'].includes(b.type||'sets'))return;const cur=Number((L.extraSets||={})[bid])||0;if(blockTotal(b)+cur>=12)return;L.extraSets[bid]=cur+1}
  EXP=bid;adjustSaved();
}
function removeSet(bid){
  const L=log[S.id],own=(L.added||[]).find(b=>b.id===bid),b=blocksOf(S).find(x=>x.id===bid);if(!b)return;
  const last=blockTotal(b)-1;if(L.blocks[bid]?.sets?.[last]?.done)return;
  if(own){if((Number(own.sets)||1)<=1)return;own.sets--}
  else{const cur=Number(L.extraSets?.[bid])||0;if(cur<=0)return;if(cur===1){delete L.extraSets[bid];if(!Object.keys(L.extraSets).length)delete L.extraSets}else L.extraSets[bid]=cur-1}
  if(L.blocks[bid]?.sets)L.blocks[bid].sets.length=Math.min(L.blocks[bid].sets.length,last);
  clearBlockDrafts(bid,last);EXP=bid;adjustSaved();
}
function hasLoggedWork(L){return Object.values(L?.blocks||{}).some(bl=>bl.skipped||(bl.sets||[]).some(st=>st&&st.done))}
// Back out of a workout opened by mistake. Only offered before any set is logged, so it can never drop work.
function discardWorkout(){
  if(!S)return;const L=log[S.id];if(L&&(L.completed||hasLoggedWork(L)))return;
  const id=S.id;ADJ=null;stopTimer();clearTimeout(autoT);
  for(const k of Object.keys(DRAFTS))if(k.startsWith(id+':'))delete DRAFTS[k];sv('setdrafts',DRAFTS);
  sv('outbox',outbox().filter(e=>e.id!=='s:'+id));
  if(S.extra){
    delete log[id];sv('extraSessions:'+me().pid,extraSessions().filter(x=>x.id!==id));
    const archive=j('sessionArchive',{});delete archive[id];sv('sessionArchive',archive);
    ALLSESS=ALLSESS.filter(x=>x.id!==id);
  }else if(L){for(const b of L.added||[])delete L.blocks[b.id];L.revealed=false;for(const k of ['revealedAt','notes','rpe','feel','swaps','added','extraSets'])delete L[k]}
  store.save(log);localStorage.removeItem('offer');EXP=null;S=pickDailySession();go('home');toastMsg('Workout left. Nothing was saved.');
}
// The clock starts when training starts: a workout opened earlier with nothing logged gets a fresh start time.
function startWorkout(){if(!S)return;const L=ensureSession();L.revealed=true;if(!L.revealedAt||(!hasLoggedWork(L)&&localDate(L.revealedAt)!==today()))L.revealedAt=new Date().toISOString();sv('offer',{d:today(),sid:S.id});store.save(log);go('today')}

let homeRefreshing=false;
async function refreshHomeBoard(){ // background scoreboard refresh; cached copy renders instantly
  const c=cfg();if(!c||homeRefreshing)return;
  const last=j('sblast',null);
  if(last&&Date.now()-(last.at||0)<15000)return; // fresh enough — don't hammer the pipe
  homeRefreshing=true;
  try{
    const [endpoint,token]=c;
    const H={'Authorization':'Bearer '+token};
    const [me,sb]=await Promise.all([
      fetch(endpoint+'/me',{headers:H}).then(r=>r.json()),
      fetch(endpoint+'/scoreboard?day='+today(),{headers:H}).then(r=>r.json())
    ]);
    if(sb&&sb.board){
      const prev=j('sblast',null);
      sv('sblast',{board:sb.board,mePid:me.pid,meName:me.name,at:Date.now()});
      if(view==='home'&&JSON.stringify(prev&&prev.board)!==JSON.stringify(sb.board)){homeRefreshing=false;return renderHome()}
    }
  }catch(e){/* offline — cached board stands */}
  finally{homeRefreshing=false}
}
/* ---------- RIVALRY ---------- */
const PCOLORS=['var(--volt)','var(--ox)','var(--ice)','var(--gold)','var(--violet)'];
let RTAB=localStorage.getItem('rtab')||'week';
async function renderRivalry(){
  const version=routeVersion;
  const app=$('app');
  const c=cfg();
  if(!c){app.innerHTML=connectBanner()+`${pageHeading('GROUP','Friends','View weekly standings and recent workouts.')}<div class="card"><div class="label">Connect your account to see your friends and weekly standings.</div></div>`;return}
  app.innerHTML=`${pageHeading('GROUP','Friends','View weekly standings and recent workouts.')}<div class="label">Loading the board…</div>`;
  const [endpoint,token]=c;
  const H={'Authorization':'Bearer '+token};
  const okJson=r=>{if(!r.ok)throw new Error('HTTP '+r.status);return r.json()};
  try{
    const [me,sb,feed,chals]=await Promise.all([
      fetch(endpoint+'/me',{headers:H}).then(okJson),
      fetch(endpoint+'/scoreboard?day='+today(),{headers:H}).then(okJson),
      fetch(endpoint+'/feed',{headers:H}).then(okJson),
      fetch(endpoint+'/challenges',{headers:H}).then(okJson)
    ]);
    if(version!==routeVersion)return;
    window.ME=me;
    sv('sblast',{board:sb.board,mePid:me.pid,meName:me.name,at:Date.now()}); // home page rides this cache
    const key={day:'today',week:'week',month:'month'}[RTAB];
    const board=[...sb.board].sort((a,b)=>b[key]-a[key]);
    const colorOf={};sb.board.forEach((p,i)=>colorOf[p.pid]=PCOLORS[i%PCOLORS.length]);
    window.SB=sb;
    let h=`${pageHeading('GROUP','Friends','View weekly standings and recent workouts.')}
      <div class="segs">${['day','week','month'].map(t=>`<button class="${RTAB===t?'on':''}" onclick="RTAB='${t}';localStorage.setItem('rtab','${t}');renderRivalry()">${t.toUpperCase()}</button>`).join('')}</div>`;
    if(sb.lastWeek&&sb.lastWeek.winners&&Object.keys(sb.lastWeek.totals||{}).length>1){
      const wn=(sb.lastWeek.winners||[]).map(p=>((sb.board.find(x=>x.pid===p)||{}).name||p).toUpperCase()).join(' + ');
      const top=Math.max(...Object.values(sb.lastWeek.totals));
      h+=`<div class="delta" style="border-left-color:var(--gold)">LAST WEEK: ${esc(wn)} TOOK IT WITH ${top}.</div>`;
    }
    if(board.length<2)h+=`<div class="card"><div class="label lit" style="margin-bottom:6px">Friends</div><div style="color:var(--dim);font-size:14px">Your friends will appear here when they connect.</div></div>`;
    board.forEach((p,i)=>{
      const pts=p[key]||0;
      h+=`<section class="leader${i===0&&pts>0?' first':''}${p.pid===me.pid?' me':''}" style="--player:${colorOf[p.pid]}"><div class="player">
        <div class="rank">${String(i+1).padStart(2,'0')}</div>
        <div class="avatar">${esc((p.name||p.pid).slice(0,2).toUpperCase())}</div>
        <div class="pname">${esc(p.name||p.pid)}<small>${[p.pid===me.pid?'THAT\'S YOU':'',p.wl&&(p.wl.w||p.wl.l)?`${p.wl.w}-${p.wl.l} WEEKS`:''].filter(Boolean).join(' · ')}</small></div>
        <div class="pts">${pts}<small>${p.today?`+${p.today} TODAY`:'NOTHING TODAY'}</small></div></div></section>`;
    });
    if(board.length>=2){
      const [a,b]=board;
      const gap=(a[key]||0)-(b[key]||0);
      const meLeads=a.pid===me.pid;
      h+=`<div class="delta">${meLeads?`${esc(b.name.toUpperCase())} IS ${gap} BACK. THIS WEEK.`:`${esc(a.name.toUpperCase())} LEADS BY ${gap}. THIS WEEK.`}</div>`;
    }
    // challenges
    const open=(chals||[]).filter(x=>!x.closed&&(!x.expiresDay||x.expiresDay>=today()));
    const settled=(chals||[]).filter(x=>x.closed).slice(-3).reverse();
    h+=`<div style="display:flex;justify-content:space-between;align-items:center;margin:20px 0 8px" class="head"><span style="font-size:20px">OPEN CHALLENGES</span></div>`;
    if(!open.length)h+=`<div class="card" style="padding:14px"><div class="label">Nothing on the table.</div></div>`;
    for(const ch of open){
      const isBoss=ch.mode==='boss';
      const mine=ch.results&&ch.results[me.pid];
      h+=`<div class="${isBoss?'marquee':'issuer'}">
        ${isBoss?`<div class="kicker">Coach challenge</div><h1>${esc(ch.title)}</h1>`:`<div class="danger">${esc((ch.by||'?').toUpperCase())} CALLED YOU OUT</div><div class="head" style="font-size:28px;margin:6px 0">${esc(ch.title)}</div>`}
        ${ch.desc?`<div style="color:var(--dim);font-size:14px">${esc(ch.desc)}</div>`:''}
        <div class="label" style="margin-top:8px;color:var(--gold)">WIN ${ch.wager||50} · 2ND ${Math.round((ch.wager||50)/2)}</div>
        ${ch.expiresDay?`<div class="label" style="margin-top:8px">ANSWER BY ${esc(ch.expiresDay)}</div>`:''}
        ${mine?`<div class="good" style="margin-top:10px">YOUR RESULT IS IN: ${esc(mine.result)} ✓</div>`
          :`<button class="btn ${isBoss?'boss':'rival'}" style="margin-top:14px" onclick="answerChallenge('${esc(ch.id)}')">${isBoss?'Add your result':'Add your result'}</button>`}
        ${(ch.by===me.pid||me.admin)&&ch.results&&Object.keys(ch.results).length?`<button class="btn small" style="margin-top:10px" onclick="settleChallenge('${esc(ch.id)}')">Record the winner</button>`:''}
      </div>`;
    }
    for(const ch of settled){
      const w=ch.closed.winner?((sb.board.find(x=>x.pid===ch.closed.winner)||{}).name||ch.closed.winner):null;
      h+=`<div class="card" style="padding:12px 14px;border-color:var(--gold)"><div class="label lit">${esc(ch.title)}</div>
        <div class="label" style="font-size:11px;margin-top:4px;color:var(--gold)">${w?`${esc(w.toUpperCase())} TOOK IT · +${ch.wager||50}`:'NO CONTEST'}</div></div>`;
    }
    h+=`<button class="btn rival" onclick="throwDown()">Create a challenge</button>`;
    // feed
    h+=`<div style="display:flex;justify-content:space-between;align-items:center;margin:20px 0 8px" class="head"><span style="font-size:20px">Recent activity</span><span class="label" style="font-size:11px">TRAINING TOGETHER</span></div>`;
    const ev=(feed||[]).slice().reverse().slice(0,20);
    h+=ev.length?`<section class="feed">${ev.map(e=>{
      const col=colorOf[e.pid]||'var(--ctrl)';
      const when=new Date(e.at).toLocaleString([],{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
      const line=e.type==='score'?`${e.name} BANKED ${e.total} PTS`
        :e.type==='challenge'?`${e.name} ${e.mode==='boss'?'DROPPED':'CALLED OUT THE ROOM:'} “${e.title}”`
        :e.type==='challenge-result'?`${e.name} ANSWERED “${e.title}”: ${e.result}`
        :e.type==='bonus'?`COACH GAVE ${e.name} +${e.coach} — NOW ${e.total}`
        :e.type==='week'?`${(e.winners||[e.name]).join(' + ')} TOOK THE WEEK WITH ${e.total}`
        :e.type==='challenge-close'?(e.winner
          ?`“${e.title}” — ${[`${e.winner} +${e.wager??50}`,e.second?`${e.second} ${e.secondPts?'+'+e.secondPts:'2ND'}`:'',e.issuerDelta<0?`${e.issuer} ${e.issuerDelta}`:''].filter(Boolean).join(' · ')}`
          :`“${e.title}” — NO CONTEST`)
        :`${e.name} DID SOMETHING`;
      return `<article class="event" style="--player:${col}"><b>${esc(line.toUpperCase())}</b><small>${esc(when)}</small></article>`;
    }).join('')}</section>`:`<div class="card" style="padding:14px"><div class="label">Your group’s activity will appear here.</div></div>`;
    app.innerHTML=h;
  }catch(e){
    if(version!==routeVersion)return;
    app.innerHTML=`${pageHeading('GROUP','Friends','View weekly standings and recent workouts.')}<div class="card warn">Scoreboard unreachable (${esc(e.message||'network')}). Please try again when you have a connection.</div><button class="btn small" onclick="renderRivalry()">RETRY</button>`;
  }
}
async function throwDown(){
  const title=prompt('Name the challenge (e.g. "100 burpees for time"):');
  if(!title)return;
  const wager=parseInt(prompt('Points on the line (10-200):','50'))||50;
  const desc=prompt('Rules / how it\'s scored (optional):')||'';
  const expires=prompt('Answer-by date YYYY-MM-DD (optional):')||'';
  const c=cfg();if(!c)return;
  const [endpoint,token]=c;
  try{
    const r=await fetch(endpoint+'/challenge',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},
      body:JSON.stringify({title,desc,mode:'player',wager,expiresDay:expires})});
    if(!r.ok)throw new Error();
    toastMsg('CHALLENGE LIVE.');renderRivalry();
  }catch(e){alert('Failed to post — try again with signal.')}
}
async function settleChallenge(id){
  const sb=window.SB;
  const names=(sb&&sb.board||[]).map(p=>p.pid).join(' / ');
  const winner=prompt(`Winner? (${names} — blank = no contest)`);
  if(winner===null)return;
  let second=null;
  if(winner.trim())second=prompt(`2nd? (${names} — blank = none)`);
  if(second===null&&winner.trim())return;
  const c=cfg();if(!c)return;
  const [endpoint,token]=c;
  try{
    const r=await fetch(endpoint+'/challenge/close',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},
      body:JSON.stringify({id,winner:winner.trim().toLowerCase()||null,second:(second||'').trim().toLowerCase()||null})});
    if(!r.ok)throw new Error();
    toastMsg('SETTLED.');renderRivalry();
  }catch(e){alert('Failed to settle — try again with signal.')}
}
async function answerChallenge(id){
  const result=prompt('Your result (time, reps, weight — the number that settles it):');
  if(!result)return;
  const c=cfg();if(!c)return;
  const [endpoint,token]=c;
  try{
    const r=await fetch(endpoint+'/challenge/result',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},
      body:JSON.stringify({id,result})});
    if(!r.ok)throw new Error();
    toastMsg('RESULT POSTED.');renderRivalry();
  }catch(e){alert('Failed to post — try again with signal.')}
}
/* ---------- TROPHY CASE ---------- */
// session streak: consecutive days (ending today or yesterday) whose banked score
// includes a done session (>=250 = the session adherence floor). Food-only doesn't extend it.
function sessionStreak(){
  const scores=j('dayscores',{});
  const hit=d=>(scores[d]||{}).total>=250;
  const d=new Date();
  if(!hit(localDate(d.toISOString())))d.setDate(d.getDate()-1); // today not banked yet ≠ broken
  let n=0;
  while(hit(localDate(d.toISOString()))){n++;d.setDate(d.getDate()-1)}
  return n;
}
function renderTrophy(){
  let lifetime=0,prCount=0,done=0;
  const prs={};
  for(const s of ALLSESS){
    const L=log[s.id];if(!L||!L.completed)continue;
    done++;
    const {vol}=sessionStats(L);lifetime+=vol;
    for(const b of blocksOf(s)){
      const bl=L.blocks[b.id];if(!bl)continue;
      for(const st of (bl.sets||[])){const w=setLbs(st);if(w&&(!prs[b.name]||w>prs[b.name])){prs[b.name]=w}}
    }
  }
  prCount=Object.keys(prs).length;
  const xp=Object.values(j('dayscores',{})).reduce((s,d)=>s+(d.total||0),0);
  const lvl=Math.max(1,Math.floor(Math.sqrt(xp/100)));
  const nextXp=Math.pow(lvl+1,2)*100;
  const TIERS=[['Plate Collector',50000],['Vending Machine Mover',100000],['Truck Puller',250000],['Container Hauler',500000],['Millionaire',1000000]];
  const badges=TIERS.map(([n,w])=>({n,w,earned:lifetime>=w,pct:Math.min(100,Math.round(lifetime/w*100))}));
  $('app').innerHTML=vaultNav()+`
    <div style="display:flex;justify-content:space-between;align-items:end;padding:0 0 12px">
      <div class="pix" style="color:var(--gold)">TROPHY CASE</div>
      <div style="text-align:right"><div class="num" style="font-size:34px;color:var(--gold)">LV ${lvl}</div><div class="label" style="font-size:10px">${xp.toLocaleString()} XP · ${(nextXp-xp).toLocaleString()} TO LV ${lvl+1}</div></div></div>
    <div class="scoregrid"><div><strong>${done}</strong><small>SESSIONS</small></div><div><strong>${prCount}</strong><small>PRs</small></div><div><strong>${Math.round(lifetime/1000)}K</strong><small>LIFETIME LB</small></div></div>
    ${(()=>{const st=sessionStreak();const my=((j('sblast',{}).board)||[]).find(p=>p.pid===(j('sblast',{}).mePid||'patrick'))||{};
      return `<div class="scoregrid"><div><strong class="${st?'gain':''}">${st}</strong><small>DAY STREAK</small></div>
      <div><strong>${my.wl?`${my.wl.w}-${my.wl.l}`:'0-0'}</strong><small>WEEKS W-L</small></div>
      <div><strong>${my.cwl?`${my.cwl.w}-${my.cwl.l}`:'0-0'}</strong><small>CHALLENGES</small></div></div>`})()}
    <h1 style="font-size:24px">TONNAGE LADDER</h1>
    ${badges.map(b=>`<div class="card" style="${b.earned?'border-color:var(--gold)':''};padding:14px 16px">
      <div style="display:flex;justify-content:space-between;align-items:baseline">
        <span class="head" style="font-size:17px;${b.earned?'color:var(--gold)':''}">${b.n}${b.earned?' ✓':''}</span>
        <span class="label" style="font-size:11px">${b.w.toLocaleString()} LB</span></div>
      <div class="track" style="height:8px;margin:10px 0 0"><i style="width:${b.pct}%;${b.earned?'background:var(--gold)':''}"></i></div></div>`).join('')}
    <div class="label" style="margin-top:6px">Season trophies and boss hardware land with the first full season.</div>`;
}
function exportLog(){
  const lib=new Map(sessionLibrary().map(x=>[x.id,x]));
  const sessions=Object.keys(log).map(id=>({sessionId:id,title:lib.get(id)?sessionTitle(lib.get(id)):id,log:log[id]})).sort((a,b)=>String(a.log?.completedAt||a.log?.revealedAt||'').localeCompare(String(b.log?.completedAt||b.log?.revealedAt||'')));
  if(!sessions.length){toastMsg('No workouts logged yet.');return}
  const payload=JSON.stringify({exported:new Date().toISOString(),sessions},null,2);
  if(navigator.share){navigator.share({title:'Workout log',text:payload})}
  else{navigator.clipboard.writeText(payload);alert('Copied — paste it to Claude.')}
}

/* ---------- REVIEW ---------- */
async function renderReview(){
  const app=$('app');
  const c=cfg();
  if(!c){app.innerHTML=connectBanner();return}
  app.innerHTML=vaultNav()+'<h1 style="margin-top:8px">Form review</h1><div class="label">Loading clips…</div>';
  const [endpoint,token]=c;
  try{
    const H={'Authorization':'Bearer '+token};
    const okJson=r=>{if(!r.ok)throw new Error('HTTP '+r.status);return r.json()};
    const [ml,fb]=await Promise.all([
      fetch(endpoint+'/media-list',{headers:H}).then(okJson), // works for every player, unlike admin-only /pull
      fetch(endpoint+'/feedback',{headers:H}).then(okJson)
    ]);
    const skip=k=>['photos/','meals/','suggest/','gear/'].some(p=>k.includes(p));
    const media=(ml.media||[]).filter(m=>!skip(m.key)).sort((a,b)=>b.uploaded.localeCompare(a.uploaded));
    let h=vaultNav()+'<h1 style="margin-top:8px">Form review</h1>';
    if(!media.length)h+='<div class="label" style="margin-top:12px">No clips in the last 7 days. Older footage lives in the vault archive.</div>';
    for(const m of media){
      const f=fb[m.key];
      const d=new Date(m.uploaded);
      const label=`${MONTHS[d.getMonth()].slice(0,3)} ${d.getDate()} // ${m.key.split('/').pop().replace(/-clip\d+-\d+\.\w+$/,'').replace(/-\d+\.\w+$/,'').toUpperCase()}`;
      h+=`<div class="card"><div class="label lit">${esc(label)}</div>
        <div class="label" style="font-size:11px;margin-top:2px">${(m.size/1048576).toFixed(1)} MB</div>
        <button class="btn small" style="margin-top:12px" onclick="playClip('${esc(m.key)}',this)">▶ Watch</button>
        ${f?fbHtml(f.notes):`<div class="pending">Review pending…</div>`}</div>`;
    }
    app.innerHTML=h;
  }catch(e){app.innerHTML=vaultNav()+`<h1 style="margin-top:8px">Form review</h1><div class="card warn">Couldn't load clips (${e.message||'network'}) — not the same as "no clips."</div><button class="btn small" onclick="renderReview()">Retry</button>`}
}
// coach notes render as stamped sections when the review uses the KEEP/FIX/WATCH/NEXT headings
function fbHtml(notes){
  const heads={'KEEP':'keep','FIX NEXT SET':'','FIX':'','WATCH':'','NEXT SESSION':'','NEXT':''};
  const re=/^(KEEP|FIX NEXT SET|FIX|WATCH|NEXT SESSION|NEXT)\s*[:—-]\s*/i;
  const lines=String(notes||'').split(/\n/);
  const secs=[];let cur=null;
  for(const ln of lines){
    const m=ln.match(re);
    if(m){cur={h:m[1].toUpperCase(),body:[ln.replace(re,'')]};secs.push(cur)}
    else if(cur)cur.body.push(ln);
  }
  if(secs.length<2)return `<div class="fb">${esc(notes)}</div>`;
  return secs.map(s=>`<div class="fbsec ${s.h==='KEEP'?'keep':''}"><b>${esc(s.h)}</b><p>${esc(s.body.join('\n').trim())}</p></div>`).join('');
}
async function playClip(key,btn){
  btn.textContent='Loading…';
  const [endpoint,token]=cfg();
  try{
    const r=await fetch(endpoint+'/media/'+encodeURIComponent(key),{headers:{'Authorization':'Bearer '+token}});
    if(!r.ok)throw new Error('HTTP '+r.status);
    const blob=await r.blob();
    const v=document.createElement('video');
    v.src=URL.createObjectURL(blob);v.controls=true;v.playsInline=true;
    btn.after(v);btn.remove();v.play();
  }catch(e){btn.textContent='▶ Watch (failed — retry)'}
}

/* ---------- PROGRESS ---------- */
function renderProgress(){
  const history=exerciseHistory();
  const completed=Object.entries(log).filter(([,L])=>L.completed).sort((a,b)=>(b[1].completedAt||'').localeCompare(a[1].completedAt||''));
  const weights=j('weights',[]),last=weights.at(-1);
  let h=pageHeading('TRAINING HISTORY','Progress')+weekCard();
  h+=`<div class="section-top section-heading"><h2>Your lifts</h2>${unitBtn()}</div>`;
  h+=history.length?`<div class="lift-list">${history.map(x=>`<details class="lift-card"><summary><span><strong>${esc(x.name)}</strong><small>${x.entries.length} logged workout${x.entries.length===1?'':'s'} · Latest ${shortDate(x.entries[0].at)}</small></span><span class="chevron">⌄</span></summary><div class="lift-history">${x.entries.slice(0,12).map(e=>`<div><span>${shortDate(e.at)}</span><strong>${esc(formatSets(e.sets))}</strong></div>`).join('')}</div></details>`).join('')}</div>`:'<div class="card empty-state"><h3>No exercise history yet</h3><p>Finish a workout to see the weight and reps logged for each exercise.</p></div>';
  h+=`<div class="section-heading"><h2>Recent workouts</h2></div><div class="preview-list">${completed.slice(0,10).map(([id,L])=>{const s=sessionLibrary().find(s=>s.id===id);return `<div class="history-row"><span class="history-check">✓</span><div><strong>${esc(s?sessionTitle(s):'Workout')}</strong><small>${shortDate(L.completedAt)}</small></div><span>${Object.values(L.blocks||{}).reduce((n,b)=>n+(b.sets||[]).filter(st=>st?.done).length,0)} sets</span></div>`}).join('')||'<p class="muted">Completed workouts will appear here.</p>'}</div>`;
  h+=`<details class="bodyweight-details"><summary>Bodyweight & photos <span>+</span></summary><div class="card"><p class="muted">${last?'Latest: '+both(last.w):'No weigh-ins yet.'}</p>${sparkline(weights.map(x=>x.w))}<label class="field-label" for="bw">Bodyweight in pounds</label><div class="measure-row"><input id="bw" inputmode="decimal" placeholder="lb"><button class="btn small" onclick="logWeight()">Save weight</button></div><button class="btn small" onclick="$('photoIn').click()">Add progress photo</button><input type="file" id="photoIn" accept="image/*" hidden onchange="gotPhoto(this)"><div id="photoStatus"></div></div></details>`;
  $('app').innerHTML=h;
}

function weekTarget(){return Number(ALLSESS.find(s=>s.weeklyTarget)?.weeklyTarget)||parseInt(prof().daysPerWeek)||3} // from intake; 3 = Patrick's floor
function weekCount(){
  const now=new Date(); const day=(now.getDay()+6)%7;
  const mon=new Date(now); mon.setDate(now.getDate()-day); mon.setHours(0,0,0,0);
  let n=0;
  for(const s of ALLSESS){const L=log[s.id];if(L&&L.completed&&L.completedAt&&new Date(L.completedAt)>=mon)n++}
  return n;
}
function sparkline(vals){
  if(vals.length<2)return '<div class="spark"></div>';
  const w=280,h=50,min=Math.min(...vals),max=Math.max(...vals),rng=(max-min)||1;
  const pts=vals.map((v,i)=>`${(i/(vals.length-1)*w).toFixed(1)},${(h-4-((v-min)/rng)*(h-8)).toFixed(1)}`).join(' ');
  return `<div class="spark"><svg width="100%" height="100%" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="overflow:visible">
    <polyline points="${pts}" fill="none" stroke="#8C1B14" stroke-width="4" opacity=".4" transform="translate(0,2)"/>
    <polyline points="${pts}" fill="none" stroke="#8C1B14" stroke-width="2"/></svg></div>`;
}
function logWeight(){
  const v=parseFloat($('bw').value);if(!v)return;
  const weights=j('weights',[]);weights.push({d:today(),w:v});sv('weights',weights);
  postLog({type:'bodyweight',date:today(),lb:v});
  renderProgress();
}
async function gotPhoto(input){
  const f=input.files[0];if(!f)return;
  const c=cfg();const el=$('photoStatus');
  if(!c){el.innerHTML='<div class="warn">Connect first — photo not saved.</div>';return}
  el.innerHTML='<div class="label">Uploading…</div>';
  const [endpoint,token]=c;
  try{
    const key=`photos/${today()}-${Date.now()}.${fileExt(f,'jpg')}`;
    const res=await fetch(endpoint+'/upload?key='+encodeURIComponent(key),{method:'POST',
      headers:{'Authorization':'Bearer '+token,'Content-Type':f.type||'image/jpeg'},body:f});
    const rj=res.ok?await res.json():null;
    el.innerHTML=(rj&&rj.size===f.size)?'<div class="good">Photo filed to the vault ✓</div>':'<div class="warn">Upload failed — try again.</div>';
  }catch(e){el.innerHTML='<div class="warn">Upload failed — try again.</div>'}
}
async function postLog(obj){
  await queuePost(obj.type,{sessionId:obj.type,log:obj});
}

/* ---------- GEAR ---------- */
async function renderGear(){
  const app=$('app');
  app.innerHTML=vaultNav()+'<h1 style="margin-top:8px">Equipment</h1><div class="label">Loading…</div>';
  let eq=null;
  try{eq=await fetch('data/equipment.json?_='+Date.now()).then(r=>r.json())}catch(e){}
  const notes=j('gearnotes',[]);
  let h=vaultNav()+`<h1 style="margin-top:8px">Equipment</h1>
  <div class="label" style="margin-bottom:14px">Available equipment${eq&&eq.updated?` · AS OF ${esc(eq.updated)}`:''}</div>
  <button class="btn accent" onclick="$('gearIn').click()">+ Add equipment photos</button>
  <input type="file" id="gearIn" accept="image/*" multiple style="display:none" onchange="gotGear(this)">
  <div id="gearStatus">${j('gearq',[]).length?'<div class="label" style="margin-top:10px">IN — CLAUDE CATALOGS IT AND STARTS PROGRAMMING WITH IT.</div>':''}</div>
  <div class="card" style="border-style:dotted;background:transparent;margin-top:14px">
    <div class="label" style="margin-bottom:10px">Corrections · new gym · travel spot</div>
    <div style="display:flex;gap:10px">
      <input id="gnote" style="flex:1;background:transparent;border:none;border-bottom:2px solid var(--ctrl);color:var(--bone);font:16px var(--fbody);outline:none;padding:8px 0" placeholder="e.g. joined Iron Asylum · no 60s, they're 55s">
      <button class="go head" style="border:2px solid var(--ctrl);padding:0 18px;min-height:48px" onclick="gearNote()">Send</button></div>
    ${notes.map(n=>`<div class="statrow"><span>${esc(n.t)}</span><span class="label" style="font-size:11px">${esc(n.d)}${n.synced?' · Sent':' · Queued'}</span></div>`).join('')}</div>`;
  if(eq&&eq.categories)for(const c of eq.categories){
    h+=`<div class="card"><div class="exname" style="font-size:16px">${esc(c.name)}</div>`+
      c.items.map(it=>`<div class="statrow" style="border-bottom:1px dotted var(--line2)"><span>${esc(it)}</span></div>`).join('')+`</div>`;
  }
  else h+='<div class="card warn">Equipment list didn\'t load — pull to refresh.</div>';
  app.innerHTML=h;
}
async function gotGear(input){
  const files=[...input.files];if(!files.length)return;
  const c=cfg();
  if(!c){alert('Connect first (Today tab).');return}
  const [endpoint,token]=c;
  const note=prompt('What is it / where does it live? (optional)')||'';
  const group=mkey(`gear/${today()}-${Date.now()}`);
  $('gearStatus').innerHTML='<div class="label" style="margin-top:10px">UPLOADING…</div>';
  try{
    for(let i=0;i<files.length;i++){
      const f=files[i];
      const res=await fetch(endpoint+'/upload?key='+encodeURIComponent(`${group}/p${i+1}.${fileExt(f,'jpg')}`),{method:'POST',
        headers:{'Authorization':'Bearer '+token,'Content-Type':f.type||'image/jpeg'},body:f});
      const rj=res.ok?await res.json():null;
      if(!(rj&&rj.size===f.size))throw new Error('fail');
    }
    if(note)await fetch(endpoint+'/upload?key='+encodeURIComponent(group+'/note.txt'),{method:'POST',
      headers:{'Authorization':'Bearer '+token,'Content-Type':'text/plain'},body:note});
    const q=j('gearq',[]);q.push({key:group,date:today()});sv('gearq',q);
    renderGear();
  }catch(e){$('gearStatus').innerHTML='<div class="warn">Upload failed — try again.</div>'}
}
async function gearNote(){
  const t=$('gnote').value.trim();if(!t)return;
  const notes=j('gearnotes',[]);
  notes.push({t,d:today(),synced:false});sv('gearnotes',notes);
  renderGear();
  await queuePost('gearnote',{sessionId:'gear-note',log:{type:'gear-note',date:today(),note:t}},{store:'gearnotes',t});
}

/* ---------- FUEL ---------- */
const MEALS=[
  ['Shake','45'],['RTD Core Power','42'],['CAVA 2x protein','50'],
  ['Panera Cobb','40'],['Steak','50'],['Double burger','45'],
  ['Sushi / poke','40'],['Chicken dinner','40'],['Greek yogurt','18'],['3 eggs','19']
];
function suggestBox(){
  const s=j('suggest',null);
  const pending=j('suggestq',[]).length;
  let h='';
  if(pending)h+=`<div class="label" style="margin-top:12px">SCOUTING NEARBY PROTEIN — PICKS LAND IN ~5 MIN…</div>`;
  // show the LATEST picks even from a prior day (feedback that landed after the app was
  // backgrounded used to be consumed then hidden by a date gate — never seen; 8/8 bit Patrick)
  if(s){
    const d=new Date((s.date||today())+'T12:00');
    const tag=s.date===today()?'':` <span class="label" style="color:var(--dim)">FROM ${DAYS[d.getDay()]} ${d.getMonth()+1}/${d.getDate()}</span>`;
    h+=`<div class="cuebox"><b>NEAR ${esc((s.where||'YOU').toUpperCase())}</b>${tag}`+
      (s.picks||[]).map(p=>`<div style="margin-top:10px"><span class="head" style="font-size:15px">${esc(p.spot)}</span> — ${esc(p.order)} <span class="num" style="color:var(--ox)">~${esc(p.protein_g)}G</span></div>`).join('')+`</div>`;
  }
  return h;
}
async function checkMealQueue(){
  const q=j('mealq',[]);const c=cfg();
  if(!q.length||!c)return false;
  const [endpoint,token]=c;
  try{
    const fb=await fetch(endpoint+'/feedback',{headers:{'Authorization':'Bearer '+token}}).then(r=>r.json());
    let changed=false;const remain=[];
    for(const it of q){
      const f=fb[it.key];
      if(!f){remain.push(it);continue}
      try{
        const m=JSON.parse(f.notes.match(/\{.*\}/s)[0]);
        const dk='fuel:'+it.date;const day=j(dk,{g:0,items:[]});
        day.items.push({n:'PHOTO · '+m.desc+(m.note?' — '+m.note:''),g:m.protein_g});
        day.g+=m.protein_g;sv(dk,day);changed=true;
        postLog({type:'nutrition',date:it.date,protein_g:day.g,items:day.items});
      }catch(e){remain.push(it)}
    }
    sv('mealq',remain);
    if(changed)recomputeToday(); // analyzed meal protein just landed
    return changed;
  }catch(e){return false}
}
function renderFuel(){
  if(j('mealq',[]).length){checkMealQueue().then(ch=>{if(ch&&view==='fuel')renderFuel()});pollMeals()}
  if(j('suggestq',[]).length)pollSuggest();
  const key='fuel:'+today();
  const f=j(key,{g:0,items:[]});
  const P=prof(),T=P.foodTarget,FL=P.foodFloor;
  const pct=Math.min(100,Math.round(f.g/T*100));
  let h=`<div class="label" style="margin-top:8px">Daily target: ${T}G protein</div>
  <div style="display:flex;align-items:baseline;gap:6px">
    <div class="poster num">${f.g}</div>
    <span class="num" style="font-size:40px;color:var(--dim)">/${T}</span>
    <span class="head" style="font-size:20px;color:var(--dim)">G</span></div>
  <div class="track ${f.g>=T?'hit':f.g<FL?'low':''}"><i style="width:${pct}%"></i></div>
  <div class="label" style="margin-bottom:18px">${f.g>=T?'FUEL LOCKED. STOP EATING LIKE AN INTERN.':f.g>=FL?`PAST THE FLOOR — PUSH TO ${T}.`:`FLOOR IS ${FL}. YOU'RE NOT CLOSE.`}</div>
  <button class="btn primary" onclick="$('mealIn').click()">+ Snap meal / menu</button>
  <button class="btn small" onclick="nearMe()">Find protein near me</button>
  <input type="file" id="mealIn" accept="image/*" multiple style="display:none" onchange="gotMeal(this)">
  ${j('mealq',[]).filter(q=>q.date===today()).map(()=>`<div class="label" style="margin-top:12px">ANALYZING — PROTEIN LANDS IN ~2 MIN…</div>`).join('')}
  <div id="suggestBox">${suggestBox()}</div>
  <div class="label" style="margin:22px 0 6px">Quick add</div>
  <div class="chips">${MEALS.map(([n,g])=>`<button onclick="addFuel('${n}',${g})">${n} <span style="color:var(--pine);font-weight:700">+${g}G</span></button>`).join('')}
    <button onclick="addCustom()">Custom +?</button></div>`;
  if(f.items.length){
    h+=`<h1 style="font-size:24px;margin-top:22px">Today's log</h1>`+
      f.items.map((it,i)=>`<div class="mealrow"><span>${esc(it.n)}</span><span class="g">${esc(it.g)}G <button style="color:var(--dim);font-family:var(--fbody);padding:14px;margin:-14px -8px -14px 0" onclick="rmFuel(${i})">✕</button></span></div>`).join('');
  }
  $('app').innerHTML=h;
}
async function gotMeal(input){
  const files=[...input.files];if(!files.length)return;
  const c=cfg();
  if(!c){alert('Connect first (Today tab) — photo can\'t upload.');return}
  const [endpoint,token]=c;
  const note=prompt('What is it? (optional)')||'';
  const group=mkey(`meals/${today()}-${Date.now()}`);
  try{
    let firstKey=null;
    for(let i=0;i<files.length;i++){
      const f=files[i];
      const key=`${group}/p${i+1}.${fileExt(f,'jpg')}`;
      const res=await fetch(endpoint+'/upload?key='+encodeURIComponent(key),{method:'POST',
        headers:{'Authorization':'Bearer '+token,'Content-Type':f.type||'image/jpeg'},body:f});
      const rj=res.ok?await res.json():null;
      if(!(rj&&rj.size===f.size))throw new Error('upload failed');
      if(!firstKey)firstKey=rj.key||key;
    }
    if(note){
      await fetch(endpoint+'/upload?key='+encodeURIComponent(group+'/note.txt'),{method:'POST',
        headers:{'Authorization':'Bearer '+token,'Content-Type':'text/plain'},body:note});
    }
    const q=j('mealq',[]);q.push({key:firstKey,date:today()});sv('mealq',q);
    renderFuel();pollMeals();
  }catch(e){alert('Upload failed — try again.')}
}
let mealTimer=null;
function pollMeals(){
  clearInterval(mealTimer);
  mealTimer=setInterval(async()=>{
    if(!j('mealq',[]).length){clearInterval(mealTimer);return}
    if(await checkMealQueue()&&view==='fuel')renderFuel();
  },20000);
}
async function nearMe(){
  const send=async txt=>{
    const c=cfg();if(!c){alert('Connect first (Today tab).');return}
    const [endpoint,token]=c;
    const key=mkey(`suggest/${today()}-${Date.now()}.txt`);
    const res=await fetch(endpoint+'/upload?key='+encodeURIComponent(key),{method:'POST',
      headers:{'Authorization':'Bearer '+token,'Content-Type':'text/plain'},body:txt});
    const rj=res.ok?await res.json():null;
    if(rj&&rj.size>0){const q=j('suggestq',[]);q.push({key:rj.key||key,date:today()});sv('suggestq',q);renderFuel();pollSuggest()}
    else alert('Request failed — try again.');
  };
  if(navigator.geolocation){
    navigator.geolocation.getCurrentPosition(
      p=>send(p.coords.latitude.toFixed(5)+','+p.coords.longitude.toFixed(5)),
      ()=>{const t=prompt('Location unavailable — where are you? (e.g. "Town Center VB")');if(t)send(t)},
      {timeout:8000});
  }else{const t=prompt('Where are you?');if(t)send(t)}
}
let sugTimer=null;
function pollSuggest(){
  clearInterval(sugTimer);
  sugTimer=setInterval(async()=>{
    const q=j('suggestq',[]);
    if(!q.length){clearInterval(sugTimer);return}
    const c=cfg();if(!c)return;
    const [endpoint,token]=c;
    try{
      const fb=await fetch(endpoint+'/feedback',{headers:{'Authorization':'Bearer '+token}}).then(r=>r.json());
      const remain=[];
      for(const it of q){
        const f=fb[it.key];
        if(!f){remain.push(it);continue}
        try{
          const m=JSON.parse(f.notes.match(/\{.*\}/s)[0]);
          sv('suggest',{...m,date:it.date});
        }catch(e){}
      }
      sv('suggestq',remain);
      if(view==='fuel')renderFuel();
    }catch(e){}
  },20000);
}
function addFuel(n,g){
  const key='fuel:'+today();const f=j(key,{g:0,items:[]});
  f.items.push({n,g});f.g+=g;sv(key,f);
  postLog({type:'nutrition',date:today(),protein_g:f.g,items:f.items});
  recomputeToday(); // fuel moves the day score — plan hit, rest-day food points
  renderFuel();
}
function addCustom(){
  const g=parseInt(prompt('Protein grams?'));if(!g)return;
  const n=prompt('What was it?')||'Custom';
  addFuel(n,g);
}
function rmFuel(i){
  const key='fuel:'+today();const f=j(key,{g:0,items:[]});
  f.g-=f.items[i].g;f.items.splice(i,1);sv(key,f);
  postLog({type:'nutrition',date:today(),protein_g:f.g,items:f.items});
  recomputeToday(); // server keeps the day's max — a removal can't lower a banked score
  renderFuel();
}



/* Training UI helpers. Existing wlog keys and server payloads remain compatible. */
function ensureSession(){
  const L=log[S.id]||(log[S.id]={revealed:false,blocks:{},completed:false});
  L.blocks||={};for(const b of blocksOf(S))L.blocks[b.id]||={sets:[],skipped:false};
  return L;
}
function sessionTitle(s){return s.title||s.name||(s.phase||'Workout').replace(/^Phase \d+\s*[·:]\s*/,'').replace(/^Session \d+\s*\((.*)\)$/,'$1').replace(/^Reboot [A-Z]\s*[—·-]\s*/,'')}
function blockTotal(b){return ['timed','check','measure'].includes(b.type)?1:Number(b.sets)||1}
// Rep range for display: an explicit target wins, otherwise read it from the prescription text ("2 sets × 6–10 reps").
function repRange(b){if(b.targetReps)return String(b.targetReps);const m=/(?:×|\bx)\s*(\d+(?:\s*[–-]\s*\d+)?)\s*reps?\b/i.exec(b.detail||'');return m?m[1].replace(/\s+/g,''):''}
// The load rule for the session: an explicit field wins, otherwise the sentences of the session notes that state it.
function progressionLine(s){if(!s)return'';if(s.progression)return String(s.progression);return String(s.notes||'').split(/\.\s+(?=[A-Z])/).map(x=>x.trim().replace(/\.$/,'')).filter(x=>/working weight|increase by|per hand/i.test(x)).map(x=>x+'.').join(' ')}
function canRemoveSet(b,L){const own=(L.added||[]).some(x=>x.id===b.id),extra=own?blockTotal(b)>1:(Number(L.extraSets?.[b.id])||0)>0;return extra&&!L.blocks[b.id]?.sets?.[blockTotal(b)-1]?.done}
function adjustControls(b,L){
  if(L.blocks[b.id]?.skipped)return '';
  const id=esc(b.id),logged=blockHasSets(L,b.id);
  if(b.added)return logged?'':`<div class="adjust-row"><button class="text-button" onclick="removeAdded('${id}')">Remove this exercise</button></div>`;
  if(!['sets','work'].includes(b.type||'sets'))return '';
  if(logged)return '';
  if(ADJ?.kind==='swap'&&ADJ.bid===b.id)return `<div class="adjust-form"><label class="field-label" for="swapName">Doing something else instead?</label><input class="measure-input" id="swapName" maxlength="80" placeholder="Exercise or machine name" autocomplete="off" value="${esc(ADJ.name||'')}" oninput="if(ADJ)ADJ.name=this.value"><button class="btn primary" onclick="swapExercise('${id}')">Use this for today</button><button class="btn small" onclick="ADJ=null;render()">Cancel</button></div>`;
  return `<div class="adjust-row">${b.swappedFrom?`<button class="text-button" onclick="undoSwap('${id}')">Back to ${esc(b.swappedFrom)}</button>`:''}<button class="text-button" onclick="ADJ={kind:'swap',bid:'${id}'};render();$('swapName')?.focus()">${b.swappedFrom?'Change again':'Swap exercise'}</button></div>`;
}
function blockSummary(b){return b.type==='timed'?b.detail||'Timed effort':b.type==='check'?'Complete at your pace':b.type==='measure'?'Record measurements':`${blockTotal(b)} ${blockTotal(b)===1?'set':'sets'}${repRange(b)?' × '+repRange(b)+' reps':''}${b.targetWeight!=null?' · '+targetIn(b.targetWeight)+' '+unit():''}`}
function shortDate(at){const d=new Date(/^\d{4}-\d{2}-\d{2}$/.test(at)?at+'T12:00:00':at);return Number.isNaN(d.getTime())?'Date unavailable':d.toLocaleDateString([],{month:'short',day:'numeric'})}
function sessionLibrary(){const all=new Map(Object.values(j('sessionArchive',{})).map(s=>[s.id,s]));for(const s of ALLSESS)all.set(s.id,s);return [...all.values()]}
function exerciseKey(b){return b.exerciseId||b.name.trim().toLowerCase().replace(/\s+/g,' ')}
function exerciseHistory(){
  const groups=new Map();
  for(const s of sessionLibrary()){
    const L=log[s.id];if(!L?.completed)continue;
    for(const b of blocksOf(s)){
      const sets=(L.blocks?.[b.id]?.sets||[]).filter(st=>st?.done&&(st.r||st.w));if(!sets.length)continue;
      const key=exerciseKey(b);if(!groups.has(key))groups.set(key,{key,name:b.name,entries:[]});
      groups.get(key).entries.push({sid:s.id,at:L.completedAt,sets});
    }
  }
  return [...groups.values()].map(g=>({...g,entries:g.entries.sort((a,b)=>(b.at||'').localeCompare(a.at||''))})).sort((a,b)=>a.name.localeCompare(b.name));
}
function lastExercise(b){return exerciseHistory().find(g=>g.key===exerciseKey(b))?.entries.find(e=>e.sid!==S?.id)||null}
function weightIn(st){if(st.w==null||st.w==='')return '';const w=Number(st.w);if(!Number.isFinite(w))return '';return (st.u||'lb')===unit()?st.w:String(Math.round((unit()==='kg'?w/KG2LB:w*KG2LB)*100)/100)}
function formatSets(sets){return sets.map(st=>`${st.w!==''&&st.w!=null?weightIn(st)+' '+unit():'Bodyweight'}${st.r?' × '+st.r:''}`).join(' · ')}
function draftValue(id,fallback){return DRAFTS[`${S.id}:${unit()}:${id}`]??fallback}
function clearBlockDrafts(bid,i){for(const u of ['lb','kg'])for(const kind of ['w','r'])delete DRAFTS[`${S.id}:${u}:${kind}_${bid}_${i}`];sv('setdrafts',DRAFTS)}
// A note or rating alone stays on the device until work is logged, so a workout left before any set leaves nothing on the server.
function saveNotes(value){if(!S)return;log[S.id].notes=value;if(hasLoggedWork(log[S.id]))autoSync();else store.save(log)}
function restFor(b){const n=parseFloat(j('restTimes',{})[exerciseKey(b)]??b.rest??90);return Number.isFinite(n)&&n>=0?n:90}
function setRest(bid,n){const b=blocksOf(S).find(x=>x.id===bid);if(!b)return;const prefs=j('restTimes',{});prefs[exerciseKey(b)]=Number(n);sv('restTimes',prefs)}
function undoSkip(id){log[S.id].blocks[id].skipped=false;autoSync();render()}
function validWeight(v){if(v.trim()==='')return true;const n=Number(v);if(!Number.isFinite(n)||n<0){toastMsg('Enter a valid weight, or leave it blank for bodyweight.');return false}return true}
function syncLabel(){
  if(!cfg())return 'Saved on this device';
  if(outbox().length)return navigator.onLine===false?'Saved here · waiting for connection':'Saved here · sync pending';
  if(S&&j('outbox_dead',[]).some(e=>e.body?.sessionId===S.id)&&!log[S.id]?.synced)return 'Saved here · sync needs attention';
  return S&&log[S.id]?.synced?'Synced':'Saved on this device';
}
function updateSaveState(){const el=$('saveState');if(el)el.textContent=syncLabel()}

function clearAllBlockDrafts(bid){for(const k of Object.keys(DRAFTS)){const f=k.split(':').pop();if(k.startsWith(S.id+':')&&/^[wr]_/.test(f)&&f.slice(2).replace(/_\d+$/,'')===bid)delete DRAFTS[k]}sv('setdrafts',DRAFTS)}
function clearDraft(id){for(const u of ['lb','kg'])delete DRAFTS[`${S.id}:${u}:${id}`];sv('setdrafts',DRAFTS)}
function advanceExercise(bid){
  const i=blocksOf(S).findIndex(b=>b.id===bid),L=log[S.id];
  const unfinished=b=>!L.blocks[b.id].skipped&&L.blocks[b.id].sets.filter(st=>st?.done).length<blockTotal(b);
  const next=blocksOf(S).slice(i).find(unfinished)||blocksOf(S).slice(0,i).find(unfinished);
  EXP=next?.id||bid;
}
