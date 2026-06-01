/* PostureGuard v3 — app.js */
const $=id=>document.getElementById(id);
const loadingOv=$('loading-overlay'),errorOv=$('error-overlay'),errorMsg=$('error-msg');
const retryBtn=$('retry-btn'),appEl=$('app'),video=$('webcam'),canvas=$('canvas');
const ctx=canvas.getContext('2d'),camCont=$('cam-container'),camGlow=$('cam-glow');
const calOverlay=$('cal-overlay'),calNum=$('cal-num'),calBtn=$('cal-btn'),resetBtn=$('reset-btn');
const statusCard=$('status-card'),statusText=$('status-text'),statusTip=$('status-tip');
const sScore=$('s-score'),sBar=$('s-bar'),sSlouch=$('s-slouch'),sSession=$('s-session'),sStreak=$('s-streak');
const muteBtn=$('mute-btn'),sensSlider=$('sensitivity'),tipsList=$('tips-list');
const tlCanvas=$('timeline'),tlCtx=tlCanvas.getContext('2d');
const ringFill=$('ring-fill'),ringValue=$('ring-value');
const snoozeBtn=$('snooze-btn'),brandBadge=$('brand-badge');
const summaryBtn=$('summary-btn'),summaryBtn2=$('summary-btn-2');
const summaryModal=$('summary-modal'),summaryClose=$('summary-close');
const sumDur=$('sum-duration'),sumScore=$('sum-score'),sumSlouch=$('sum-slouch'),sumStreak=$('sum-streak');
const summaryCopy=$('summary-copy'),summaryNew=$('summary-new');
const settingsBtn=$('settings-btn'),settingsDrawer=$('settings-drawer'),settingsClose=$('settings-close');
const drawerBackdrop=$('drawer-backdrop'),breakInterval=$('break-interval');
const muteToggle=$('mute-toggle'),notifToggle=$('notif-toggle'),fullscreenBtn=$('fullscreen-btn');
const onboardOv=$('onboarding-overlay'),onboardNext=$('onboard-next'),onboardSkip=$('onboard-skip');
const toastCont=$('toast-container');
const paywallModal=$('paywall-modal'),paywallBtn=$('paywall-btn'),activationKey=$('activation-key'),activateBtn=$('activate-btn');

// State
let baseline=null,isCalibrating=false,calSamples=[];
let sessionStart=null,totalFrames=0,goodFrames=0;
let slouchStart=null,totalSlouchMs=0,streakStart=null,bestStreak=0,curStreak=0;
let lastState=null,muted=false,audioCtx=null,lastNotif=0,snoozed=false,snoozeEnd=0;
let breakAlertLast=0,wakeLock=null;
const SMOOTH=10;let scoreBuf=[];
let timeline=[],tlInterval=null;
const ACHIEVEMENTS={first:false,m5:false,m10:false,m30:false,hr1:false,perfect:false};

// Paywall State
let isPro=false,isLocked=false;
const FREE_LIMIT_SECONDS=600; // 10 minutes free limit
let activeTrackingSeconds=0;
const todayStr=new Date().toISOString().split('T')[0];
try{
  const savedDate=localStorage.getItem('pg_free_date_today');
  if(savedDate===todayStr){
    activeTrackingSeconds=parseInt(localStorage.getItem('pg_free_seconds_today')||'0');
  }else{
    localStorage.setItem('pg_free_date_today',todayStr);
    localStorage.setItem('pg_free_seconds_today','0');
  }
}catch(_){}

// Ring circumference = 2*pi*50 ~= 314
const CIRC=314;

// Posture math
const BASE_T={head:0.18,ear:0.15,sh:0.06};
const NOSE=0,L_EAR=7,R_EAR=8,L_SH=11,R_SH=12,L_ELB=13,R_ELB=14,L_WR=15,R_WR=16;
const ALL_PTS=[NOSE,L_EAR,R_EAR,L_SH,R_SH,L_ELB,R_ELB,L_WR,R_WR];
const SKY='#7dd3fc',SKY_G='rgba(125,211,252,0.35)';

function getT(){const s=parseInt(sensSlider.value);const m=1.5-(s-1)*0.225;return{head:BASE_T.head*m,ear:BASE_T.ear*m,sh:BASE_T.sh*m};}

function metrics(lm){
  const shW=Math.abs(lm[L_SH].x-lm[R_SH].x);if(shW<0.01)return null;
  const shMY=(lm[L_SH].y+lm[R_SH].y)/2,earMY=(lm[L_EAR].y+lm[R_EAR].y)/2;
  return{head:(shMY-lm[NOSE].y)/shW,ear:(shMY-earMY)/shW,tilt:Math.abs(lm[L_SH].y-lm[R_SH].y)/shW};
}

function evaluate(m){
  if(!baseline||!m)return null;
  const T=getT();
  const hD=(baseline.head-m.head)/Math.abs(baseline.head||0.01);
  const eD=(baseline.ear-m.ear)/Math.abs(baseline.ear||0.01);
  const sD=m.tilt-baseline.tilt;
  const hB=hD>T.head,eB=eD>T.ear,sB=sD>T.sh;
  const hW=hD>T.head*0.7,eW=eD>T.ear*0.7;
  let level='good';
  if((hB&&eB)||(hB&&sB)||(eB&&sB)||hD>T.head*1.8)level='bad';
  else if(hW||eW||sB)level='warn';
  const score=Math.max(0,Math.min(1,Math.max(0,1-hD/T.head)*0.4+Math.max(0,1-eD/T.ear)*0.35+Math.max(0,1-sD/T.sh)*0.25));
  return{level,score};
}

function smooth(r){
  scoreBuf.push(r.score);if(scoreBuf.length>SMOOTH)scoreBuf.shift();
  const avg=scoreBuf.reduce((a,b)=>a+b,0)/scoreBuf.length;
  let level='good';if(avg<0.45)level='bad';else if(avg<0.65)level='warn';
  return{level,score:avg};
}

// Toast
function toast(icon,title,msg,type='info',dur=4000){
  const el=document.createElement('div');el.className=`toast ${type}`;
  el.innerHTML=`<span class="toast-icon">${icon}</span><div class="toast-body"><div class="toast-title">${title}</div><div class="toast-msg">${msg}</div></div><button class="toast-close">✕</button>`;
  toastCont.appendChild(el);
  el.querySelector('.toast-close').onclick=()=>dismissToast(el);
  if(dur>0)setTimeout(()=>dismissToast(el),dur);
  return el;
}
function dismissToast(el){el.classList.add('exit');setTimeout(()=>el.remove(),280);}

// Beep
function beep(freq,vol=0.08){
  if(muted)return;
  try{if(!audioCtx)audioCtx=new(window.AudioContext||window.webkitAudioContext)();
    const o=audioCtx.createOscillator(),g=audioCtx.createGain();
    o.connect(g);g.connect(audioCtx.destination);o.frequency.value=freq;o.type='sine';
    g.gain.setValueAtTime(vol,audioCtx.currentTime);g.gain.exponentialRampToValueAtTime(0.001,audioCtx.currentTime+0.45);
    o.start();o.stop(audioCtx.currentTime+0.45);}catch(_){}
}

// Notifications
function sendNotif(msg){
  if(Date.now()-lastNotif<15000)return;
  if('Notification'in window&&Notification.permission==='granted'){
    lastNotif=Date.now();new Notification('PostureGuard',{body:msg,silent:muted});
  }
}

// Format time
function fmt(s){return s<60?s+'s':Math.floor(s/60)+':'+String(s%60).padStart(2,'0');}

// Score ring
function updateRing(score,level){
  const offset=CIRC-(score*CIRC);
  ringFill.style.strokeDashoffset=offset;
  const colors={good:'#00e676',warn:'#ffd600',bad:'#ff1744'};
  ringFill.style.stroke=colors[level]||'var(--brd)';
  ringValue.textContent=score>0?Math.round(score*100)+'%':'—';
  ringValue.className='ring-value '+(level||'');
}

// Tips
const TIPS={
  good:['Great form! Keep your ears over shoulders.','Feet flat, back supported.','Screen at eye level.'],
  warn:['Gently pull your shoulders back.','Lift your chin slightly.','Are your ears over your shoulders?'],
  bad:['Sit up straight — roll shoulders back.','Head too far forward. Tuck your chin.','Stand up and stretch for 10 seconds!']
};
function showTip(level){
  const list=TIPS[level]||TIPS.good;
  tipsList.innerHTML=`<li class="active-tip">${list[Math.floor(Math.random()*list.length)]}</li>`;
}

// Achievements
const BADGE_DEF=[
  {id:'badge-first',key:'first',icon:'🎯',name:'First Calibration',msg:'You set your first posture baseline!'},
  {id:'badge-5min', key:'m5',  icon:'⏱️',name:'5-Min Streak',    msg:'5 minutes of great posture!'},
  {id:'badge-10min',key:'m10', icon:'🔥',name:'10-Min Streak',   msg:'10 minutes on fire!'},
  {id:'badge-30min',key:'m30', icon:'⚡',name:'30-Min Session',  msg:'Half hour in the zone!'},
  {id:'badge-1hr',  key:'hr1', icon:'💎',name:'1-Hour Session',  msg:'One full hour — legendary!'},
  {id:'badge-perfect',key:'perfect',icon:'🌟',name:'Perfect Score',msg:'90%+ good posture score!'}
];
function unlock(key){
  if(ACHIEVEMENTS[key])return;
  ACHIEVEMENTS[key]=true;
  try{const saved=JSON.parse(localStorage.getItem('pg_badges')||'{}');saved[key]=true;localStorage.setItem('pg_badges',JSON.stringify(saved));}catch(_){}
  const def=BADGE_DEF.find(b=>b.key===key);if(!def)return;
  const el=$(def.id);if(el){el.classList.remove('locked');el.classList.add('unlocked','just-unlocked');setTimeout(()=>el.classList.remove('just-unlocked'),600);}
  toast(def.icon,'Achievement Unlocked!',def.name,'info',5000);
  beep(880,0.06);
}
function loadBadges(){
  try{const saved=JSON.parse(localStorage.getItem('pg_badges')||'{}');
    BADGE_DEF.forEach(b=>{if(saved[b.key]){ACHIEVEMENTS[b.key]=true;const el=$(b.id);if(el){el.classList.remove('locked');el.classList.add('unlocked');}}});}catch(_){}
}
function checkAchievements(pct){
  if(baseline&&!ACHIEVEMENTS.first)unlock('first');
  if(curStreak>=300&&!ACHIEVEMENTS.m5)unlock('m5');
  if(curStreak>=600&&!ACHIEVEMENTS.m10)unlock('m10');
  if(sessionStart&&(Date.now()-sessionStart)>=1800000&&!ACHIEVEMENTS.m30)unlock('m30');
  if(sessionStart&&(Date.now()-sessionStart)>=3600000&&!ACHIEVEMENTS.hr1)unlock('hr1');
  if(pct>=90&&!ACHIEVEMENTS.perfect)unlock('perfect');
}

// Break reminder
function checkBreak(){
  const mins=parseInt(breakInterval.value);if(!mins||!sessionStart)return;
  const elapsed=Date.now()-sessionStart;const interval=mins*60000;
  if(elapsed>0&&Math.floor(elapsed/interval)>Math.floor(breakAlertLast/interval)){
    breakAlertLast=elapsed;
    toast('🧘','Break Time!',`You've been sitting for ${mins} minutes. Stand up and stretch!`,'warn',8000);
    beep(528,0.07);
  }
}

// Snooze
snoozeBtn.addEventListener('click',()=>{
  snoozed=true;snoozeEnd=Date.now()+300000;
  snoozeBtn.classList.add('hidden');
  toast('💤','Snoozed','Alerts paused for 5 minutes.','info',3000);
});

// Update UI
function updateUI(r){
  const lv=r.level,score=r.score;
  const now=Date.now();
  const isSnoozed=snoozed&&now<snoozeEnd;
  if(snoozed&&now>=snoozeEnd)snoozed=false;

  if(lv==='bad'&&lastState!=='bad'&&!isSnoozed){
    beep(440,0.1);sendNotif('Fix your posture! Sit up straight.');
    toast('🚨','Bad Posture!','Sit up — ears over shoulders.','bad',5000);
    slouchStart=slouchStart||now;streakStart=null;
    snoozeBtn.classList.remove('hidden');
  } else if(lv==='warn'&&lastState==='good'&&!isSnoozed){
    beep(330,0.07);
    toast('⚠️','Watch Your Posture','You\'re starting to slouch…','warn',3500);
  }
  if(lv==='good'&&lastState!=='good'){
    if(slouchStart){totalSlouchMs+=now-slouchStart;slouchStart=null;}
    if(!streakStart)streakStart=now;
    snoozeBtn.classList.add('hidden');snoozed=false;
    if(lastState==='bad')toast('✅','Good Posture!','Keep it up!','good',2500);
  }
  lastState=lv;

  // Classes
  [statusCard,camCont,camGlow].forEach(el=>{el.className=el.className.replace(/\b(good|warn|bad)\b/g,'').trim();el.classList.add(lv);});
  const labels={good:'Good Posture ✓',warn:'Watch Your Posture',bad:'Fix Your Posture!'};
  statusText.textContent=labels[lv];statusText.className='status-text '+lv;
  const subs={good:'Keep it up!',warn:'You\'re starting to slouch…',bad:'Sit up — ears over shoulders'};
  statusTip.textContent=subs[lv];

  updateRing(score,lv);

  // Stats
  totalFrames++;if(lv==='good')goodFrames++;
  const pct=Math.round((goodFrames/totalFrames)*100);
  sScore.textContent=pct+'%';sBar.style.width=pct+'%';
  const slNow=slouchStart?now-slouchStart:0;
  sSlouch.textContent=fmt(Math.round((totalSlouchMs+slNow)/1000));
  if(streakStart)curStreak=Math.round((now-streakStart)/1000);
  if(curStreak>bestStreak)bestStreak=curStreak;
  sStreak.textContent=bestStreak>0?fmt(bestStreak):'0s';
  if(sessionStart)sSession.textContent=fmt(Math.round((now-sessionStart)/1000));

  checkAchievements(pct);checkBreak();
}

// Timeline — area chart
function recordTL(level){timeline.push(level);if(timeline.length>300)timeline.shift();}
function drawTL(){
  const W=tlCanvas.width=tlCanvas.offsetWidth*window.devicePixelRatio;
  const H=tlCanvas.height=56*window.devicePixelRatio;
  tlCtx.clearRect(0,0,W,H);
  if(!timeline.length)return;
  const cols={good:'#00e676',warn:'#ffd600',bad:'#ff1744'};
  const segW=W/300;
  for(let i=0;i<timeline.length;i++){
    tlCtx.fillStyle=cols[timeline[i]]||'#1a1a2e';
    tlCtx.globalAlpha=0.85;
    tlCtx.fillRect(i*segW,0,Math.ceil(segW)+1,H);
  }
  tlCtx.globalAlpha=1;
}

// Skeleton
function drawSkeleton(lm){
  ctx.clearRect(0,0,canvas.width,canvas.height);
  const W=canvas.width,H=canvas.height;
  const conns=[[NOSE,L_EAR],[NOSE,R_EAR],[L_EAR,L_SH],[R_EAR,R_SH],[L_SH,R_SH],[L_SH,L_ELB],[R_SH,R_ELB],[L_ELB,L_WR],[R_ELB,R_WR]];
  ctx.lineCap='round';
  ctx.strokeStyle=SKY_G;ctx.lineWidth=5;
  for(const[a,b]of conns){ctx.beginPath();ctx.moveTo(lm[a].x*W,lm[a].y*H);ctx.lineTo(lm[b].x*W,lm[b].y*H);ctx.stroke();}
  ctx.strokeStyle=SKY;ctx.lineWidth=1.5;
  for(const[a,b]of conns){ctx.beginPath();ctx.moveTo(lm[a].x*W,lm[a].y*H);ctx.lineTo(lm[b].x*W,lm[b].y*H);ctx.stroke();}
  for(const i of ALL_PTS){const x=lm[i].x*W,y=lm[i].y*H;ctx.beginPath();ctx.arc(x,y,4,0,Math.PI*2);ctx.fillStyle=SKY_G;ctx.fill();ctx.beginPath();ctx.arc(x,y,2.5,0,Math.PI*2);ctx.fillStyle=SKY;ctx.fill();}
}

// MediaPipe
function onResults(results){
  if(canvas.width!==video.videoWidth){canvas.width=video.videoWidth;canvas.height=video.videoHeight;}
  if(isLocked){ctx.clearRect(0,0,canvas.width,canvas.height);return;}
  if(!results.poseLandmarks){ctx.clearRect(0,0,canvas.width,canvas.height);return;}
  const lm=results.poseLandmarks;
  if(isCalibrating){const m=metrics(lm);if(m)calSamples.push(m);drawSkeleton(lm);return;}
  if(baseline){const m=metrics(lm);if(m){const r=smooth(evaluate(m));updateUI(r);drawSkeleton(lm);}}
  else drawSkeleton(lm);
}

// Calibration
calBtn.addEventListener('click',()=>{
  if(isCalibrating)return;
  isCalibrating=true;calSamples=[];
  calBtn.classList.add('active');calBtn.textContent='Hold still…';
  calOverlay.classList.remove('hidden');
  brandBadge.textContent='CAL';brandBadge.classList.add('calibrating');
  let rem=3;calNum.textContent=rem;
  const iv=setInterval(()=>{rem--;if(rem>0)calNum.textContent=rem;else{clearInterval(iv);finishCal();}},1000);
});
function finishCal(){
  isCalibrating=false;calOverlay.classList.add('hidden');calBtn.classList.remove('active');calBtn.textContent='⊕ Re-Calibrate';
  brandBadge.textContent='LIVE';brandBadge.classList.remove('calibrating');
  if(calSamples.length<5){toast('❌','Calibration Failed','Not enough data. Try again.','bad',4000);return;}
  baseline={
    head:calSamples.reduce((s,m)=>s+m.head,0)/calSamples.length,
    ear:calSamples.reduce((s,m)=>s+m.ear,0)/calSamples.length,
    tilt:calSamples.reduce((s,m)=>s+m.tilt,0)/calSamples.length
  };
  try{localStorage.setItem('pg_baseline',JSON.stringify(baseline));}catch(_){}
  resetStats();sessionStart=Date.now();
  statusText.textContent='Calibrated ✓';statusText.className='status-text good';
  statusTip.textContent='Monitoring your posture…';
  showTip('good');
  toast('🎯','Calibrated!','PostureGuard is now monitoring you.','good',3500);
  if(tlInterval)clearInterval(tlInterval);
  tlInterval=setInterval(()=>{if(lastState){recordTL(lastState);drawTL();tickTracking();}},1000);
  unlock('first');
  acquireWakeLock();
}
function loadBaseline(){
  try{const s=localStorage.getItem('pg_baseline');if(s){baseline=JSON.parse(s);return true;}}catch(_){}
  return false;
}

// Reset
resetBtn.addEventListener('click',()=>{resetStats();toast('↺','Stats Reset','Session data cleared.','info',2500);});
function resetStats(){
  totalFrames=0;goodFrames=0;totalSlouchMs=0;slouchStart=null;
  curStreak=0;bestStreak=0;streakStart=null;scoreBuf=[];lastState=null;timeline=[];
  sessionStart=baseline?Date.now():null;breakAlertLast=0;
  sScore.textContent='—';sBar.style.width='0%';sSlouch.textContent='0s';sSession.textContent='0:00';sStreak.textContent='—';
  updateRing(0,null);drawTL();
}

// Mute
muteBtn.addEventListener('click',()=>{muted=!muted;muteBtn.textContent=muted?'🔕':'🔔';muteToggle.checked=muted;});
muteToggle.addEventListener('change',()=>{muted=muteToggle.checked;muteBtn.textContent=muted?'🔕':'🔔';});

// Settings drawer
function openDrawer(){settingsDrawer.classList.add('open');drawerBackdrop.classList.remove('hidden');}
function closeDrawer(){settingsDrawer.classList.remove('open');drawerBackdrop.classList.add('hidden');}
settingsBtn.addEventListener('click',openDrawer);
settingsClose.addEventListener('click',closeDrawer);
drawerBackdrop.addEventListener('click',closeDrawer);

// Color swatches
const ACCENTS={
  purple:{a:'#7c4dff',b:'#536dfe',ag:'rgba(124,77,255,0.28)',ad:'rgba(124,77,255,0.1)'},
  cyan:  {a:'#00b4d8',b:'#0077b6',ag:'rgba(0,180,216,0.28)', ad:'rgba(0,180,216,0.1)'},
  emerald:{a:'#00c853',b:'#00897b',ag:'rgba(0,200,83,0.28)', ad:'rgba(0,200,83,0.1)'},
  rose:  {a:'#ff4081',b:'#c2185b',ag:'rgba(255,64,129,0.28)',ad:'rgba(255,64,129,0.1)'}
};
document.querySelectorAll('.swatch').forEach(sw=>{
  sw.addEventListener('click',()=>{
    if(!isPro && sw.dataset.color!=='purple'){
      showPaywall();
      closeDrawer();
      return;
    }
    document.querySelectorAll('.swatch').forEach(s=>s.classList.remove('active'));
    sw.classList.add('active');
    const c=ACCENTS[sw.dataset.color];if(!c)return;
    const r=document.documentElement.style;
    r.setProperty('--accent',c.a);r.setProperty('--accent2',c.b);r.setProperty('--accent-g',c.ag);r.setProperty('--accent-d',c.ad);
  });
});

breakInterval.addEventListener('change', () => {
  if (!isPro && breakInterval.value !== '45' && breakInterval.value !== '0') {
    breakInterval.value = '45';
    showPaywall();
    closeDrawer();
  }
});

// Notification toggle
notifToggle.addEventListener('change',()=>{
  if(notifToggle.checked&&'Notification'in window&&Notification.permission==='default')Notification.requestPermission();
});

// Session summary
function openSummary(){
  if(!sessionStart){toast('ℹ️','No Session','Start a session first.','info',2500);return;}
  const dur=Math.round((Date.now()-sessionStart)/1000);
  const pct=totalFrames?Math.round((goodFrames/totalFrames)*100):0;
  const slNow=slouchStart?Date.now()-slouchStart:0;
  sumDur.textContent=fmt(dur);
  sumScore.textContent=pct+'%';
  sumSlouch.textContent=fmt(Math.round((totalSlouchMs+slNow)/1000));
  sumStreak.textContent=bestStreak>0?fmt(bestStreak):'0s';
  summaryModal.classList.remove('hidden');
}
summaryBtn.addEventListener('click',openSummary);
summaryBtn2.addEventListener('click',openSummary);
summaryClose.addEventListener('click',()=>summaryModal.classList.add('hidden'));
summaryModal.addEventListener('click',e=>{if(e.target===summaryModal)summaryModal.classList.add('hidden');});
summaryCopy.addEventListener('click',()=>{
  const txt=`PostureGuard Session Report\nDuration: ${sumDur.textContent}\nGood Posture: ${sumScore.textContent}\nSlouch Time: ${sumSlouch.textContent}\nBest Streak: ${sumStreak.textContent}`;
  navigator.clipboard.writeText(txt).then(()=>toast('📋','Copied!','Report copied to clipboard.','info',2500)).catch(()=>{});
});
summaryNew.addEventListener('click',()=>{summaryModal.classList.add('hidden');resetStats();toast('🆕','New Session','Stats have been reset.','info',2500);});

// Fullscreen
fullscreenBtn.addEventListener('click',()=>{
  const el=$('cam-container');
  if(!document.fullscreenElement)el.requestFullscreen&&el.requestFullscreen();
  else document.exitFullscreen&&document.exitFullscreen();
});

// WakeLock
async function acquireWakeLock(){
  if(!('wakeLock'in navigator))return;
  try{wakeLock=await navigator.wakeLock.request('screen');}catch(_){}
}

// Onboarding
let onboardStep=0;
const totalSteps=4;
function showStep(n){
  document.querySelectorAll('.onboard-step').forEach((el,i)=>{el.classList.toggle('active',i===n);});
  document.querySelectorAll('.dot').forEach((d,i)=>{d.classList.toggle('active',i===n);});
  onboardNext.textContent=n===totalSteps-1?'Get Started →':'Next →';
}
onboardNext.addEventListener('click',()=>{
  if(onboardStep<totalSteps-1){onboardStep++;showStep(onboardStep);}
  else{onboardOv.classList.add('hidden');try{localStorage.setItem('pg_onboarded','1');}catch(_){}}
});
onboardSkip.addEventListener('click',()=>{onboardOv.classList.add('hidden');try{localStorage.setItem('pg_onboarded','1');}catch(_){}});
document.querySelectorAll('.dot').forEach(d=>{d.addEventListener('click',()=>{onboardStep=parseInt(d.dataset.step);showStep(onboardStep);});});

// Sensitivity/tips
sensSlider.addEventListener('input',()=>{if(lastState)showTip(lastState);});
window.addEventListener('resize',()=>{if(timeline.length>0)drawTL();});

// Init
async function init(){
  try{
    if('Notification'in window&&Notification.permission==='default')Notification.requestPermission();
    
    // Server Activation Token Verification
    try {
      const savedToken = localStorage.getItem('pg_pro_token');
      if (savedToken) {
        const res = await fetch('/api/verify-token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: savedToken })
        });
        const data = await res.json();
        if (data.success && data.pro) {
          unlockApp(savedToken);
        } else {
          localStorage.removeItem('pg_pro_token');
        }
      }
    } catch(e) {}

    // Razorpay Redirect Parameter Listener
    const urlParams = new URLSearchParams(window.location.search);
    const rzpPayId = urlParams.get('razorpay_payment_id') || urlParams.get('payment_id');
    if (rzpPayId) {
      toast('⏳','Verifying Payment','Securing lifetime license...','info',4000);
      try {
        const res = await fetch('/api/verify-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paymentId: rzpPayId })
        });
        const data = await res.json();
        if (data.success && data.token) {
          unlockApp(data.token, true);
          window.history.replaceState({}, document.title, window.location.pathname);
        } else {
          toast('❌','Verification Failed', data.error || 'Invalid transaction ID.','bad',5000);
        }
      } catch(e) {
        toast('❌','Connection Error','Could not contact verification server.','bad',5000);
      }
    }

    const loadFill=$('load-fill');
    const pose=new Pose({locateFile:f=>`https://cdn.jsdelivr.net/npm/@mediapipe/pose/${f}`});
    pose.setOptions({modelComplexity:1,smoothLandmarks:true,enableSegmentation:false,minDetectionConfidence:0.5,minTrackingConfidence:0.5});
    pose.onResults(onResults);
    const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:{ideal:640},height:{ideal:480}}});
    video.srcObject=stream;await video.play();
    const camera=new Camera(video,{onFrame:async()=>{await pose.send({image:video});},width:640,height:480});
    await camera.start();
    loadingOv.classList.add('hidden');appEl.classList.remove('hidden');calBtn.disabled=false;
    loadBadges();
    
    // Force active tracking check upon reload
    if (!isPro && activeTrackingSeconds >= FREE_LIMIT_SECONDS) {
      lockAppForPaywall();
    }

    // Show onboarding for first-time users
    try{if(!localStorage.getItem('pg_onboarded'))onboardOv.classList.remove('hidden');}catch(_){}
    // Restore baseline
    if(loadBaseline()){
      sessionStart=Date.now();calBtn.textContent='⊕ Re-Calibrate';
      statusText.textContent='Baseline Restored ✓';statusText.className='status-text good';
      statusTip.textContent='Using saved calibration…';
      tlInterval=setInterval(()=>{if(lastState){recordTL(lastState);drawTL();tickTracking();}},1000);
      acquireWakeLock();
      toast('✅','Baseline Restored','Using your saved posture calibration.','good',3500);
    }
  }catch(err){
    loadingOv.classList.add('hidden');
    errorMsg.textContent=err.name==='NotAllowedError'?'Camera permission denied. Allow access and reload.':err.name==='NotFoundError'?'No camera found. Connect a webcam.':err.message||'Something went wrong.';
    errorOv.classList.remove('hidden');
  }
}

// Paywall control helpers
function showPaywall() {
  paywallModal.classList.remove('hidden');
}

function lockAppForPaywall() {
  isLocked = true;
  if (video) video.pause();
  showPaywall();
}

function unlockApp(token, isManual=false) {
  isPro = true;
  isLocked = false;
  paywallModal.classList.add('hidden');
  if (video && video.paused) video.play().catch(()=>{});
  brandBadge.textContent = 'PRO';
  brandBadge.style.background = 'linear-gradient(135deg,#ff4081,#7c4dff)';
  
  if (token) {
    try { localStorage.setItem('pg_pro_token', token); } catch(_) {}
  }
  if (isManual) {
    toast('💎','Pro Unlocked!','Welcome to PostureGuard Pro Lifetime.','good',5000);
  }
}

function tickTracking() {
  if (!isPro && !isLocked && lastState) {
    activeTrackingSeconds++;
    try { localStorage.setItem('pg_free_seconds_today', activeTrackingSeconds.toString()); } catch(_) {}
    if (activeTrackingSeconds >= FREE_LIMIT_SECONDS) {
      lockAppForPaywall();
    }
  }
}

// Paywall UI listeners
paywallBtn.addEventListener('click',()=>{
  // Simulate Razorpay dynamic success redirect link for testing locally
  const testUrl = window.location.origin + '/?payment_id=pay_test_' + Math.random().toString(36).substr(2, 9);
  toast('💳','Redirecting to Payment','Opening checkout page...','info',2000);
  setTimeout(()=>{
    window.location.href = testUrl;
  }, 1000);
});

activateBtn.addEventListener('click', async ()=>{
  const key = activationKey.value.trim();
  if(!key){
    toast('⚠️','Input Required','Please enter a payment ID.','warn',3000);
    return;
  }
  activateBtn.disabled = true;
  activateBtn.textContent = 'Verifying…';
  try {
    const res = await fetch('/api/verify-payment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentId: key })
    });
    const data = await res.json();
    if(data.success && data.token){
      unlockApp(data.token, true);
      activationKey.value = '';
    } else {
      toast('❌','Activation Failed', data.error || 'Invalid transaction ID.','bad',4000);
    }
  } catch(e) {
    toast('❌','Connection Error','Verification server is offline.','bad',4000);
  }
  activateBtn.disabled = false;
  activateBtn.textContent = 'Activate';
});

retryBtn.addEventListener('click',()=>{errorOv.classList.add('hidden');loadingOv.classList.remove('hidden');init();});
init();
