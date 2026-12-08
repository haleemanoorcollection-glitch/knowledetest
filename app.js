/* ============================================================
   AssabiqQuun Knowledge Test — Frontend
   ============================================================ */

const GAS_URL = 'https://script.google.com/macros/s/AKfycbyNTHP8oOS9ItktaUEQLLXhsn9radDVwCofNqKs9w8ZBOnDhKJ_nqtIHdT6TcpTUCrg/exec';
const WORKER_BASE = ''; // same origin (Pages Functions)
const POSTER_URL = 'https://raw.githubusercontent.com/haleemanoorcollection-glitch/congratsposter/main/IMG-20261028-WA0034(3).jpg';

/* -------- STATE -------- */
const state = {
  settings: {},
  questions: [],
  memberName: '',
  testCode: '',
  uplineName: '',
  answers: Array(10).fill(''),
  currentQ: 0,
  timerInterval: null,
  timerLeft: 0,
  countdownInterval: null,
  participantsInterval: null,
  geminiSocket: null,
  audioContext: null,
  audioQueue: [],
  isSpeaking: false,
  currentSpeakingQuestion: -1,
  testStarted: false,
  testLocked: false,
  uplineData: null,
  certMember: null,
  posterImage: null,
  selectedFont: "'Cinzel', serif",
  currentScreen: 'home'
};

/* -------- API HELPERS -------- */
async function gasCall(action, payload = {}) {
  const res = await fetch(GAS_URL, {
    method: 'POST',
    body: JSON.stringify({ action, ...payload })
  });
  return res.json();
}

async function workerCall(path, options = {}) {
  const res = await fetch(WORKER_BASE + path, options);
  return res.json();
}

/* -------- SCREEN NAV -------- */
function showScreen(name) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  const el = document.getElementById('screen-' + name);
  if (el) el.classList.add('active');
  state.currentScreen = name;
  window.scrollTo(0, 0);
}

/* -------- TOAST -------- */
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2200);
}

/* ============================================================
   TIME / SETTINGS
   ============================================================ */

function parseTimeToday_(hhmm) {
  // "17:50" → today's Date object at that time (local)
  if (!hhmm) return null;
  const parts = String(hhmm).trim().split(':');
  if (parts.length < 2) return null;
  const d = new Date();
  d.setHours(parseInt(parts[0], 10), parseInt(parts[1], 10), 0, 0);
  return d;
}

function updateTimeGate() {
  const btn = document.getElementById('btn-knowledge-test');
  const note = document.getElementById('lock-note');

  if (state.testLocked) {
    btn.disabled = true;
    note.textContent = 'Test completed for today';
    return;
  }

  const openTime = parseTimeToday_(state.settings.Open_Time);
  if (!openTime) {
    btn.disabled = false;
    note.textContent = 'Tap to begin';
    return;
  }

  const now = new Date();
  if (now >= openTime) {
    btn.disabled = false;
    note.textContent = 'Tap to begin';
  } else {
    btn.disabled = true;
    const diffMs = openTime - now;
    const mins = Math.floor(diffMs / 60000);
    const secs = Math.floor((diffMs % 60000) / 1000);
    note.textContent = `Opens at ${state.settings.Open_Time} (in ${mins}m ${secs}s)`;
  }
}

async function loadSettingsAndQuestions() {
  const data = await gasCall('getTestConfig');
  if (!data || !data.settings) throw new Error('Config load failed');
  state.settings = data.settings;
  state.questions = data.questions || [];
}

/* ============================================================
   ENTRY & VERIFICATION
   ============================================================ */

async function handleVerify() {
  const name = document.getElementById('input-member-name').value.trim();
  const code = document.getElementById('input-test-code').value.trim();
  const errEl = document.getElementById('entry-error');
  errEl.textContent = '';

  if (!name) { errEl.textContent = 'Please enter your name'; return; }
  if (!code) { errEl.textContent = 'Please enter your upline test code'; return; }

  document.getElementById('btn-verify').disabled = true;
  try {
    const res = await gasCall('verifyTestCode', { testCode: code });
    if (!res.valid) {
      errEl.textContent = 'Write the correct code of your upline';
      return;
    }
    state.memberName = name;
    state.testCode = code;
    state.uplineName = res.uplineName;
    document.getElementById('confirm-upline-text').innerHTML =
      `Kya aap <strong>${escapeHtml(res.uplineName)}</strong> ke member hain?`;
    document.getElementById('modal-confirm-upline').classList.add('active');
  } catch (e) {
    errEl.textContent = 'Connection error. Try again.';
  } finally {
    document.getElementById('btn-verify').disabled = false;
  }
}

async function handleConfirmYes() {
  document.getElementById('modal-confirm-upline').classList.remove('active');
  try {
    await workerCall('/api/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memberName: state.memberName,
        uplineName: state.uplineName
      })
    });
  } catch (e) {
    console.warn('Join failed', e);
  }
  enterWaitingRoom();
}

/* ============================================================
   WAITING ROOM
   ============================================================ */

function enterWaitingRoom() {
  showScreen('waiting');
  startWaitingClock();
  startParticipantsPolling();
}

function startWaitingClock() {
  if (state.countdownInterval) clearInterval(state.countdownInterval);

  const countdownEl = document.getElementById('countdown-display');

  const tick = () => {
    const now = new Date();
    const countdownEnd = parseTimeToday_(state.settings.Countdown_End_Time);
    const realStart = parseTimeToday_(state.settings.Real_Start_Time);

    if (realStart && now >= realStart) {
      // GO — start test
      clearInterval(state.countdownInterval);
      startTestSequence();
      return;
    }

    if (countdownEnd && now >= countdownEnd) {
      // In the 18:00 → 18:03 gap
      if (state.currentScreen !== 'soon') showScreen('soon');
      return;
    }

    // Normal countdown
    if (state.currentScreen !== 'waiting') showScreen('waiting');
    if (!countdownEnd) { countdownEl.textContent = '--:--'; return; }

    let diff = Math.max(0, countdownEnd - now);
    const mins = Math.floor(diff / 60000);
    const secs = Math.floor((diff % 60000) / 1000);
    countdownEl.textContent = `${String(mins).padStart(2,'0')}:${String(secs).padStart(2,'0')}`;
  };

  tick();
  state.countdownInterval = setInterval(tick, 1000);
}

function startParticipantsPolling() {
  if (state.participantsInterval) clearInterval(state.participantsInterval);
  const fetchAndRender = async () => {
    try {
      const data = await workerCall('/api/participants');
      if (data && data.participants) renderParticipants(data.participants);
    } catch (e) { /* silent */ }
  };
  fetchAndRender();
  state.participantsInterval = setInterval(fetchAndRender, 4000);
}

function renderParticipants(list) {
  const grid = document.getElementById('participants-grid');
  document.getElementById('participant-count').textContent = list.length;
  grid.innerHTML = list.map(p => `
    <div class="participant-card">
      <div class="p-name">${escapeHtml(p.memberName)}</div>
      <div class="p-upline">👤 ${escapeHtml(p.uplineName)}</div>
    </div>
  `).join('');
}

/* ============================================================
   GEMINI LIVE (OUTPUT VOICE ONLY)
   ============================================================ */

async function initGeminiLive() {
  try {
    const res = await workerCall('/api/gemini-live', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction:
          "You are an Urdu/English bilingual teacher. Speak clearly and warmly. Read questions and instructions aloud exactly as given. Do NOT ask follow-up questions. When told to read something, read it verbatim."
      })
    });

    if (!res.success || !res.wsUrl) throw new Error('No WS URL');

    const socket = new WebSocket(res.wsUrl);
    socket.binaryType = 'arraybuffer';

    socket.onopen = () => {
      console.log('Gemini Live connected');
      sendGeminiSetup(socket);
    };

    socket.onmessage = (event) => handleGeminiMessage(event);
    socket.onerror = (e) => console.error('Gemini WS error', e);
    socket.onclose = () => console.log('Gemini WS closed');

    state.geminiSocket = socket;

    // Setup AudioContext for playback (created on user gesture already via Yes button)
    if (!state.audioContext) {
      state.audioContext = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
    }

    return new Promise((resolve) => {
      socket.addEventListener('open', () => resolve(true), { once: true });
      setTimeout(() => resolve(socket.readyState === WebSocket.OPEN), 5000);
    });
  } catch (e) {
    console.error('Gemini init failed', e);
    return false;
  }
}

function sendGeminiSetup(socket) {
  const setup = {
    setup: {
      model: 'models/gemini-2.5-flash-native-audio-preview-12-2025',
      generationConfig: {
        responseModalities: ['AUDIO']
      }
    }
  };
  socket.send(JSON.stringify(setup));
}

function handleGeminiMessage(event) {
  let msg;
  try {
    const text = typeof event.data === 'string'
      ? event.data
      : new TextDecoder().decode(event.data);
    msg = JSON.parse(text);
  } catch (e) { return; }

  if (msg.setupComplete) {
    console.log('Gemini setup complete');
    return;
  }

  if (msg.serverContent) {
    const sc = msg.serverContent;
    if (sc.modelTurn && sc.modelTurn.parts) {
      for (const part of sc.modelTurn.parts) {
        if (part.inlineData && part.inlineData.data) {
          queueAudio(part.inlineData.data);
        }
      }
    }
    if (sc.turnComplete) {
      // Turn finished — trigger next step if we were waiting for speech to end
      onAISpeechEnd();
    }
  }
}

function queueAudio(base64Pcm) {
  // PCM 16-bit little-endian @ 24000 Hz from Gemini
  try {
    const bin = atob(base64Pcm);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    const int16 = new Int16Array(bytes.buffer);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768;

    const ctx = state.audioContext;
    const buf = ctx.createBuffer(1, float32.length, 24000);
    buf.getChannelData(0).set(float32);

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start();
  } catch (e) { console.warn('Audio decode err', e); }
}

function sendTextToGemini(text) {
  if (!state.geminiSocket || state.geminiSocket.readyState !== WebSocket.OPEN) return;
  state.geminiSocket.send(JSON.stringify({
    realtimeInput: { text: text }
  }));
}

let aiSpeechEndResolver = null;
function onAISpeechEnd() {
  if (aiSpeechEndResolver) {
    const r = aiSpeechEndResolver;
    aiSpeechEndResolver = null;
    r();
  }
}

function speakAndWait(text) {
  return new Promise((resolve) => {
    if (!state.geminiSocket || state.geminiSocket.readyState !== WebSocket.OPEN) {
      resolve(); return;
    }
    aiSpeechEndResolver = resolve;
    sendTextToGemini(text);
    // Safety timeout
    setTimeout(() => {
      if (aiSpeechEndResolver === resolve) { aiSpeechEndResolver = null; resolve(); }
    }, 20000);
  });
}

/* ============================================================
   TEST SEQUENCE
   ============================================================ */

async function startTestSequence() {
  if (state.testStarted) return;
  state.testStarted = true;
  showScreen('test');

  // Unlock audio via user interaction (user already clicked Yes on entry)
  if (!state.audioContext) {
    state.audioContext = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
  }
  await state.audioContext.resume();

  // Connect Gemini
  const ok = await initGeminiLive();
  if (!ok) {
    console.warn('Gemini unavailable — falling back to text-only flow');
  }

  // Small delay for setup
  await sleep(1500);

  // Intro
  const intro = String(state.settings.Intro_Script || '')
    .replace(/\{AI_Name\}/g, state.settings.AI_Name || 'AI Teacher');
  showAISpeaking();
  await speakAndWait(intro);

  // Round 1
  document.getElementById('test-round-label').textContent = 'Round 1';
  for (let i = 0; i < 10; i++) {
    state.currentQ = i;
    await runQuestionRound1(i);
  }

  // Round 2
  await runRound2();

  // Grade & Submit
  await submitAndFinish();
}

function showAISpeaking() {
  document.getElementById('ai-speaking').classList.remove('hidden');
  document.getElementById('question-panel').classList.add('hidden');
}

function showQuestionPanel() {
  document.getElementById('ai-speaking').classList.add('hidden');
  document.getElementById('question-panel').classList.remove('hidden');
}

async function runQuestionRound1(index) {
  const q = state.questions[index];
  if (!q) return;

  // Update header
  document.getElementById('test-q-progress').textContent = `Q${index + 1}/10`;

  // Hide question, show "AI Speaking"
  showAISpeaking();

  // AI reads question
  const qText = `Question ${index + 1}. ${q.Question_EN}`;
  await speakAndWait(qText);

  // Reveal question & start timer
  document.getElementById('q-en').textContent = q.Question_EN || '';
  document.getElementById('q-roman').textContent = q.Question_Roman || '';
  document.getElementById('q-ur').textContent = q.Question_UR || '';
  document.getElementById('input-answer').value = state.answers[index] || '';
  document.getElementById('input-answer').placeholder = `Answer ${index + 1}...`;

  showQuestionPanel();
  await runTimer(index, parseInt(q.Timer_Sec, 10) || 20);
}

function runTimer(index, seconds) {
  return new Promise((resolve) => {
    if (state.timerInterval) clearInterval(state.timerInterval);
    state.timerLeft = seconds;
    const total = seconds;
    const fill = document.getElementById('q-timer-fill');
    const txt = document.getElementById('q-timer-text');
    fill.style.width = '100%';
    fill.classList.remove('warn');
    txt.textContent = seconds + 's';

    let resolved = false;
    const finish = () => {
      if (resolved) return;
      resolved = true;
      clearInterval(state.timerInterval);
      state.timerInterval = null;
      // capture current input
      state.answers[index] = document.getElementById('input-answer').value.trim();
      document.getElementById('btn-send-answer').onclick = null;
      resolve();
    };

    document.getElementById('btn-send-answer').onclick = () => finish();

    state.timerInterval = setInterval(() => {
      state.timerLeft--;
      const pct = Math.max(0, (state.timerLeft / total) * 100);
      fill.style.width = pct + '%';
      txt.textContent = Math.max(0, state.timerLeft) + 's';
      if (state.timerLeft <= 5) fill.classList.add('warn');
      if (state.timerLeft <= 0) finish();
    }, 1000);
  });
}

async function runRound2() {
  document.getElementById('test-round-label').textContent = 'Round 2 — Repeat';
  document.getElementById('question-panel').classList.add('hidden');
  document.getElementById('ai-speaking').classList.remove('hidden');

  // AI announcement
  await speakAndWait('Main saare questions repeat kar rahi hoon, ek dafa ghaur se parh lein');

  // Show editable answers list
  renderRepeatPanel();
  document.getElementById('repeat-panel').classList.remove('hidden');

  // AI reads each question with gap
  const gap = (parseInt(state.settings.Repeat_Gap_Sec, 10) || 4) * 1000;
  for (let i = 0; i < 10; i++) {
    const q = state.questions[i];
    if (!q) continue;
    await speakAndWait(`Question ${i + 1}. ${q.Question_EN}`);
    await sleep(gap);
  }

  // Wait for user to finish editing
  await new Promise((resolve) => {
    document.getElementById('btn-finish').onclick = () => {
      // Capture final answers
      for (let i = 0; i < 10; i++) {
        const inp = document.getElementById(`repeat-input-${i}`);
        if (inp) state.answers[i] = inp.value.trim();
      }
      resolve();
    };
  });
}

function renderRepeatPanel() {
  const wrap = document.getElementById('repeat-answers');
  wrap.innerHTML = state.questions.map((q, i) => `
    <div class="repeat-row">
      <label>Q${i + 1}. ${escapeHtml(q.Question_EN || '')}</label>
      <input id="repeat-input-${i}" type="text" value="${escapeAttr(state.answers[i] || '')}" placeholder="Your answer..." />
    </div>
  `).join('');
}

/* ============================================================
   GRADING & SUBMIT
   ============================================================ */

function gradeAnswer(keyword, answer) {
  if (!answer) return 0;
  const kw = String(keyword || '').trim().toLowerCase();
  const ans = String(answer).trim().toLowerCase();
  if (!kw) return 0;
  if (kw === 'okay') return ans.length > 0 ? 1 : 0;
  const keywords = kw.split(',').map(k => k.trim()).filter(Boolean);
  for (const k of keywords) {
    if (ans.includes(k)) return 1;
  }
  return 0;
}

function calculateGrade(score) {
  const s = state.settings;
  const n = (v) => parseFloat(v) || 0;
  if (score >= n(s.Grade_A_Plus)) return 'A+';
  if (score >= n(s.Grade_A)) return 'A';
  if (score >= n(s.Grade_B_Plus)) return 'B+';
  if (score >= n(s.Grade_B)) return 'B';
  if (score >= n(s.Grade_C)) return 'C';
  if (score >= n(s.Grade_D)) return 'D';
  return 'F';
}

async function submitAndFinish() {
  let score = 0;
  for (let i = 0; i < 10; i++) {
    const q = state.questions[i];
    if (q) score += gradeAnswer(q.Answer_Keyword, state.answers[i]);
  }
  const grade = calculateGrade(score);

  try {
    await gasCall('submitResult', {
      memberName: state.memberName,
      uplineTestCode: state.testCode,
      score: score,
      grade: grade
    });
  } catch (e) { console.warn('Submit failed', e); }

  state.testLocked = true;
  updateTimeGate();

  if (state.geminiSocket) {
    try { state.geminiSocket.close(); } catch (e) {}
  }

  showScreen('done');
}

/* ============================================================
   UPLINE PORTAL
   ============================================================ */

async function handleUplineLogin() {
  const code = document.getElementById('input-login-code').value.trim();
  const errEl = document.getElementById('upline-error');
  errEl.textContent = '';
  if (!code) { errEl.textContent = 'Please enter your login code'; return; }

  document.getElementById('btn-upline-login').disabled = true;
  try {
    const res = await gasCall('uplineLogin', { loginCode: code });
    if (!res.valid) {
      errEl.textContent = 'Invalid login code';
      return;
    }
    state.uplineData = res;
    renderUplineDashboard(res);
    showScreen('upline-dash');
  } catch (e) {
    errEl.textContent = 'Connection error. Try again.';
  } finally {
    document.getElementById('btn-upline-login').disabled = false;
  }
}

function renderUplineDashboard(data) {
  document.getElementById('upline-name-dash').textContent =
    data.uplineName || 'My Members';

  const wrap = document.getElementById('upline-results');
  const results = data.results || [];

  if (results.length === 0) {
    wrap.innerHTML = '<p style="color:#a0a0b0;text-align:center;padding:40px 0">No members yet</p>';
    return;
  }

  // Group by date
  const grouped = {};
  results.forEach(r => {
    const d = String(r.Date || '').trim();
    if (!grouped[d]) grouped[d] = [];
    grouped[d].push(r);
  });

  const dates = Object.keys(grouped).sort().reverse();

  wrap.innerHTML = dates.map(date => `
    <div class="date-group">
      <div class="date-group-header">📅 ${escapeHtml(date)}</div>
      ${grouped[date].map(r => `
        <div class="member-row">
          <div class="member-info">
            <div class="member-name">${escapeHtml(r.Member_Name || '')}</div>
            <div class="member-meta">Score ${r.Score}/10</div>
          </div>
          <span class="grade-pill ${escapeHtml(r.Grade || '')}">${escapeHtml(r.Grade || '')}</span>
          <button class="arrow-btn" data-member="${escapeAttr(r.Member_Name || '')}" data-grade="${escapeAttr(r.Grade || '')}">➔</button>
        </div>
      `).join('')}
    </div>
  `).join('');

  // Attach arrow handlers
  wrap.querySelectorAll('.arrow-btn').forEach(btn => {
    btn.onclick = () => {
      const member = btn.getAttribute('data-member');
      const grade = btn.getAttribute('data-grade');
      openCertificate(member, grade);
    };
  });
}

/* ============================================================
   CERTIFICATE / CONGRATS MSG
   ============================================================ */

const FONT_OPTIONS = [
  { label: 'Cinzel', css: "'Cinzel', serif" },
  { label: 'Great Vibes', css: "'Great Vibes', cursive" },
  { label: 'Playfair Display', css: "'Playfair Display', serif" },
  { label: 'Montserrat', css: "'Montserrat', sans-serif" },
  { label: 'Poppins', css: "'Poppins', sans-serif" }
];

async function openCertificate(memberName, grade) {
  state.certMember = { name: memberName, grade: grade };
  showScreen('certificate');

  // Build font buttons
  buildFontButtons();

  // Build congrats msg
  buildCongratsMsg(memberName, grade);

  // Load poster & draw
  await loadPosterAndDraw();
}

function buildFontButtons() {
  const wrap = document.getElementById('font-buttons');
  wrap.innerHTML = FONT_OPTIONS.map((f, i) => `
    <button class="font-btn ${i === 0 ? 'active' : ''}"
            data-font="${escapeAttr(f.css)}"
            style="font-family: ${f.css}">
      ${escapeHtml(state.certMember.name)}
    </button>
  `).join('');

  wrap.querySelectorAll('.font-btn').forEach(btn => {
    btn.onclick = () => {
      wrap.querySelectorAll('.font-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.selectedFont = btn.getAttribute('data-font');
      drawPoster();
    };
  });
}

function loadPosterAndDraw() {
  return new Promise((resolve) => {
    const loader = document.getElementById('canvas-loading');
    loader.classList.remove('hidden');

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      state.posterImage = img;
      loader.classList.add('hidden');
      drawPoster();
      resolve();
    };
    img.onerror = () => {
      loader.textContent = 'Poster failed to load';
      resolve();
    };
    img.src = POSTER_URL + '?t=' + Date.now();
  });
}

function drawPoster() {
  const canvas = document.getElementById('poster-canvas');
  const ctx = canvas.getContext('2d');
  const img = state.posterImage;
  if (!img) return;

  canvas.width = img.naturalWidth || 1080;
  canvas.height = img.naturalHeight || 1350;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  // Draw member name above the golden line under "PRESENTED TO".
  // Proportional positioning so it scales with poster size.
  const name = state.certMember ? state.certMember.name : '';
  if (!name) return;

  const cx = canvas.width / 2;
  const cy = canvas.height * 0.585; // ~58.5% down — adjust if poster layout differs
  const fontSize = Math.round(canvas.width * 0.062);

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 2;
  ctx.font = `700 ${fontSize}px ${state.selectedFont}`;
  ctx.fillText(name, cx, cy);
  ctx.restore();
}

function buildCongratsMsg(memberName, grade) {
  const msg =
`بسم اللہ الرحمٰن الرحیم
السلام وعلیکم!

 *CONGRATULATIONS*

 *${memberName}*

You are blessed with the World's# 1 Business Opportunity.
 Happiest congratulations and wishes for your next step and achievements. 
You are selected With *Grade ${grade}*
You are registered for the next company level.
*Best of Luck* ♥️
 

*FOREVER LIVING PRODUCTS*     
                                 Regards:                                               
♦️ *Team ASSAABIQUUN* ♦️
"Congratulations! 🎉🎉👏👏  
Take a screenshot and send it to your upline to reserve your seat on time."`;

  document.getElementById('congrats-msg').value = msg;
}

function downloadCertificate() {
  const canvas = document.getElementById('poster-canvas');
  canvas.toBlob((blob) => {
    if (!blob) { toast('Download failed'); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(state.certMember.name || 'Member').replace(/\s+/g, '_')}_Certificate.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Downloaded!');
  }, 'image/png');
}

async function copyCongratsMsg() {
  const txt = document.getElementById('congrats-msg').value;
  try {
    await navigator.clipboard.writeText(txt);
    toast('Copied!');
  } catch (e) {
    // Fallback
    const ta = document.getElementById('congrats-msg');
    ta.select();
    document.execCommand('copy');
    toast('Copied!');
  }
}

async function shareBoth() {
  const txt = document.getElementById('congrats-msg').value;
  const canvas = document.getElementById('poster-canvas');

  canvas.toBlob(async (blob) => {
    if (!blob) { toast('Share failed'); return; }
    const memberName = (state.certMember.name || 'Member').replace(/\s+/g, '_');
    const file = new File([blob], `${memberName}_Certificate.png`, { type: 'image/png' });

    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          text: txt,
          title: 'AssabiqQuun Certificate'
        });
        toast('Shared!');
        return;
      } catch (e) {
        if (e.name === 'AbortError') return;
        // fall through to WhatsApp link
      }
    }

    // Fallback: WhatsApp web link (text only)
    const waUrl = 'https://wa.me/?text=' + encodeURIComponent(txt);
    window.open(waUrl, '_blank');
    toast('WhatsApp opened — attach the downloaded image manually');
  }, 'image/png');
}

/* ============================================================
   UTILS
   ============================================================ */

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function escapeAttr(str) { return escapeHtml(str); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/* ============================================================
   EVENT WIRING
   ============================================================ */

document.addEventListener('DOMContentLoaded', async () => {
  // Back buttons
  document.querySelectorAll('[data-back]').forEach(btn => {
    btn.onclick = () => showScreen(btn.getAttribute('data-back'));
  });

  // Home buttons
  document.getElementById('btn-knowledge-test').onclick = () => {
    if (document.getElementById('btn-knowledge-test').disabled) return;
    showScreen('entry');
  };
  document.getElementById('btn-upline-portal').onclick = () => showScreen('upline-login');

  // Entry
  document.getElementById('btn-verify').onclick = handleVerify;

  // Confirm modal
  document.getElementById('btn-confirm-back').onclick = () => {
    document.getElementById('modal-confirm-upline').classList.remove('active');
  };
  document.getElementById('btn-confirm-yes').onclick = handleConfirmYes;

  // Upline login
  document.getElementById('btn-upline-login').onclick = handleUplineLogin;

  // Certificate actions
  document.getElementById('btn-download-cert').onclick = downloadCertificate;
  document.getElementById('btn-copy-msg').onclick = copyCongratsMsg;
  document.getElementById('btn-share-whatsapp').onclick = shareBoth;
  document.getElementById('btn-cert-back').onclick = () => showScreen('upline-dash');

  // Load settings & start time gate
  try {
    await loadSettingsAndQuestions();
    updateTimeGate();
    setInterval(updateTimeGate, 1000);
  } catch (e) {
    document.getElementById('lock-note').textContent = 'Connection error';
  }
});