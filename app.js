/* ============================================================
   AssabiqQuun Knowledge Test — Frontend (v2 with audio unlock
   + strict sequential Gemini Live + Web Speech fallback)
   ============================================================ */

const GAS_URL = 'https://script.google.com/macros/s/AKfycbyNTHP8oOS9ItktaUEQLLXhsn9radDVwCofNqKs9w8ZBOnDhKJ_nqtIHdT6TcpTUCrg/exec';
const WORKER_BASE = '';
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
  audioUnlocked: false,
  testStarted: false,
  testLocked: false,
  uplineData: null,
  certMember: null,
  posterImage: null,
  selectedFont: "'Cinzel', serif",
  currentScreen: 'home',
  // Audio playback tracking
  pendingAudioSources: new Set(),
  turnCompleteFlag: false,
  // Fallback mode: 'live' | 'tts' | 'webspeech'
  audioMode: 'live'
};

/* -------- API HELPERS -------- */
async function gasCall(action, payload = {}) {
  const res = await fetch(GAS_URL, { method: 'POST', body: JSON.stringify({ action, ...payload }) });
  return res.json();
}
async function workerCall(path, options = {}) {
  const res = await fetch(WORKER_BASE + path, options);
  return res.json();
}

/* -------- UI -------- */
function showScreen(name) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  const el = document.getElementById('screen-' + name);
  if (el) el.classList.add('active');
  state.currentScreen = name;
  window.scrollTo(0, 0);
}
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2200);
}

/* ============================================================
   TIME GATE
   ============================================================ */
function parseTimeToday_(hhmm) {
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
  if (state.testLocked) { btn.disabled = true; note.textContent = 'Test completed for today'; return; }
  const openTime = parseTimeToday_(state.settings.Open_Time);
  if (!openTime) { btn.disabled = false; note.textContent = 'Tap to begin'; return; }
  const now = new Date();
  if (now >= openTime) { btn.disabled = false; note.textContent = 'Tap to begin'; }
  else {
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
    if (!res.valid) { errEl.textContent = 'Write the correct code of your upline'; return; }
    state.memberName = name; state.testCode = code; state.uplineName = res.uplineName;
    document.getElementById('confirm-upline-text').innerHTML =
      `Kya aap <strong>${escapeHtml(res.uplineName)}</strong> ke member hain?`;
    document.getElementById('modal-confirm-upline').classList.add('active');
  } catch { errEl.textContent = 'Connection error. Try again.'; }
  finally { document.getElementById('btn-verify').disabled = false; }
}
async function handleConfirmYes() {
  document.getElementById('modal-confirm-upline').classList.remove('active');
  try {
    await workerCall('/api/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memberName: state.memberName, uplineName: state.uplineName })
    });
  } catch (e) { console.warn('Join failed', e); }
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
      clearInterval(state.countdownInterval);
      state.countdownInterval = null;
      // Show "soon" screen with the TAP TO START button (audio unlock)
      showSoonWithTapButton();
      return;
    }
    if (countdownEnd && now >= countdownEnd) {
      if (state.currentScreen !== 'soon') showSoonWithTapButton();
      return;
    }
    if (state.currentScreen !== 'waiting') showScreen('waiting');
    if (!countdownEnd) { countdownEl.textContent = '--:--'; return; }
    const diff = Math.max(0, countdownEnd - now);
    const mins = Math.floor(diff / 60000);
    const secs = Math.floor((diff % 60000) / 1000);
    countdownEl.textContent = `${String(mins).padStart(2,'0')}:${String(secs).padStart(2,'0')}`;
  };
  tick();
  state.countdownInterval = setInterval(tick, 1000);
}
function showSoonWithTapButton() {
  showScreen('soon');
  const now = new Date();
  const realStart = parseTimeToday_(state.settings.Real_Start_Time);
  const tapBtn = document.getElementById('btn-tap-start');
  const msgEl = document.getElementById('soon-msg');

  if (realStart && now >= realStart) {
    msgEl.textContent = 'Ready? Tap below to begin.';
    tapBtn.classList.remove('hidden');
  } else {
    msgEl.textContent = 'Test will start soon...';
    tapBtn.classList.add('hidden');
  }
}
function startParticipantsPolling() {
  if (state.participantsInterval) clearInterval(state.participantsInterval);
  const fetchAndRender = async () => {
    try {
      const data = await workerCall('/api/participants');
      if (data && data.participants) renderParticipants(data.participants);
    } catch {}
  };
  fetchAndRender();
  state.participantsInterval = setInterval(fetchAndRender, 4000);
}
function renderParticipants(list) {
  document.getElementById('participant-count').textContent = list.length;
  document.getElementById('participants-grid').innerHTML = list.map(p => `
    <div class="participant-card">
      <div class="p-name">${escapeHtml(p.memberName)}</div>
      <div class="p-upline">👤 ${escapeHtml(p.uplineName)}</div>
    </div>`).join('');
}

/* ============================================================
   AUDIO UNLOCK + GEMINI LIVE
   ============================================================ */
async function unlockAudioAndStart() {
  // MUST be called from a user gesture (tap)
  try {
    if (!state.audioContext) {
      state.audioContext = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
    }
    if (state.audioContext.state === 'suspended') {
      await state.audioContext.resume();
    }
    // Prime the audio graph with a silent buffer (fixes iOS/Android Chrome)
    const buf = state.audioContext.createBuffer(1, 1, 24000);
    const src = state.audioContext.createBufferSource();
    src.buffer = buf;
    src.connect(state.audioContext.destination);
    src.start(0);
    state.audioUnlocked = true;
  } catch (e) {
    console.warn('Audio unlock failed', e);
    state.audioUnlocked = false;
  }

  document.getElementById('btn-tap-start').classList.add('hidden');
  await startTestSequence();
}

async function initGeminiLive() {
  try {
    const res = await workerCall('/api/gemini-live', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        voice: 'Aoede',
        systemInstruction:
          'You are an Urdu/English bilingual teacher. Speak clearly and warmly. ' +
          'Read the exact text you are given, verbatim. Do NOT ask follow-up questions.'
      })
    });
    if (!res.success || !res.wsUrl) throw new Error('No WS URL');

    const socket = new WebSocket(res.wsUrl);
    socket.binaryType = 'arraybuffer';
    state.geminiSocket = socket;

    await new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('WS connect timeout')), 8000);
      socket.addEventListener('open', () => { clearTimeout(to); resolve(); }, { once: true });
      socket.addEventListener('error', (e) => { clearTimeout(to); reject(e); }, { once: true });
    });

    socket.onmessage = (ev) => handleGeminiMessage(ev);
    socket.onclose = () => {
      console.warn('Gemini WS closed — switching to fallback');
      state.audioMode = 'tts';
    };
    socket.onerror = (e) => {
      console.warn('Gemini WS error', e);
      state.audioMode = 'tts';
    };

    // Send setup
    socket.send(JSON.stringify({
      setup: {
        model: res.model || 'models/gemini-2.5-flash-native-audio-preview-12-2025',
        generationConfig: { responseModalities: ['AUDIO'] },
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: res.voice || 'Aoede' } }
        }
      }
    }));

    // Wait for setupComplete
    await new Promise((resolve) => {
      const onSetup = (ev) => {
        let msg; try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data)); } catch { return; }
        if (msg.setupComplete) {
          socket.removeEventListener('message', onSetup);
          resolve();
        }
      };
      socket.addEventListener('message', onSetup);
      setTimeout(resolve, 4000); // safety
    });

    state.audioMode = 'live';
    return true;
  } catch (e) {
    console.warn('Gemini init failed, using fallback', e);
    state.audioMode = 'tts';
    return false;
  }
}

function handleGeminiMessage(event) {
  let msg;
  try {
    const text = typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data);
    msg = JSON.parse(text);
  } catch { return; }

  if (msg.serverContent) {
    const sc = msg.serverContent;
    if (sc.modelTurn && sc.modelTurn.parts) {
      for (const part of sc.modelTurn.parts) {
        if (part.inlineData && part.inlineData.data) {
          playPCMBase64(part.inlineData.data);
        }
      }
    }
    if (sc.turnComplete) state.turnCompleteFlag = true;
  }
}

/* Plays one base64 PCM chunk (24kHz int16 LE). Tracks active sources. */
function playPCMBase64(base64Pcm) {
  if (!state.audioContext) return;
  try {
    const bin = atob(base64Pcm);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const int16 = new Int16Array(bytes.buffer);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768;

    const ctx = state.audioContext;
    const buf = ctx.createBuffer(1, float32.length, 24000);
    buf.getChannelData(0).set(float32);

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.onended = () => state.pendingAudioSources.delete(src);
    state.pendingAudioSources.add(src);
    src.start(0);
  } catch (e) { console.warn('PCM decode err', e); }
}

/* Waits until turnComplete arrives AND all queued audio buffers finish playing. */
function waitForSpeechEnd(timeoutMs = 30000) {
  return new Promise((resolve) => {
    const started = Date.now();
    state.turnCompleteFlag = false;

    const check = () => {
      const noAudioLeft = state.pendingAudioSources.size === 0;
      if (state.turnCompleteFlag && noAudioLeft) { resolve(); return; }
      if (Date.now() - started > timeoutMs) { resolve(); return; }
      setTimeout(check, 120);
    };
    check();
  });
}

/* Send text to Gemini Live to be spoken. */
function sendTextToGemini(text) {
  if (!state.geminiSocket || state.geminiSocket.readyState !== WebSocket.OPEN) return false;
  state.geminiSocket.send(JSON.stringify({ realtimeInput: { text } }));
  return true;
}

/* ============================================================
   SPEAK — unified, with fallback chain
   ============================================================ */
async function speak(text) {
  if (state.audioMode === 'live') {
    const ok = sendTextToGemini(text);
    if (ok) {
      await waitForSpeechEnd();
      return;
    }
    state.audioMode = 'tts';
  }

  if (state.audioMode === 'tts') {
    try {
      const res = await workerCall('/api/gemini-tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voice: 'Aoede' })
      });
      if (res.success && res.audio) {
        await playAndWait(res.audio);
        return;
      }
    } catch (e) {
      console.warn('TTS fallback failed', e);
    }
    state.audioMode = 'webspeech';
  }

  // Web Speech API fallback
  await speakWebSpeech(text);
}

function playAndWait(base64Pcm) {
  return new Promise((resolve) => {
    if (!state.audioContext) { resolve(); return; }
    try {
      const bin = atob(base64Pcm);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const int16 = new Int16Array(bytes.buffer);
      const float32 = new Float32Array(int16.length);
      for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768;

      const buf = state.audioContext.createBuffer(1, float32.length, 24000);
      buf.getChannelData(0).set(float32);
      const src = state.audioContext.createBufferSource();
      src.buffer = buf;
      src.connect(state.audioContext.destination);
      src.onended = () => resolve();
      src.start(0);
      setTimeout(resolve, Math.max(1500, (float32.length / 24000) * 1000 + 400));
    } catch { resolve(); }
  });
}

function speakWebSpeech(text) {
  return new Promise((resolve) => {
    if (!('speechSynthesis' in window)) { resolve(); return; }
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'ur-PK';
      u.rate = 0.95;
      u.onend = () => resolve();
      u.onerror = () => resolve();
      window.speechSynthesis.speak(u);
      setTimeout(resolve, Math.max(2000, text.length * 80));
    } catch { resolve(); }
  });
}

/* ============================================================
   TEST SEQUENCE — strict sequential
   ============================================================ */
async function startTestSequence() {
  if (state.testStarted) return;
  state.testStarted = true;
  showScreen('test');

  // Stop participant polling in test room
  if (state.participantsInterval) { clearInterval(state.participantsInterval); state.participantsInterval = null; }

  // Connect Gemini
  await initGeminiLive();
  await sleep(1200); // give setupComplete time

  // Intro
  const intro = String(state.settings.Intro_Script || '')
    .replace(/\{AI_Name\}/g, state.settings.AI_Name || 'AI Teacher');
  showAISpeaking();
  await speak(intro);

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
  // Show a placeholder input so user can type while AI speaks
  const inp = document.getElementById('input-answer');
  inp.value = state.answers[state.currentQ] || '';
  inp.placeholder = `Answer ${state.currentQ + 1}...`;
  document.getElementById('btn-send-answer').onclick = () => {
    // Lock & advance immediately if user is fast
    state.answers[state.currentQ] = inp.value.trim();
    if (state.timerInterval) clearInterval(state.timerInterval);
    if (state._questionFinishFn) state._questionFinishFn();
  };
}
function showQuestionPanel() {
  document.getElementById('ai-speaking').classList.add('hidden');
  document.getElementById('question-panel').classList.remove('hidden');
}

async function runQuestionRound1(index) {
  const q = state.questions[index];
  if (!q) return;
  document.getElementById('test-q-progress').textContent = `Q${index + 1}/10`;

  // 1) Hide question, show AI speaking
  showAISpeaking();

  // 2) AI speaks the question — WAIT until finished
  await speak(`Question ${index + 1}. ${q.Question_EN}`);

  // 3) Reveal question text
  document.getElementById('q-en').textContent = q.Question_EN || '';
  document.getElementById('q-roman').textContent = q.Question_Roman || '';
  document.getElementById('q-ur').textContent = q.Question_UR || '';
  document.getElementById('input-answer').value = state.answers[index] || '';
  document.getElementById('input-answer').placeholder = `Answer ${index + 1}...`;
  showQuestionPanel();

  // 4) Start timer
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
      state.answers[index] = document.getElementById('input-answer').value.trim();
      document.getElementById('btn-send-answer').onclick = null;
      state._questionFinishFn = null;
      resolve();
    };
    state._questionFinishFn = finish;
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

  await speak('Main saare questions repeat kar rahi hoon, ek dafa ghaur se parh lein');

  renderRepeatPanel();
  document.getElementById('repeat-panel').classList.remove('hidden');

  const gap = (parseInt(state.settings.Repeat_Gap_Sec, 10) || 4) * 1000;
  for (let i = 0; i < 10; i++) {
    const q = state.questions[i];
    if (!q) continue;
    await speak(`Question ${i + 1}. ${q.Question_EN}`);
    await sleep(gap);
  }

  await new Promise((resolve) => {
    document.getElementById('btn-finish').onclick = () => {
      for (let i = 0; i < 10; i++) {
        const inp = document.getElementById(`repeat-input-${i}`);
        if (inp) state.answers[i] = inp.value.trim();
      }
      resolve();
    };
  });
}

function renderRepeatPanel() {
  document.getElementById('repeat-answers').innerHTML = state.questions.map((q, i) => `
    <div class="repeat-row">
      <label>Q${i + 1}. ${escapeHtml(q.Question_EN || '')}</label>
      <input id="repeat-input-${i}" type="text" value="${escapeAttr(state.answers[i] || '')}" placeholder="Your answer..." />
    </div>`).join('');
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
  for (const k of keywords) if (ans.includes(k)) return 1;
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
      score, grade
    });
  } catch (e) { console.warn('Submit failed', e); }
  state.testLocked = true;
  updateTimeGate();
  if (state.geminiSocket) { try { state.geminiSocket.close(); } catch {} }
  showScreen('done');
}

/* ============================================================
   UPLINE PORTAL (unchanged logic)
   ============================================================ */
async function handleUplineLogin() {
  const code = document.getElementById('input-login-code').value.trim();
  const errEl = document.getElementById('upline-error');
  errEl.textContent = '';
  if (!code) { errEl.textContent = 'Please enter your login code'; return; }
  document.getElementById('btn-upline-login').disabled = true;
  try {
    const res = await gasCall('uplineLogin', { loginCode: code });
    if (!res.valid) { errEl.textContent = 'Invalid login code'; return; }
    state.uplineData = res;
    renderUplineDashboard(res);
    showScreen('upline-dash');
  } catch { errEl.textContent = 'Connection error. Try again.'; }
  finally { document.getElementById('btn-upline-login').disabled = false; }
}
function renderUplineDashboard(data) {
  document.getElementById('upline-name-dash').textContent = data.uplineName || 'My Members';
  const wrap = document.getElementById('upline-results');
  const results = data.results || [];
  if (results.length === 0) {
    wrap.innerHTML = '<p style="color:#a0a0b0;text-align:center;padding:40px 0">No members yet</p>';
    return;
  }
  const grouped = {};
  results.forEach(r => { const d = String(r.Date || '').trim(); (grouped[d] = grouped[d] || []).push(r); });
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
        </div>`).join('')}
    </div>`).join('');
  wrap.querySelectorAll('.arrow-btn').forEach(btn => {
    btn.onclick = () => openCertificate(btn.getAttribute('data-member'), btn.getAttribute('data-grade'));
  });
}

/* ============================================================
   CERTIFICATE (unchanged logic)
   ============================================================ */
const FONT_OPTIONS = [
  { label: 'Cinzel', css: "'Cinzel', serif" },
  { label: 'Great Vibes', css: "'Great Vibes', cursive" },
  { label: 'Playfair Display', css: "'Playfair Display', serif" },
  { label: 'Montserrat', css: "'Montserrat', sans-serif" },
  { label: 'Poppins', css: "'Poppins', sans-serif" }
];
async function openCertificate(memberName, grade) {
  state.certMember = { name: memberName, grade };
  showScreen('certificate');
  buildFontButtons();
  buildCongratsMsg(memberName, grade);
  await loadPosterAndDraw();
}
function buildFontButtons() {
  const wrap = document.getElementById('font-buttons');
  wrap.innerHTML = FONT_OPTIONS.map((f, i) => `
    <button class="font-btn ${i === 0 ? 'active' : ''}" data-font="${escapeAttr(f.css)}" style="font-family: ${f.css}">
      ${escapeHtml(state.certMember.name)}
    </button>`).join('');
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
    img.onload = () => { state.posterImage = img; loader.classList.add('hidden'); drawPoster(); resolve(); };
    img.onerror = () => { loader.textContent = 'Poster failed to load'; resolve(); };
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
  const name = state.certMember ? state.certMember.name : '';
  if (!name) return;
  const cx = canvas.width / 2;
  const cy = canvas.height * 0.585;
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
  try { await navigator.clipboard.writeText(txt); toast('Copied!'); }
  catch {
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
        await navigator.share({ files: [file], text: txt, title: 'AssabiqQuun Certificate' });
        toast('Shared!'); return;
      } catch (e) { if (e.name === 'AbortError') return; }
    }
    window.open('https://wa.me/?text=' + encodeURIComponent(txt), '_blank');
    toast('WhatsApp opened — attach image manually');
  }, 'image/png');
}

/* ============================================================
   UTILS
   ============================================================ */
function escapeHtml(str) {
  return String(str || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
function escapeAttr(str) { return escapeHtml(str); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/* ============================================================
   EVENT WIRING
   ============================================================ */
document.addEventListener('DOMContentLoaded', async () => {
  document.querySelectorAll('[data-back]').forEach(btn => {
    btn.onclick = () => showScreen(btn.getAttribute('data-back'));
  });
  document.getElementById('btn-knowledge-test').onclick = () => {
    if (document.getElementById('btn-knowledge-test').disabled) return;
    showScreen('entry');
  };
  document.getElementById('btn-upline-portal').onclick = () => showScreen('upline-login');
  document.getElementById('btn-verify').onclick = handleVerify;
  document.getElementById('btn-confirm-back').onclick = () => {
    document.getElementById('modal-confirm-upline').classList.remove('active');
  };
  document.getElementById('btn-confirm-yes').onclick = handleConfirmYes;
  document.getElementById('btn-upline-login').onclick = handleUplineLogin;
  document.getElementById('btn-download-cert').onclick = downloadCertificate;
  document.getElementById('btn-copy-msg').onclick = copyCongratsMsg;
  document.getElementById('btn-share-whatsapp').onclick = shareBoth;
  document.getElementById('btn-cert-back').onclick = () => showScreen('upline-dash');
  document.getElementById('btn-tap-start').onclick = unlockAudioAndStart;

  try {
    await loadSettingsAndQuestions();
    updateTimeGate();
    setInterval(updateTimeGate, 1000);
  } catch {
    document.getElementById('lock-note').textContent = 'Connection error';
  }
});
