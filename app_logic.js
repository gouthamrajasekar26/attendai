// ═══════════════════════════════════════════════════════════
//  AttendAI — Complete Web Application Logic
//  Face Recognition + Liveness + Enrollment in browser
// ═══════════════════════════════════════════════════════════

const API = window.location.origin;
const MODEL_URL = `${API}/weights`;

// ─── State ───────────────────────────────────────────────────
let modelsLoaded = false, modelsLoading = false;
let faceMatcher = null;
let knownUsers = [];
let allAtData = [], allStudents = [];
let modalCallback = null;

// Scan state machine per roll_id
let scanStates = {};    // { [roll_id]: {startTime, challenge:'CENTER'|'TURN', done} }
let todayMarked = new Set();
let scanLoop = null, scanStream = null;

// Enrollment state
let enrollStream = null, enrollLoop = null;
let enrollSamples = [], enrollCapturing = false;
const ENROLL_TARGET = 20;

// ─── Clock ───────────────────────────────────────────────────
function startClock() {
  const el = document.getElementById('live-time');
  setInterval(() => {
    el.textContent = new Date().toLocaleTimeString('en-US',
      {hour:'2-digit', minute:'2-digit', second:'2-digit'});
  }, 1000);
}

// ─── Auth ────────────────────────────────────────────────────
async function doLogin() {
  const u = document.getElementById('u-input').value.trim();
  const p = document.getElementById('p-input').value;
  const errEl = document.getElementById('login-error');
  const btnTxt = document.getElementById('login-btn-text');
  if (!u || !p) { errEl.textContent = 'Enter credentials.'; return; }
  document.getElementById('login-btn').disabled = true;
  btnTxt.innerHTML = '<span class="spin">⟳</span> Signing in…';
  errEl.textContent = '';
  try {
    const res = await fetch(`${API}/login`, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({username:u, password:p})
    });
    if (res.ok) {
      document.getElementById('login-screen').style.display = 'none';
      document.getElementById('app').classList.add('visible');
      initApp();
    } else { errEl.textContent = 'Invalid username or password.'; }
  } catch { errEl.textContent = '⚠ Cannot reach server — start app.py first.'; }
  document.getElementById('login-btn').disabled = false;
  btnTxt.textContent = 'Sign In';
}
function doLogout() { stopScan(); stopEnroll(); window.location.reload(); }

// ─── Init ────────────────────────────────────────────────────
function initApp() {
  startClock();
  refreshDashboard();
  setTodayDate();
  setInterval(refreshDashboard, 30000);
  ensureModels();  // start loading in background
}

// ─── Page Navigation ─────────────────────────────────────────
const PAGE_TITLES = {
  dashboard:'Dashboard', scan:'Scan Attendance',
  attendance:'Attendance Log', analytics:'Analytics',
  enrollment:'Enrollment', students:'Students'
};
function showPage(id, btn) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  document.getElementById('page-'+id).classList.add('active');
  if (btn) btn.classList.add('active');
  document.getElementById('topbar-title').textContent = PAGE_TITLES[id] || id;

  // Cleanup camera if leaving
  if (id !== 'scan') stopScan();
  if (id !== 'enrollment') stopEnroll();

  if (id === 'dashboard')  refreshDashboard();
  if (id === 'attendance') { setTodayDate(); fetchAttendance(); }
  if (id === 'analytics')  loadAnalytics();
  if (id === 'students')   loadStudents();
  if (id === 'scan')       initScanPage();
}

// ═══════════════════════════════════════════════════════════
//  FACE-API.JS MODEL LOADING
// ═══════════════════════════════════════════════════════════
async function ensureModels() {
  if (modelsLoaded || modelsLoading) return;
  modelsLoading = true;
  try {
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
      faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
      faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
    ]);
    modelsLoaded = true;
    modelsLoading = false;
    console.log('[AttendAI] Face models loaded ✓');
  } catch(e) {
    modelsLoading = false;
    console.error('[AttendAI] Model load failed:', e);
  }
}

async function loadKnownFaces() {
  try {
    knownUsers = await fetch(`${API}/users/face-descriptors`).then(r=>r.json());
    if (!knownUsers.length) { faceMatcher = null; return 0; }
    const labeled = knownUsers.map(u => new faceapi.LabeledFaceDescriptors(
      `${u.roll_id}|||${u.name}`,
      u.descriptors.map(d => new Float32Array(d))
    ));
    faceMatcher = new faceapi.FaceMatcher(labeled, 0.5);
    return knownUsers.length;
  } catch(e) {
    console.warn('Could not load known faces:', e);
    return 0;
  }
}

// ═══════════════════════════════════════════════════════════
//  LIVENESS — Eye Aspect Ratio (EAR) for blink detection
// ═══════════════════════════════════════════════════════════
// eyePoints: array of 6 face-api.js Point objects {x, y}
// EAR ~ 0.25-0.35 when open; drops below 0.20 when blinking
function computeEAR(eyePoints) {
  const d = (a, b) => Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);
  const A = d(eyePoints[1], eyePoints[5]); // upper-left  to lower-left
  const B = d(eyePoints[2], eyePoints[4]); // upper-right to lower-right
  const C = d(eyePoints[0], eyePoints[3]); // outer corner to inner corner
  return C > 1 ? (A + B) / (2.0 * C) : 0.3; // 0.3 = safe open default
}

const EAR_BLINK_THRESH = 0.27; // raised to 0.27 to catch looser/faster blinks
const SCAN_SECONDS     = 3;    // identity confirmation time before liveness

// ═══════════════════════════════════════════════════════════
//  SCAN ATTENDANCE PAGE
// ═══════════════════════════════════════════════════════════
async function initScanPage() {
  const statusEl = document.getElementById('scan-model-status');
  statusEl.textContent = 'Loading face models…';
  statusEl.className = 'model-status loading';
  await ensureModels();
  if (!modelsLoaded) {
    statusEl.textContent = '⚠ Models failed. Run download_models.py then restart app.py.';
    statusEl.className = 'model-status error';
    return;
  }
  const count = await loadKnownFaces();
  // Load today's already-marked
  try {
    const today = await fetch(`${API}/attendance/today`).then(r=>r.json());
    todayMarked = new Set(today.map(r=>r.roll_id));
    renderScanLog(today);
  } catch {}
  if (count === 0) {
    statusEl.textContent = '⚠ No students enrolled yet. Go to Enrollment first.';
    statusEl.className = 'model-status warning';
  } else {
    statusEl.textContent = `✓ Ready — ${count} student${count!==1?'s':''} enrolled`;
    statusEl.className = 'model-status ready';
  }
}

async function startScan() {
  const btn = document.getElementById('scan-btn');
  btn.disabled = true;
  try {
    scanStream = await navigator.mediaDevices.getUserMedia({video:{width:640,height:480,facingMode:'user'}});
    const vid = document.getElementById('scan-video');
    vid.srcObject = scanStream;
    await new Promise(r => vid.onloadedmetadata = r);
    vid.play();
    // Size canvas to video
    const cvs = document.getElementById('scan-canvas');
    cvs.width = vid.videoWidth; cvs.height = vid.videoHeight;
    document.getElementById('scan-placeholder').style.display = 'none';
    document.getElementById('scan-camwrap').style.display = 'block';
    btn.textContent = '⏹ Stop Scanner';
    btn.disabled = false;
    btn.onclick = stopScan;
    runScanLoop();
  } catch(e) {
    alert('Camera access denied or unavailable. Check browser permissions.');
    btn.disabled = false;
  }
}

function stopScan() {
  if (scanLoop) { cancelAnimationFrame(scanLoop); scanLoop = null; }
  if (scanStream) { scanStream.getTracks().forEach(t=>t.stop()); scanStream = null; }
  const vid = document.getElementById('scan-video');
  if (vid) vid.srcObject = null;
  const wrap = document.getElementById('scan-camwrap');
  const ph   = document.getElementById('scan-placeholder');
  if (wrap) wrap.style.display = 'none';
  if (ph)   ph.style.display = 'flex';
  const btn = document.getElementById('scan-btn');
  if (btn) { btn.textContent = '🎥 Start Scanner'; btn.disabled = false; btn.onclick = startScan; }
  scanStates = {};
}

async function runScanLoop() {
  const vid = document.getElementById('scan-video');
  const cvs = document.getElementById('scan-canvas');
  const ctx = cvs.getContext('2d');
  const opts = new faceapi.TinyFaceDetectorOptions({inputSize:320, scoreThreshold:0.5});

  async function tick() {
    if (!scanStream) return;
    const detections = await faceapi.detectAllFaces(vid, opts)
      .withFaceLandmarks().withFaceDescriptors();

    ctx.clearRect(0, 0, cvs.width, cvs.height);
    const now = Date.now();

    for (const det of detections) {
      // Mirror box X to align beautifully with the CSS-mirrored video
      const rawBox = det.detection.box;
      const box = { x: cvs.width - rawBox.x - rawBox.width, y: rawBox.y, width: rawBox.width, height: rawBox.height };
      const desc = det.descriptor;
      const lm   = det.landmarks;

      // Compute Eye Aspect Ratio for blink detection
      const leftEAR  = computeEAR(lm.getLeftEye());
      const rightEAR = computeEAR(lm.getRightEye());
      const avgEAR   = (leftEAR + rightEAR) / 2;

      let name = 'Unknown', rollId = null, color = '#ff2a2a';
      let label = 'UNAUTHORIZED', progress = 0;

      if (faceMatcher) {
        const match = faceMatcher.findBestMatch(desc);
        if (match.label !== 'unknown') {
          const parts = match.label.split('|||');
          rollId = parts[0]; name = parts[1];
          color  = '#ffb700'; // Amber
          label  = 'IDENTIFIED';

          if (todayMarked.has(rollId)) {
            color = '#00d2ff'; label = 'ALREADY RECORDED'; progress = 1;
          } else {
            if (!scanStates[rollId]) {
              scanStates[rollId] = { startTime: now, eyeOpen: true, blinkCount: 0, done: false };
            }
            const st      = scanStates[rollId];
            const elapsed = (now - st.startTime) / 1000;
            progress      = Math.min(1, elapsed / SCAN_SECONDS);

            if (elapsed < SCAN_SECONDS) {
              // Phase 1 — identity confirmation
              label = `SCANNING: ${Math.ceil(SCAN_SECONDS - elapsed)}s`;
              color = '#ffb700';

            } else if (!st.done) {
              // Phase 2 — eye blink liveness
              if (avgEAR < EAR_BLINK_THRESH && st.eyeOpen) {
                st.eyeOpen = false;           // eye just closed
                label = 'BLINK DETECTED...'; color = '#00d2ff';
              } else if (avgEAR >= EAR_BLINK_THRESH && !st.eyeOpen) {
                st.eyeOpen = true;            // eye re-opened = full blink
                st.blinkCount++;
                if (st.blinkCount >= 1) {
                  st.done = true;
                  markAttendanceWeb(name, rollId);
                  label = 'VERIFIED'; color = '#00d2ff'; progress = 1;
                }
              } else {
                label = avgEAR < EAR_BLINK_THRESH ? 'BLINK DETECTED...' : '⬡ PLEASE BLINK SLOWLY';
                color = avgEAR < EAR_BLINK_THRESH ? '#00d2ff' : '#ffb700';
              }

            } else {
              color = '#00d2ff'; label = 'VERIFIED'; progress = 1;
            }
          }
        }
      }

      drawFaceBox(ctx, box, color, label, name, progress);
    }

    scanLoop = requestAnimationFrame(tick);
  }
  tick();
}


function drawFaceBox(ctx, box, color, label, name, progress) {
  const {x, y, width, height} = box;
  
  // Animus high-tech sharp corners
  const d = 16; 
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x+d, y); ctx.lineTo(x, y); ctx.lineTo(x, y+d); // TL
  ctx.moveTo(x+width-d, y); ctx.lineTo(x+width, y); ctx.lineTo(x+width, y+d); // TR
  ctx.moveTo(x+d, y+height); ctx.lineTo(x, y+height); ctx.lineTo(x, y+height-d); // BL
  ctx.moveTo(x+width-d, y+height); ctx.lineTo(x+width, y+height); ctx.lineTo(x+width, y+height-d); // BR
  ctx.stroke();

  // Subtle grid/HUD crosshair on the face
  ctx.beginPath();
  ctx.strokeStyle = 'rgba(0,210,255,0.15)';
  ctx.lineWidth = 1;
  ctx.moveTo(x + width/2, y); ctx.lineTo(x + width/2, y + height);
  ctx.moveTo(x, y + height/2); ctx.lineTo(x + width, y + height/2);
  ctx.stroke();

  // Label background (Sharp)
  const lh = 42, lw = Math.max(220, width);
  ctx.fillStyle = 'rgba(3,8,14,0.9)';
  ctx.fillRect(x, y - lh - 4, lw, lh);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y - lh - 4, lw, lh);

  // Name + label text
  ctx.fillStyle = '#c2e2f2'; ctx.font = '300 13px Inter,sans-serif';
  ctx.fillText(name.toUpperCase(), x+8, y-lh+18);
  ctx.fillStyle = color;     ctx.font = 'bold 10px Inter,sans-serif';
  ctx.letterSpacing = '1px';
  ctx.fillText(label, x+8, y-lh+33);
  ctx.letterSpacing = '0px';

  // Progress Bar
  if (progress > 0 && progress < 1) {
    const bw = width, bh = 2, by = y + height + 6;
    ctx.fillStyle = 'rgba(0,210,255,0.2)';
    ctx.fillRect(x, by, bw, bh);
    ctx.fillStyle = color;
    ctx.fillRect(x, by, bw * progress, bh);
  }
}

// Keeping roundRect exactly as is, just in case other parts of the UI need it
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x+r,y);
  ctx.lineTo(x+w-r,y); ctx.quadraticCurveTo(x+w,y,x+w,y+r);
  ctx.lineTo(x+w,y+h-r); ctx.quadraticCurveTo(x+w,y+h,x+w-r,y+h);
  ctx.lineTo(x+r,y+h); ctx.quadraticCurveTo(x,y+h,x,y+h-r);
  ctx.lineTo(x,y+r); ctx.quadraticCurveTo(x,y,x+r,y);
  ctx.closePath();
}

async function markAttendanceWeb(name, rollId) {
  if (todayMarked.has(rollId)) return;
  todayMarked.add(rollId);
  try {
    const res = await fetch(`${API}/attendance/mark`, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({name, roll_id: rollId})
    });
    const data = await res.json();
    if (data.success) {
      addScanLogEntry({name, roll_id:rollId, status:data.status, time:data.time});
      showScanToast(`⬡ ${name} marked ${data.status==='P'?'Present':'Late'}`,'success');
    }
  } catch(e) { console.error(e); }
}

function renderScanLog(records) {
  const el = document.getElementById('scan-log-body');
  if (!records.length) { el.innerHTML='<div class="log-empty">No records yet today</div>'; return; }
  el.innerHTML = records.slice().reverse().map(r=>`
    <div class="log-entry">
      <div class="log-avatar">${r.name.split(' ').map(w=>w[0]).join('').substring(0,2)}</div>
      <div class="log-info">
        <div class="log-name">${r.name}</div>
        <div class="log-roll">${r.roll_id} · ${r.time}</div>
      </div>
      <span class="badge ${r.status==='P'?'badge-p':'badge-l'}">${r.status==='P'?'Present':'Late'}</span>
    </div>`).join('');
}

function addScanLogEntry(r) {
  const el = document.getElementById('scan-log-body');
  if (el.querySelector('.log-empty')) el.innerHTML='';
  const div = document.createElement('div');
  div.className = 'log-entry log-new';
  div.innerHTML = `
    <div class="log-avatar">${r.name.split(' ').map(w=>w[0]).join('').substring(0,2)}</div>
    <div class="log-info">
      <div class="log-name">${r.name}</div>
      <div class="log-roll">${r.roll_id} · ${r.time}</div>
    </div>
    <span class="badge ${r.status==='P'?'badge-p':'badge-l'}">${r.status==='P'?'Present':'Late'}</span>`;
  el.prepend(div);
  setTimeout(()=>div.classList.remove('log-new'),1000);
}

function showScanToast(msg, type) {
  const toast = document.getElementById('scan-toast');
  toast.textContent = msg;
  toast.className = `scan-toast show toast-${type}`;
  setTimeout(()=>toast.className='scan-toast',3500);
}

// ═══════════════════════════════════════════════════════════
//  BROWSER ENROLLMENT
// ═══════════════════════════════════════════════════════════
async function startEnroll() {
  const name   = document.getElementById('enroll-name').value.trim();
  const rollId = document.getElementById('enroll-roll').value.trim();
  if (!name || !rollId) { setEnrollNotice('error','⚠ Enter name and Roll ID first.'); return; }

  await ensureModels();
  if (!modelsLoaded) { setEnrollNotice('error','⚠ Models not loaded. Run download_models.py'); return; }

  // Check duplicate via API
  try {
    const users = await fetch(`${API}/users`).then(r=>r.json());
    if (users.find(u=>u.roll_id===rollId)) {
      setEnrollNotice('error',`⚠ Roll ID "${rollId}" is already enrolled.`); return;
    }
  } catch {}

  enrollSamples = []; enrollCapturing = true;
  updateEnrollProgress(0);
  document.getElementById('enroll-start-btn').style.display='none';
  document.getElementById('enroll-stop-btn').style.display='inline-flex';
  document.getElementById('enroll-form-section').style.pointerEvents='none';
  setEnrollNotice('info','📷 Position your face in the camera. Capturing automatically…');

  try {
    enrollStream = await navigator.mediaDevices.getUserMedia({video:{width:640,height:480,facingMode:'user'}});
    const vid = document.getElementById('enroll-video');
    vid.srcObject = enrollStream;
    await new Promise(r=>vid.onloadedmetadata=r);
    vid.play();
    const cvs = document.getElementById('enroll-canvas');
    cvs.width=vid.videoWidth; cvs.height=vid.videoHeight;
    document.getElementById('enroll-placeholder').style.display='none';
    document.getElementById('enroll-camwrap').style.display='block';
    runEnrollLoop(name, rollId);
  } catch { setEnrollNotice('error','⚠ Camera access denied.'); stopEnroll(); }
}

async function runEnrollLoop(name, rollId) {
  const vid = document.getElementById('enroll-video');
  const cvs = document.getElementById('enroll-canvas');
  const ctx = cvs.getContext('2d');
  const opts = new faceapi.TinyFaceDetectorOptions({inputSize:320, scoreThreshold:0.5});
  let lastCapture = 0;

  async function tick() {
    if (!enrollCapturing || !enrollStream) return;
    const dets = await faceapi.detectAllFaces(vid, opts).withFaceLandmarks().withFaceDescriptors();
    ctx.clearRect(0, 0, cvs.width, cvs.height);

    if (dets.length === 1) {
      // Mirror box X to match the CSS-mirrored video
      const rawBox = dets[0].detection.box;
      const box = { x: cvs.width - rawBox.x - rawBox.width, y: rawBox.y, width: rawBox.width, height: rawBox.height };
      const done = enrollSamples.length >= ENROLL_TARGET;
      const color = done ? '#10b981' : '#3b82f6';
      drawFaceBox(ctx, box, color, done ? 'COMPLETE!' : `CAPTURING ${enrollSamples.length}/${ENROLL_TARGET}`, name, enrollSamples.length/ENROLL_TARGET);

      const now = Date.now();
      if (!done && now - lastCapture > 400) {
        enrollSamples.push(Array.from(dets[0].descriptor));
        lastCapture = now;
        updateEnrollProgress(enrollSamples.length);

        // After 3 samples, check for face duplicate against enrolled users
        if (enrollSamples.length === 3 && faceMatcher) {
          const testDesc = new Float32Array(enrollSamples[0]);
          const match = faceMatcher.findBestMatch(testDesc);
          if (match.label !== 'unknown') {
            const existingName = match.label.split('|||')[1];
            enrollCapturing = false;
            setEnrollNotice('error', `⚠ This face is already enrolled as "${existingName}". Cannot register the same person twice.`);
            stopEnroll();
            return;
          }
        }

        if (enrollSamples.length >= ENROLL_TARGET) {
          enrollCapturing = false;
          await saveEnrollment(name, rollId);
          return;
        }
      }
    } else if (dets.length === 0) {
      ctx.fillStyle = 'rgba(239,68,68,0.12)';
      ctx.fillRect(0, 0, cvs.width, cvs.height);
      ctx.fillStyle = '#ef4444'; ctx.font = 'bold 15px Inter,sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('No face detected — align your face in the camera', cvs.width/2, cvs.height/2);
      ctx.textAlign = 'left';
    } else {
      ctx.fillStyle = '#f59e0b'; ctx.font = 'bold 15px Inter,sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('Multiple faces — only one person allowed', cvs.width/2, cvs.height/2);
      ctx.textAlign = 'left';
    }
    enrollLoop = requestAnimationFrame(tick);
  }
  tick();
}

async function saveEnrollment(name, rollId) {
  setEnrollNotice('info','Saving to server…');
  try {
    const res = await fetch(`${API}/users/enroll-web`, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({name, roll_id:rollId, descriptors: enrollSamples})
    });
    const data = await res.json();
    if (data.success) {
      setEnrollNotice('success',`⬡ ENROLLMENT COMPLETE. Refresh Students page to verify.`);
      document.getElementById('enroll-name').value='';
      document.getElementById('enroll-roll').value='';
    } else {
      setEnrollNotice('error','⚠ ' + data.message);
    }
  } catch { setEnrollNotice('error','⚠ Server error. Make sure app.py is running.'); }
  stopEnroll();
  document.getElementById('enroll-form-section').style.pointerEvents='';
}

function stopEnroll() {
  enrollCapturing = false;
  if (enrollLoop) { cancelAnimationFrame(enrollLoop); enrollLoop=null; }
  if (enrollStream) { enrollStream.getTracks().forEach(t=>t.stop()); enrollStream=null; }
  const vid=document.getElementById('enroll-video');
  if (vid) vid.srcObject=null;
  const wrap=document.getElementById('enroll-camwrap');
  const ph=document.getElementById('enroll-placeholder');
  if(wrap) wrap.style.display='none';
  if(ph) ph.style.display='flex';
  document.getElementById('enroll-start-btn').style.display='inline-flex';
  document.getElementById('enroll-stop-btn').style.display='none';
  document.getElementById('enroll-form-section').style.pointerEvents='';
}

function updateEnrollProgress(count) {
  const pct = Math.round(count/ENROLL_TARGET*100);
  document.getElementById('enroll-prog-bar').style.width=pct+'%';
  document.getElementById('enroll-prog-text').textContent=`${count} / ${ENROLL_TARGET} samples`;
}
function setEnrollNotice(type,msg) {
  const el=document.getElementById('enroll-notice');
  el.className=`notice notice-${type}`;
  el.textContent=msg; el.style.display='flex';
}

// ═══════════════════════════════════════════════════════════
//  DASHBOARD
// ═══════════════════════════════════════════════════════════
async function refreshDashboard() {
  try {
    const [stats, weekly, today] = await Promise.all([
      fetch(`${API}/stats`).then(r=>r.json()),
      fetch(`${API}/attendance/weekly`).then(r=>r.json()),
      fetch(`${API}/attendance/today`).then(r=>r.json())
    ]);
    set('ds-today', stats.today_logs);
    set('ds-today-sub', `${stats.present_today} present · ${stats.late_today} late`);
    set('ds-enrolled', stats.enrolled_count);
    set('ds-rate', stats.attendance_rate+'%');
    set('ds-present', stats.present_today);
    set('ds-late', stats.late_today);
    set('ds-total', stats.total_logs);
    renderChart('weekly-chart', weekly, 160);
    renderTodayTable(today);
  } catch(e) { console.warn('Dashboard error:', e); }
}
function set(id,v){const e=document.getElementById(id);if(e)e.textContent=v;}

function renderTodayTable(data) {
  const tb = document.getElementById('ds-today-table');
  if (!data.length) { tb.innerHTML='<tr><td class="empty-row" colspan="4">No attendance yet today.</td></tr>'; return; }
  tb.innerHTML = data.slice().reverse().slice(0,10).map(r=>`<tr>
    <td style="font-weight:500">${r.name}</td>
    <td><code style="font-size:0.78rem;color:var(--text2)">${r.roll_id}</code></td>
    <td>${r.time}</td>
    <td><span class="badge ${r.status==='P'?'badge-p':'badge-l'}">${r.status==='P'?'Present':'Late'}</span></td>
  </tr>`).join('');
}

function renderChart(id, weekly, maxH) {
  const el = document.getElementById(id);
  if (!el) return;
  const maxC = Math.max(...weekly.map(d=>d.count), 1);
  el.innerHTML = weekly.map(d=>{
    const pH = Math.round(d.present/maxC*maxH);
    const lH = Math.round(d.late/maxC*maxH);
    return `<div class="chart-col">
      <div class="chart-bars" style="height:${maxH}px">
        <div class="bar bar-p" style="height:${Math.max(pH,1)}px" title="${d.present} present"></div>
        <div class="bar bar-l" style="height:${Math.max(lH,1)}px" title="${d.late} late"></div>
      </div>
      <div class="chart-day">${d.label}</div>
      <div class="chart-num">${d.count}</div>
    </div>`;
  }).join('');
}

// ═══════════════════════════════════════════════════════════
//  ATTENDANCE LOG
// ═══════════════════════════════════════════════════════════
function setTodayDate() {
  const el=document.getElementById('at-date');
  if(el&&!el.value) el.value=new Date().toISOString().split('T')[0];
}
async function fetchAttendance() {
  const date=document.getElementById('at-date').value;
  const url = date ? `${API}/attendance?date=${date}` : `${API}/attendance`;
  allAtData = await fetch(url).then(r=>r.json());
  filterAttendance();
}
function filterAttendance() {
  const q=document.getElementById('at-search').value.toLowerCase();
  const st=document.getElementById('at-status').value;
  const d=allAtData.filter(r=>
    (r.name.toLowerCase().includes(q)||r.roll_id.toLowerCase().includes(q))&&(!st||r.status===st));
  const tb=document.getElementById('at-tbody');
  set('at-count', d.length ? `Showing ${d.length} record${d.length!==1?'s':''}` : '');
  if(!d.length){tb.innerHTML='<tr><td class="empty-row" colspan="6">No records found.</td></tr>';return;}
  tb.innerHTML=d.map((r,i)=>`<tr>
    <td style="color:var(--text2)">${i+1}</td>
    <td style="font-weight:500">${r.name}</td>
    <td><code style="font-size:0.78rem;color:var(--text2)">${r.roll_id}</code></td>
    <td>${r.date}</td><td>${r.time}</td>
    <td><span class="badge ${r.status==='P'?'badge-p':'badge-l'}">${r.status==='P'?'Present':'Late'}</span></td>
  </tr>`).join('');
}
function clearFilters(){
  document.getElementById('at-date').value=new Date().toISOString().split('T')[0];
  document.getElementById('at-search').value='';
  document.getElementById('at-status').value='';
  fetchAttendance();
}
function exportCSV(){
  if(!allAtData.length){alert('No data.');return;}
  const rows=[['Name','Roll ID','Date','Time','Status']];
  allAtData.forEach(r=>rows.push([r.name,r.roll_id,r.date,r.time,r.status==='P'?'Present':'Late']));
  const a=document.createElement('a');
  a.href='data:text/csv;charset=utf-8,'+encodeURIComponent(rows.map(r=>r.join(',')).join('\n'));
  a.download=`attendance_${document.getElementById('at-date').value||'all'}.csv`;
  a.click();
}

// ═══════════════════════════════════════════════════════════
//  ANALYTICS
// ═══════════════════════════════════════════════════════════
async function loadAnalytics() {
  const weekly=await fetch(`${API}/attendance/weekly`).then(r=>r.json());
  const total7=weekly.reduce((s,d)=>s+d.count,0);
  const peak=weekly.reduce((a,b)=>a.count>=b.count?a:b);
  set('an-week-total',total7);
  set('an-peak',peak.count);
  set('an-peak-sub',`${peak.label}, ${peak.date}`);
  renderChart('analytics-chart',weekly,200);
  const enrolled=parseInt(document.getElementById('ds-enrolled').textContent)||1;
  const tb=document.getElementById('an-tbody');
  tb.innerHTML=weekly.map(d=>{
    const rate=Math.round(d.count/enrolled*100);
    return`<tr>
      <td style="font-weight:600">${d.label}</td><td>${d.date}</td>
      <td><span class="badge badge-p">${d.present}</span></td>
      <td><span class="badge badge-l">${d.late}</span></td>
      <td style="font-weight:600">${d.count}</td>
      <td><div style="display:flex;align-items:center;gap:8px">
        <div style="flex:1;height:5px;background:var(--border);border-radius:3px;min-width:50px">
          <div style="width:${Math.min(rate,100)}%;height:100%;background:var(--accent);border-radius:3px"></div>
        </div><span style="font-size:0.78rem;color:var(--text2)">${rate}%</span></div></td>
    </tr>`;
  }).join('');
}

// ═══════════════════════════════════════════════════════════
//  STUDENTS
// ═══════════════════════════════════════════════════════════
async function loadStudents() {
  try {
    const [users, att] = await Promise.all([
      fetch(`${API}/users`).then(r=>r.json()),
      fetch(`${API}/attendance`).then(r=>r.json())
    ]);
    
    // Group all system dates to calculate perfect attendance
    const systemDates = new Set();
    att.forEach(r => systemDates.add(r.date));
    const totalDays = systemDates.size;

    allStudents = users.map(s => {
      const sLogs = att.filter(r => r.roll_id === s.roll_id);
      const uniqueDaysAttended = new Set(sLogs.map(r => r.date)).size;
      const presentCount = sLogs.filter(r => r.status === 'P').length;
      
      let badges = [];
      if (uniqueDaysAttended > 0) badges.push({ico:'🔰', title:'Initiate (First Sync)', cls:'badge-info'});
      if (uniqueDaysAttended >= 5) badges.push({ico:'⚔️', title:'Adept (5+ Days)', cls:'badge-info'});
      if (uniqueDaysAttended >= 15) badges.push({ico:'🛡️', title:'Master (15+ Days)', cls:'badge-l'});
      if (totalDays > 0 && uniqueDaysAttended === totalDays) badges.push({ico:'🌟', title:'100% Sync', cls:'badge-p'});
      if (presentCount >= 5) badges.push({ico:'⏰', title:'Early Bird (5+ Presents)', cls:'badge-l'});

      // Compute streak
      sLogs.sort((a,b) => b.date.localeCompare(a.date)); // newest first
      let streak = 0;
      let checkDate = new Date();
      for(let i=0; i<30; i++) { // look back 30 days
        const dStr = checkDate.toISOString().split('T')[0];
        if (systemDates.has(dStr)) {
          if (sLogs.find(r=>r.date === dStr)) streak++; else break;
        }
        checkDate.setDate(checkDate.getDate() - 1);
      }
      if (streak >= 3) badges.push({ico:'🔥', title:`${streak} Day Streak`, cls:'badge-p'});

      return { ...s, badges };
    });
    
    renderStudents(allStudents);
  } catch(e) { 
    console.error(e);
    document.getElementById('stu-tbody').innerHTML='<tr><td class="empty-row" colspan="7">Could not load. Start app.py.</td></tr>'; 
  }
}

function renderStudents(data) {
  const tb=document.getElementById('stu-tbody');
  set('stu-count',`${data.length} student${data.length!==1?'s':''} enrolled`);
  if(!data.length){tb.innerHTML='<tr><td class="empty-row" colspan="7">No students enrolled yet.</td></tr>';return;}
  tb.innerHTML=data.map((s,i)=>{
    const initials=s.name.split(' ').map(w=>w[0]).join('').substring(0,2).toUpperCase();
    const bHTML = s.badges.map(b => `<span class="badge ${b.cls}" title="${b.title}" style="margin-right:4px;padding:0.2rem 0.4rem">${b.ico}</span>`).join('');
    
    return`<tr>
      <td style="color:var(--text2)">${i+1}</td>
      <td><div style="display:flex;align-items:center;gap:10px">
        <div class="stu-avatar">${initials}</div><span style="font-weight:500">${s.name}</span></div></td>
      <td><code style="font-size:0.78rem;color:var(--text2)">${s.roll_id}</code></td>
      <td><div style="display:flex;flex-wrap:wrap;gap:2px">${bHTML || '<span style="color:var(--text2);font-size:0.75rem">No Badges</span>'}</div></td>
      <td><span class="badge badge-info">${s.sample_count} samples</span></td>
      <td><span style="font-size:0.78rem;color:var(--text2)">${s.enrolled_at||'—'}</span></td>
      <td><button class="btn btn-danger btn-sm" onclick="confirmDelete('${s.roll_id}','${s.name.replace(/'/g,"\\'")}')">🗑 Remove</button></td>
    </tr>`;
  }).join('');
}
function filterStudents(){
  const q=document.getElementById('stu-search').value.toLowerCase();
  renderStudents(allStudents.filter(s=>s.name.toLowerCase().includes(q)||s.roll_id.toLowerCase().includes(q)));
}

// ═══════════════════════════════════════════════════════════
//  MODAL
// ═══════════════════════════════════════════════════════════
function confirmDelete(rollId,name){
  document.getElementById('modal-title').textContent='Remove Student';
  document.getElementById('modal-body').innerHTML=
    `<p style="color:var(--text2);font-size:0.9rem">Remove <strong style="color:var(--text)">${name}</strong> (${rollId})? Their biometric data will be permanently deleted.</p>`;
  modalCallback=()=>deleteStudent(rollId);
  document.getElementById('confirm-modal').classList.add('open');
}
function closeModal(){document.getElementById('confirm-modal').classList.remove('open');modalCallback=null;}
function modalConfirm(){if(modalCallback){modalCallback();closeModal();}}
async function deleteStudent(rollId){
  try{
    const res=await fetch(`${API}/users/${rollId}`,{method:'DELETE'});
    const d=await res.json();
    if(d.success) loadStudents(); else alert('Error: '+d.message);
  }catch{alert('Could not reach API.');}
}
document.addEventListener('DOMContentLoaded',()=>{
  document.getElementById('confirm-modal').addEventListener('click',function(e){if(e.target===this)closeModal();});
  document.getElementById('p-input').addEventListener('keydown',e=>{if(e.key==='Enter')doLogin();});
});
