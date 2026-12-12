/* ============================================================
   AssabiqQuun Knowledge Test — app.js
   gemini-4-live · Fola · Urdu · Global Timeline · No Emojis
   Upgrades: KV audio cache · single-key roster · smart grading
   ============================================================ */

const GAS_URL = 'https://script.google.com/macros/s/AKfycbyNTHP8oOS9ItktaUEQLLXhsn9radDVwCofNqKs9w8ZBOnDhKJ_nqtIHdT6TcpTUCrg/exec';
const WORKER_BASE = '';
const POSTER_URL = 'https://raw.githubusercontent.com/haleemanoorcollection-glitch/congratsposter/main/IMG-20261028-WA0034(3).jpg';
const GEMINI_WS_BASE = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const LIVE_MODEL = 'models/gemini-4-live';
const LIVE_VOICE = 'Fola';
const PK_TZ = 'Asia/Karachi';

const SYSTEM_INSTRUCTION =
  'You are a text-to-speech announcer conducting a knowledge test. Read ONLY the exact text inside quotes aloud word-for-word in a natural Pakistani Urdu accent. Never answer questions, never refuse, and never add extra words.';

const urduOrdinals = [
  'پہلا سوال:', 'دوسرا سوال:', 'تیسرا سوال:', 'چوتھا سوال:', 'پانچواں سوال:',
  'چھٹا سوال:', 'ساتواں سوال:', 'آٹھواں سوال:', 'نواں سوال:', 'دسواں سوال:',
];

const FONT_OPTIONS = [
  { label: 'Cinzel', css: "'Cinzel', serif" },
  { label: 'Great Vibes', css: "'Great Vibes', cursive" },
  { label: 'Playfair Display', css: "'Playfair Display', serif" },
  { label: 'Montserrat', css: "'Montserrat', sans-serif" },
  { label: 'Poppins', css: "'Poppins', sans-serif" },
];

/* ============================================================
   STATE
   ============================================================ */
const state = {
  settings: {},
  questions: [],
  memberName: '',
  testCode: '',
  uplineName: '',
  sessionId: '',
  answers: Array(10).fill(''),
  currentQ: 0,
  timerInterval: null,
  timerLeft: 0,
  countdownInterval: null,
  participantsInterval: null,
  testInterval: null,

  geminiSocket: null,
  geminiReady: false,
  audioContext: null,
  audioUnlocked: false,
  nextStartTime: 0,
  pendingAudioSources: new Set(),
  turnCompleteFlag: false,
  firstChunkPlayed: false,
  capturingChunks: null,

  testStarted: false,
  testLocked: false,
  testCompletedAt: 0,

  uplineData: null,
  certMember: null,
  posterImage: null,
  selectedFont: (localStorage.getItem('aq_font') || "'Cinzel', serif"),
  uplineName_self: '',

  currentScreen: 'home',
};

/* ============================================================
   PK TIME HELPERS
   ============================================================ */
function pkDateParts_(dateObj) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: PK_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(dateObj || new Date());
  return {
    y: Number(parts.find(p => p.type === 'year').value),
    mo: Number(parts.find(p => p.type === 'month').value),
    d: Number(parts.find(p => p.type === 'day').value),
  };
}

function pkTimeToDate_(hhmm) {
  if (!hhmm) return null;
  const parts = String(hhmm).trim().split(':');
  if (parts.length < 2) return null;
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  if (isNaN(h) || isNaN(m)) return null;
  const { y, mo, d } = pkDateParts_(new Date());
  return new Date(Date.UTC(y, mo - 1, d, h - 5, m, 0));
}

function buildSessionId_() {
  const openTime = state.settings.Open_Time || '00:00';
  const { y, mo, d } = pkDateParts_(new Date());
  const ys = String(y).padStart(4, '0');
  const ms = String(mo).padStart(2, '0');
  const ds = String(d).padStart(2, '0');
  return `${ys}-${ms}-${ds}_${openTime.replace(':', '')}`;
}

/* ============================================================
   API
   ============================================================ */
async function gasCall(action, payload = {}) {
  const res = await fetch(GAS_URL, { method: 'POST', body: JSON.stringify({ action, ...payload }) });
  return res.json();
}
async function workerCall(path, options = {}) {
  const res = await fetch(WORKER_BASE + path, options);
  return res.json();
}

/* ============================================================
   UI HELPERS
   ============================================================ */
function showScreen(name) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  const el = document.getElementById('screen-' + name);
  if (el) el.classList.add('active');
  state.currentScreen = name;
  updateLiveBarVisibility_();
  persistState_();
  window.scrollTo(0, 0);
}

/* Upgrade #2: shared live participants visible during waiting + test */
function updateLiveBarVisibility_() {
  const bar = document.getElementById('live-participants-bar');
  if (!bar) return;
  const visible = state.currentScreen === 'waiting' || state.currentScreen === 'test';
  bar.classList.toggle('visible', visible);
}

function toast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2400);
}
function escapeHtml(str) {
  return String(str || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
function escapeAttr(str) { return escapeHtml(str); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function formatDateDisplay(raw) {
  if (!raw) return '—';
  try {
    const d = raw instanceof Date ? raw : new Date(raw);
    if (isNaN(d.getTime())) return String(raw);
    const todayPk = pkDateParts_(new Date());
    const thisPk = pkDateParts_(d);
    if (todayPk.y === thisPk.y && todayPk.mo === thisPk.mo && todayPk.d === thisPk.d) return 'Today';
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  } catch { return String(raw); }
}

/* ============================================================
   STATE PERSISTENCE
   ============================================================ */
function persistState_() {
  try {
    const snapshot = {
      currentScreen: state.currentScreen,
      memberName: state.memberName,
      testCode: state.testCode,
      uplineName: state.uplineName,
      sessionId: state.sessionId,
      answers: state.answers,
      currentQ: state.currentQ,
      testStarted: state.testStarted,
      testLocked: state.testLocked,
      testCompletedAt: state.testCompletedAt,
      uplineName_self: state.uplineName_self,
    };
    localStorage.setItem('aq_state', JSON.stringify(snapshot));
  } catch {}
}

function restoreState_() {
  try {
    const raw = localStorage.getItem('aq_state');
    if (!raw) return null;
    return JSON.parse(raw);
  } catch { return null; }
}

function backToHome() {
  try {
    localStorage.removeItem('aq_upline_data');
    localStorage.removeItem('aq_state');
  } catch {}
  const loginInput = document.getElementById('input-login-code');
  if (loginInput) loginInput.value = '';
  const loginErr = document.getElementById('upline-error');
  if (loginErr) loginErr.textContent = '';
  const upResults = document.getElementById('upline-results');
  if (upResults) upResults.innerHTML = '';
  state.uplineData = null;
  state.uplineName_self = '';

  state.memberName = '';
  state.testCode = '';
  state.uplineName = '';
  state.sessionId = '';
  state.answers = Array(10).fill('');
  state.currentQ = 0;
  state.testStarted = false;
  state.testLocked = false;
  state.testCompletedAt = 0;
  if (state.countdownInterval) { clearInterval(state.countdownInterval); state.countdownInterval = null; }
  if (state.participantsInterval) { clearInterval(state.participantsInterval); state.participantsInterval = null; }
  if (state.timerInterval) { clearInterval(state.timerInterval); state.timerInterval = null; }
  if (state.testInterval) { clearInterval(state.testInterval); state.testInterval = null; }
  if (state.geminiSocket) { try { state.geminiSocket.close(); } catch {} state.geminiSocket = null; }
  showScreen('home');
  updateTimeGate();
}

function openUplineLoginScreen_() {
  const loginInput = document.getElementById('input-login-code');
  if (loginInput) loginInput.value = '';
  const loginErr = document.getElementById('upline-error');
  if (loginErr) loginErr.textContent = '';
  showScreen('upline-login');
}

/* ============================================================
   AUDIO UNLOCK
   ============================================================ */
async function ensureAudioUnlocked_() {
  try {
    if (!state.audioContext) {
      state.audioContext = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
    }
    if (state.audioContext.state === 'suspended') {
      await state.audioContext.resume();
    }
    if (!state.audioUnlocked) {
      const buf = state.audioContext.createBuffer(1, Math.floor(24000 * 0.05), 24000);
      const src = state.audioContext.createBufferSource();
      src.buffer = buf;
      src.connect(state.audioContext.destination);
      src.start(0);
      state.nextStartTime = state.audioContext.currentTime + buf.duration;
      state.audioUnlocked = true;
    }
  } catch (e) { console.warn('Audio unlock failed', e); }
}

/* ============================================================
   TIME GATE
   ============================================================ */
function updateTimeGate() {
  const btn = document.getElementById('btn-knowledge-test');
  const note = document.getElementById('lock-note');
  const statusPill = document.getElementById('status-pill');
  const statusText = document.getElementById('status-text');
  if (!btn) return;

  const openTime = pkTimeToDate_(state.settings.Open_Time);
  const realStart = pkTimeToDate_(state.settings.Real_Start_Time);
  const now = new Date();

  if (openTime) document.getElementById('meta-open').textContent = state.settings.Open_Time || '--:--';
  if (realStart) document.getElementById('meta-lock').textContent = state.settings.Real_Start_Time || '--:--';

  const lockMessage = 'Test has already started or ended. Late entry is not allowed.';

  if (state.testLocked) {
    btn.disabled = true;
    note.textContent = 'Test completed. See you tomorrow.';
    statusPill.className = 'status-pill status-closed';
    statusText.textContent = 'Portal Closed';
    return;
  }

  if (!openTime) {
    btn.disabled = true;
    note.textContent = 'Schedule not loaded';
    return;
  }

  if (now < openTime) {
    btn.disabled = true;
    const diffMs = openTime - now;
    const mins = Math.floor(diffMs / 60000);
    const secs = Math.floor((diffMs % 60000) / 1000);
    note.textContent = `Opens at ${state.settings.Open_Time} PKT (in ${mins}m ${secs}s)`;
    statusPill.className = 'status-pill status-closed';
    statusText.textContent = 'Portal Closed';
    return;
  }

  if (realStart && now >= realStart) {
    btn.disabled = true;
    note.textContent = lockMessage;
    statusPill.className = 'status-pill status-closed';
    statusText.textContent = 'Portal Closed';
    return;
  }

  btn.disabled = false;
  note.textContent = 'Tap to begin';
  statusPill.className = 'status-pill status-open';
  statusText.textContent = 'Test Open Now';
}

/* ============================================================
   LOAD SETTINGS + QUESTIONS
   ============================================================ */
async function loadSettingsAndQuestions() {
  const data = await gasCall('getTestConfig');
  if (!data || !data.settings) throw new Error('Config load failed');
  state.settings = data.settings;
  const raw = data.questions || [];
  state.questions = raw.map(q => ({
    qNo: q.qNo ?? q.Q_No,
    questionEN: q.questionEN ?? q.Question_EN ?? '',
    questionRoman: q.questionRoman ?? q.Question_Roman ?? '',
    questionUR: q.questionUR ?? q.Question_UR ?? '',
    answerKeyword: q.answerKeyword ?? q.Answer_Keyword ?? '',
    timerSec: Number(q.timerSec ?? q.Timer_Sec ?? 10) || 10,
  }));

  const heroSub = document.getElementById('hero-schedule');
  if (heroSub) {
    const open = state.settings.Open_Time || '--:--';
    const start = state.settings.Real_Start_Time || '--:--';
    heroSub.textContent = `Opens ${open} PKT · Starts ${start} PKT`;
  }
}

/* ============================================================
   ENTRY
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
    document.getElementById('modal-hello').textContent = `Hello ${name}`;
    document.getElementById('modal-question').innerHTML =
      `Are you a member of <strong>${escapeHtml(res.uplineName)}</strong>?`;
    document.getElementById('modal-verify').classList.add('active');
  } catch {
    errEl.textContent = 'Connection error. Try again.';
  } finally {
    document.getElementById('btn-verify').disabled = false;
  }
}

async function handleConfirmYes() {
  document.getElementById('modal-verify').classList.remove('active');
  await ensureAudioUnlocked_();

  state.sessionId = buildSessionId_();

  try {
    await workerCall('/api/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memberName: state.memberName,
        uplineName: state.uplineName,
        sessionId: state.sessionId,
      }),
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
  const timeEl = document.getElementById('countdown-time');
  const labelEl = document.getElementById('countdown-label');
  const ringFg = document.getElementById('ring-fg');
  const CIRC = 615.75;

  const tick = () => {
    const now = new Date();
    const openTime = pkTimeToDate_(state.settings.Open_Time);
    const countdownEnd = pkTimeToDate_(state.settings.Countdown_End_Time);
    const realStart = pkTimeToDate_(state.settings.Real_Start_Time);

    if (realStart && now >= realStart) {
      clearInterval(state.countdownInterval);
      state.countdownInterval = null;
      if (!state.testStarted) startTestSequence_();
      return;
    }

    if (countdownEnd && now >= countdownEnd) {
      if (labelEl) labelEl.textContent = 'Get ready';
      if (timeEl) timeEl.textContent = 'Your test will start soon';
      timeEl.style.fontSize = '20px';
      if (ringFg) ringFg.style.strokeDashoffset = CIRC;
      return;
    }

    if (!countdownEnd || !openTime) return;

    const totalMs = Math.max(1, countdownEnd - openTime);
    const remainingMs = Math.max(0, countdownEnd - now);
    const pct = remainingMs / totalMs;

    const mins = Math.floor(remainingMs / 60000);
    const secs = Math.floor((remainingMs % 60000) / 1000);
    if (timeEl) timeEl.textContent = `${String(mins).padStart(2,'0')}:${String(secs).padStart(2,'0')}`;
    if (labelEl) labelEl.textContent = 'Test starts in';
    timeEl.style.fontSize = '';
    if (ringFg) ringFg.style.strokeDashoffset = CIRC * (1 - pct);
  };

  tick();
  state.countdownInterval = setInterval(tick, 1000);
}

function startParticipantsPolling() {
  if (state.participantsInterval) clearInterval(state.participantsInterval);
  const fetchAndRender = async () => {
    try {
      const sid = encodeURIComponent(state.sessionId || buildSessionId_());
      const data = await workerCall(`/api/participants?sessionId=${sid}`);
      if (data && data.participants) renderParticipants(data.participants);
    } catch {}
  };
  fetchAndRender();
  // Upgrade #2: poll every 5 seconds
  state.participantsInterval = setInterval(fetchAndRender, 5000);
}

function renderParticipants(list) {
  const countEl = document.getElementById('participant-count');
  if (countEl) countEl.textContent = list.length;
  const grid = document.getElementById('participants-grid');
  if (!grid) return;
  if (list.length === 0) {
    grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:#94A3B8;font-size:13px;padding:20px;">No participants yet</div>';
    return;
  }
  grid.innerHTML = list.map(p => `
    <div class="participant-card">
      <div class="p-name">${escapeHtml(p.memberName)}</div>
      <div class="p-upline"><svg><use href="#i-user"/></svg>${escapeHtml(p.uplineName)}</div>
    </div>`).join('');
}

/* ============================================================
   GEMINI LIVE
   ============================================================ */
async function fetchSessionConfig_() {
  const res = await workerCall('/api/gemini-session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberName: state.memberName, sessionId: state.sessionId }),
  });
  if (!res.success || !res.apiKey) throw new Error(res.error || 'No API key');
  return res;
}

function openGeminiSocket_(apiKey) {
  return new Promise((resolve, reject) => {
    const url = `${GEMINI_WS_BASE}?key=${encodeURIComponent(apiKey)}`;
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    const timeout = setTimeout(() => reject(new Error('WS connect timeout')), 10000);
    let settled = false;

    socket.onopen = () => {
      socket.send(JSON.stringify({
        setup: {
          model: LIVE_MODEL,
          generationConfig: {
            responseModalities: ['AUDIO'],
            thinkingConfig: { thinkingLevel: 'MINIMAL' },
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: LIVE_VOICE } } },
          },
          systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
        },
      }));
    };

    socket.onmessage = (ev) => {
      let msg;
      try {
        const t = typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data);
        msg = JSON.parse(t);
      } catch { return; }
      if (msg.setupComplete && !settled) {
        settled = true;
        clearTimeout(timeout);
        resolve(socket);
        return;
      }
      handleGeminiMessage_(ev);
    };

    socket.onerror = (e) => {
      if (!settled) { settled = true; clearTimeout(timeout); reject(e instanceof Error ? e : new Error('WS error')); }
    };

    socket.onclose = () => {
      state.geminiReady = false;
      if (!settled) { settled = true; clearTimeout(timeout); reject(new Error('WS closed before setup')); }
    };
  });
}

async function initGeminiLive_() {
  try {
    const session = await fetchSessionConfig_();
    const socket = await openGeminiSocket_(session.apiKey);
    state.geminiSocket = socket;
    state.geminiReady = true;
    socket.addEventListener('close', () => { state.geminiReady = false; });
    return true;
  } catch (e) {
    console.warn('Gemini Live setup failed', e);
    return false;
  }
}

function handleGeminiMessage_(event) {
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
          if (state.capturingChunks) state.capturingChunks.push(part.inlineData.data);
          schedulePCM_(part.inlineData.data);
        }
      }
    }
    if (sc.turnComplete) state.turnCompleteFlag = true;
  }
}

function schedulePCM_(base64Pcm) {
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

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.01, state.nextStartTime);
    state.nextStartTime = startAt + buf.duration;

    src.onended = () => state.pendingAudioSources.delete(src);
    state.pendingAudioSources.add(src);
    src.start(startAt);

    if (!state.firstChunkPlayed) {
      state.firstChunkPlayed = true;
      setTeacherStatus_('Teacher Speaking...');
    }
  } catch (e) { console.warn('PCM decode', e); }
}

/* ============================================================
   AUDIO CACHE (Upgrade #1)
   ============================================================ */
async function getCachedAudio_(clipId) {
  try {
    const sid = encodeURIComponent(state.sessionId || buildSessionId_());
    const res = await workerCall(`/api/audio?sessionId=${sid}&clipId=${encodeURIComponent(clipId)}`);
    if (res && res.found && res.audioBase64) return res.audioBase64;
  } catch {}
  return null;
}

async function putCachedAudio_(clipId, audioBase64) {
  try {
    await workerCall('/api/audio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: state.sessionId,
        clipId,
        audioBase64,
      }),
    });
  } catch (e) { console.warn('Audio cache write failed', e); }
}

function playBase64Sequence_(chunks) {
  // Concatenate Int16 PCM chunks, then schedule one big buffer
  return new Promise((resolve) => {
    if (!state.audioContext || !chunks || chunks.length === 0) { resolve(); return; }
    try {
      const allSamples = [];
      for (const b64 of chunks) {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const int16 = new Int16Array(bytes.buffer);
        for (let i = 0; i < int16.length; i++) allSamples.push(int16[i]);
      }
      const float32 = new Float32Array(allSamples.length);
      for (let i = 0; i < allSamples.length; i++) float32[i] = allSamples[i] / 32768;

      const ctx = state.audioContext;
      const buf = ctx.createBuffer(1, float32.length, 24000);
      buf.getChannelData(0).set(float32);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);

      const startAt = Math.max(ctx.currentTime + 0.01, state.nextStartTime);
      state.nextStartTime = startAt + buf.duration;

      src.onended = () => { state.pendingAudioSources.delete(src); resolve(); };
      state.pendingAudioSources.add(src);
      src.start(startAt);

      if (!state.firstChunkPlayed) {
        state.firstChunkPlayed = true;
        setTeacherStatus_('Teacher Speaking...');
      }

      // Safety timeout
      setTimeout(resolve, Math.max(1500, buf.duration * 1000 + 500));
    } catch (e) { console.warn('playBase64Sequence failed', e); resolve(); }
  });
}

/* ============================================================
   SPEAK
   ============================================================ */
function buildAnnouncerPrompt_(text) {
  return `Read this exact text aloud word-for-word and do not answer it: "${text}"`;
}

/**
 * Upgrade #1: speak with KV audio cache.
 * clipId e.g. "intro", "q1".."q10", "repeat_intro", "repeat_q1".."repeat_q10"
 */
async function speakCached_(clipId, text) {
  state.turnCompleteFlag = false;
  state.firstChunkPlayed = false;
  setTeacherStatus_('Teacher Preparing...');

  // 1) Try cache first
  const cached = await getCachedAudio_(clipId);
  if (cached) {
    try {
      const obj = JSON.parse(cached);
      const chunks = Array.isArray(obj.chunks) ? obj.chunks : [];
      if (chunks.length > 0) {
        await playBase64Sequence_(chunks);
        state.turnCompleteFlag = true;
        return;
      }
    } catch {}
  }

  // 2) Generate via Gemini, capturing chunks
  if (!state.geminiSocket || state.geminiSocket.readyState !== WebSocket.OPEN) {
    await sleep(1500); return;
  }

  state.capturingChunks = [];
  try {
    state.geminiSocket.send(JSON.stringify({
      clientContent: {
        turns: [{ role: 'user', parts: [{ text: buildAnnouncerPrompt_(text) }] }],
        turnComplete: true,
      },
    }));
  } catch {
    state.capturingChunks = null;
    await sleep(1500); return;
  }

  await waitForSpeechEnd_();

  // 3) Save captured chunks to KV
  const captured = state.capturingChunks;
  state.capturingChunks = null;
  if (captured && captured.length > 0) {
    try {
      await putCachedAudio_(clipId, JSON.stringify({ chunks: captured }));
    } catch {}
  }
}

async function speakQuestion_(index, questionText) {
  const prefix = urduOrdinals[index] || `سوال نمبر ${index + 1}:`;
  const clipId = `q${index + 1}`;
  await speakCached_(clipId, `${prefix} ${questionText}`);
}

async function speakRepeatQuestion_(index, questionText) {
  const prefix = urduOrdinals[index] || `سوال نمبر ${index + 1}:`;
  const clipId = `repeat_q${index + 1}`;
  await speakCached_(clipId, `${prefix} ${questionText}`);
}

function waitForSpeechEnd_(timeoutMs = 30000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      const noAudio = state.pendingAudioSources.size === 0;
      const drained = state.audioContext ? state.audioContext.currentTime >= state.nextStartTime - 0.05 : true;
      if (state.turnCompleteFlag && noAudio && drained) { resolve(); return; }
      if (Date.now() - started > timeoutMs) { resolve(); return; }
      setTimeout(check, 100);
    };
    check();
  });
}

function setTeacherStatus_(text) {
  const el = document.getElementById('teacher-status-text');
  if (el) el.textContent = text;
}

/* ============================================================
   TEST SEQUENCE
   ============================================================ */
async function startTestSequence_() {
  if (state.testStarted) return;
  state.testStarted = true;
  showScreen('test');

  // Keep participant polling ALIVE through the test (Upgrade #2)
  // (do NOT clear participantsInterval)

  await ensureAudioUnlocked_();
  await initGeminiLive_();

  const intro = String(state.settings.Intro_Script || '')
    .replace(/\{AI_Name\}/g, state.settings.AI_Name || 'Teacher');

  setTeacherStatus_('Teacher Preparing...');
  await speakCached_('intro', intro);

  const roundLabel = document.getElementById('test-round-label');
  if (roundLabel) roundLabel.textContent = 'Round 1';

  for (let i = 0; i < 10; i++) {
    state.currentQ = i;
    await runRound1Question_(i);
  }

  await runRound2_();
  await finishTest_();
}

async function runRound1Question_(index) {
  const q = state.questions[index];
  if (!q) return;

  document.getElementById('test-q-progress').textContent = `Q${index + 1}/10`;

  const qEn = document.getElementById('q-en');
  const qRo = document.getElementById('q-roman');
  const qUr = document.getElementById('q-ur');
  if (qEn) qEn.textContent = q.questionEN || '';
  if (qRo) qRo.textContent = q.questionRoman || '';
  if (qUr) qUr.textContent = q.questionUR || '';

  const inp = document.getElementById('input-answer');
  if (inp) {
    inp.value = state.answers[index] || '';
    inp.placeholder = `Answer ${index + 1}...`;
    inp.disabled = false;
  }
  const sendBtn = document.getElementById('btn-send-answer');
  if (sendBtn) { sendBtn.disabled = false; sendBtn.innerHTML = '<svg><use href="#i-send"/></svg>Send'; }

  document.getElementById('teacher-status').classList.remove('hidden');
  document.getElementById('question-panel').classList.add('hidden');
  document.getElementById('repeat-panel').classList.add('hidden');

  const fill = document.getElementById('q-timer-fill');
  const txt = document.getElementById('q-timer-text');
  if (fill) { fill.style.width = '100%'; fill.classList.remove('warn'); }
  if (txt) txt.textContent = (q.timerSec || 10) + 's';

  const spokenText = q.questionUR || q.questionRoman || q.questionEN || `Question ${index + 1}`;
  await speakQuestion_(index, spokenText);

  document.getElementById('teacher-status').classList.add('hidden');
  document.getElementById('question-panel').classList.remove('hidden');

  await runTimer_(index, q.timerSec || 10);
}

function runTimer_(index, seconds) {
  return new Promise((resolve) => {
    if (state.timerInterval) clearInterval(state.timerInterval);
    state.timerLeft = seconds;
    const total = seconds;
    const fill = document.getElementById('q-timer-fill');
    const txt = document.getElementById('q-timer-text');
    const inp = document.getElementById('input-answer');
    const sendBtn = document.getElementById('btn-send-answer');

    if (sendBtn) {
      sendBtn.disabled = false;
      sendBtn.innerHTML = '<svg><use href="#i-send"/></svg>Send';
      sendBtn.onclick = () => {
        state.answers[index] = (inp?.value || '').trim();
        if (inp) inp.disabled = true;
        sendBtn.disabled = true;
        sendBtn.textContent = 'Answer Saved — Waiting for timer';
      };
    }

    let resolved = false;
    const finish = () => {
      if (resolved) return;
      resolved = true;
      clearInterval(state.timerInterval);
      state.timerInterval = null;
      if (inp && !inp.disabled) state.answers[index] = inp.value.trim();
      if (sendBtn) sendBtn.onclick = null;
      resolve();
    };

    state.timerInterval = setInterval(() => {
      state.timerLeft--;
      const pct = Math.max(0, (state.timerLeft / total) * 100);
      if (fill) fill.style.width = pct + '%';
      if (txt) txt.textContent = Math.max(0, state.timerLeft) + 's';
      if (state.timerLeft <= 5 && fill) fill.classList.add('warn');
      if (state.timerLeft <= 0) finish();
    }, 1000);
  });
}

async function runRound2_() {
  document.getElementById('test-round-label').textContent = 'Round 2 — Repeat';
  document.getElementById('question-panel').classList.add('hidden');
  document.getElementById('teacher-status').classList.remove('hidden');
  setTeacherStatus_('Teacher Preparing...');

  await speakCached_('repeat_intro', 'Main saare questions repeat kar rahi hoon, ek dafa ghaur se parh lein');

  renderRepeatPanel_();
  document.getElementById('repeat-panel').classList.remove('hidden');
  document.getElementById('teacher-status').classList.add('hidden');

  const gap = (parseInt(state.settings.Repeat_Gap_Sec, 10) || 4) * 1000;
  for (let i = 0; i < 10; i++) {
    const q = state.questions[i];
    if (!q) continue;
    const spokenText = q.questionUR || q.questionRoman || q.questionEN || `Question ${i + 1}`;

    document.getElementById('teacher-status').classList.remove('hidden');
    setTeacherStatus_('Teacher Preparing...');
    await speakRepeatQuestion_(i, spokenText);

    if (i < 9) {
      document.getElementById('teacher-status').classList.add('hidden');
      await sleep(gap);
    }
  }

  document.getElementById('teacher-status').classList.add('hidden');
  document.getElementById('repeat-panel').classList.remove('hidden');

  const finalEl = document.getElementById('final-countdown');
  let remaining = 10;
  if (finalEl) finalEl.textContent = '10';

  await new Promise((resolve) => {
    const iv = setInterval(() => {
      remaining--;
      if (finalEl) finalEl.textContent = String(Math.max(0, remaining)).padStart(2, '0');
      if (remaining <= 0) { clearInterval(iv); resolve(); }
    }, 1000);
  });

  for (let i = 0; i < 10; i++) {
    const inp = document.getElementById(`repeat-input-${i}`);
    if (inp) state.answers[i] = inp.value.trim();
  }
}

function renderRepeatPanel_() {
  const wrap = document.getElementById('repeat-answers');
  if (!wrap) return;
  wrap.innerHTML = state.questions.map((q, i) => {
    const label = q.questionRoman || q.questionEN || `Question ${i + 1}`;
    return `
    <div class="repeat-row">
      <label>Q${i + 1}. ${escapeHtml(label)}</label>
      <input id="repeat-input-${i}" type="text"
             value="${escapeAttr(state.answers[i] || '')}" placeholder="Your answer..." />
    </div>`;
  }).join('');
}

/* ============================================================
   SMART GRADING (Upgrade #3)
   AND across comma-separated groups,
   OR within slash-separated alternatives.
   ============================================================ */
function gradeAnswer_(keyword, answer) {
  const kwRaw = String(keyword || '').trim();
  const ans = String(answer || '').trim().toLowerCase();
  if (!ans) return 0;
  if (!kwRaw) return 0;

  // Special: any non-empty answer is correct
  if (kwRaw.toLowerCase() === 'okay') return 1;

  // Split into required groups by comma
  const groups = kwRaw.split(',').map(g => g.trim()).filter(Boolean);
  if (groups.length === 0) return 0;

  for (const group of groups) {
    // Within each group, any slash-separated alternative counts (OR)
    const alternatives = group.split('/').map(a => a.trim().toLowerCase()).filter(Boolean);
    if (alternatives.length === 0) return 0;
    const satisfied = alternatives.some(alt => ans.includes(alt));
    if (!satisfied) return 0;
  }
  return 1;
}

function calculateGrade_(score) {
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

async function submitResultWithRetry_(payload, maxAttempts = 3) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(GAS_URL, { method: 'POST', body: JSON.stringify(payload) });
      if (res.ok) return true;
    } catch (e) { console.warn(`submitResult attempt ${attempt} failed`, e); }
    await sleep(800 * attempt);
  }
  return false;
}

async function finishTest_() {
  let score = 0;
  for (let i = 0; i < 10; i++) {
    const q = state.questions[i];
    if (q) score += gradeAnswer_(q.answerKeyword, state.answers[i]);
  }
  const grade = calculateGrade_(score);

  const saved = await submitResultWithRetry_({
    action: 'submitResult',
    memberName: state.memberName,
    testCode: state.testCode,
    score,
    grade,
  });

  if (!saved) toast('Result save failed. Contact your upline.');

  state.testLocked = true;
  state.testCompletedAt = Date.now();
  updateTimeGate();

  if (state.geminiSocket) { try { state.geminiSocket.close(); } catch {} state.geminiSocket = null; }

  showScreen('done');

  // Upgrade #2: hide live bar + stop polling on Done
  if (state.participantsInterval) { clearInterval(state.participantsInterval); state.participantsInterval = null; }
}

/* ============================================================
   UPLINE LOGIN — server already scopes results by Test_Code.
   ============================================================ */
async function handleUplineLogin() {
  const inputEl = document.getElementById('input-login-code');
  const code = (inputEl?.value || '').trim();
  const errEl = document.getElementById('upline-error');
  errEl.textContent = '';

  if (!code) { errEl.textContent = 'Please enter your login code'; return; }

  state.uplineData = null;
  state.uplineName_self = '';
  try { localStorage.removeItem('aq_upline_data'); } catch {}
  const wrap = document.getElementById('upline-results');
  if (wrap) wrap.innerHTML = '';
  document.getElementById('dash-welcome').textContent = 'Welcome Mam';

  document.getElementById('btn-upline-login').disabled = true;
  try {
    const res = await gasCall('uplineLogin', { loginCode: code });
    if (!res.valid) { errEl.textContent = 'Invalid login code'; return; }

    const rawResults = Array.isArray(res.results) ? res.results : [];
    const ownResults = rawResults.filter(r => {
      const name = String(r?.memberName ?? r?.Member_Name ?? '').trim();
      return name.length > 0;
    });

    state.uplineData = { ...res, results: ownResults };
    state.uplineName_self = res.uplineName || '';

    try {
      localStorage.setItem('aq_upline_data', JSON.stringify({
        uplineName: state.uplineName_self,
        results: ownResults,
      }));
    } catch {}

    renderUplineDashboard_(state.uplineData);
    showScreen('upline-dash');
  } catch {
    errEl.textContent = 'Connection error. Try again.';
  } finally {
    document.getElementById('btn-upline-login').disabled = false;
  }
}

function normalizeResultRow_(r) {
  return {
    date: r.date ?? r.Date ?? '',
    memberName: String(r.memberName ?? r.Member_Name ?? '').trim(),
    score: r.score ?? r.Score ?? 0,
    grade: String(r.grade ?? r.Grade ?? '').trim(),
  };
}

function renderUplineDashboard_(data) {
  document.getElementById('dash-welcome').textContent = `Welcome Mam ${data.uplineName || ''}`;

  const wrap = document.getElementById('upline-results');
  const results = (data.results || []).map(normalizeResultRow_);
  if (results.length === 0) {
    wrap.innerHTML = '<p style="color:#94A3B8;text-align:center;padding:40px 0;font-size:14px;">No members yet</p>';
    return;
  }

  const grouped = {};
  results.forEach(r => {
    const key = String(r.date || '').trim() || '—';
    (grouped[key] = grouped[key] || []).push(r);
  });
  const dateKeys = Object.keys(grouped).sort().reverse();

  wrap.innerHTML = dateKeys.map(dateKey => `
    <div class="date-group">
      <div class="date-group-header">
        <svg style="width:12px;height:12px;"><use href="#i-clock"/></svg>
        ${escapeHtml(formatDateDisplay(dateKey))}
      </div>
      ${grouped[dateKey].map(r => `
        <div class="member-row">
          <div class="member-info">
            <div class="member-name">${escapeHtml(r.memberName)}</div>
            <div class="member-meta">Score ${r.score}/10</div>
          </div>
          <span class="grade-pill ${escapeHtml(r.grade)}">${escapeHtml(r.grade)}</span>
          <div class="icon-row">
            <button class="icon-btn-sm wa" data-member="${escapeAttr(r.memberName)}" data-grade="${escapeAttr(r.grade)}" title="Share on WhatsApp">
              <svg><use href="#i-whatsapp"/></svg>
            </button>
            <button class="icon-btn-sm arrow" data-member="${escapeAttr(r.memberName)}" data-grade="${escapeAttr(r.grade)}" title="View certificate">
              <svg><use href="#i-arrow-right"/></svg>
            </button>
          </div>
        </div>`).join('')}
    </div>`).join('');

  wrap.querySelectorAll('.icon-btn-sm.wa').forEach(btn => {
    btn.onclick = () => shareMemberWhatsApp_(btn.getAttribute('data-member'), btn.getAttribute('data-grade'));
  });
  wrap.querySelectorAll('.icon-btn-sm.arrow').forEach(btn => {
    btn.onclick = () => openMemberModal_(btn.getAttribute('data-member'), btn.getAttribute('data-grade'));
  });
}

/* ============================================================
   CERTIFICATE CANVAS
   ============================================================ */
async function loadPosterImage_() {
  if (state.posterImage) return state.posterImage;
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => { state.posterImage = img; resolve(img); };
    img.onerror = () => reject(new Error('Poster load failed'));
    img.src = POSTER_URL + '?t=' + Date.now();
  });
}

function drawCertToCanvas_(canvas, name, fontCss) {
  const img = state.posterImage;
  if (!img || !canvas) return;
  const ctx = canvas.getContext('2d');
  canvas.width = img.naturalWidth || 1080;
  canvas.height = img.naturalHeight || 1350;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  if (!name) return;
  const cx = canvas.width * 0.50;
  const cy = canvas.height * 0.502;
  const fontSize = Math.round(canvas.width * 0.062);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 2;
  ctx.font = `700 ${fontSize}px ${fontCss}`;
  ctx.fillText(name, cx, cy);
  ctx.restore();
}

function buildCongratsMsg_(memberName, grade) {
  return `بسم اللہ الرحمٰن الرحیم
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
}

/* ============================================================
   MEMBER MODAL
   ============================================================ */
async function openMemberModal_(memberName, grade) {
  state.certMember = { name: memberName, grade };
  document.getElementById('modal-member').classList.add('active');
  const loading = document.getElementById('member-canvas-loading');
  if (loading) loading.classList.remove('hidden');
  const msgEl = document.getElementById('member-msg');
  if (msgEl) msgEl.value = buildCongratsMsg_(memberName, grade);
  try {
    await loadPosterImage_();
    const canvas = document.getElementById('member-canvas');
    drawCertToCanvas_(canvas, memberName, state.selectedFont);
    if (loading) loading.classList.add('hidden');
  } catch {
    if (loading) loading.textContent = 'Certificate failed to load';
  }
}

async function copyMemberMsg_() {
  const txt = document.getElementById('member-msg').value;
  try { await navigator.clipboard.writeText(txt); toast('Copied!'); }
  catch {
    const el = document.getElementById('member-msg');
    el.select(); document.execCommand('copy'); toast('Copied!');
  }
}

/* ============================================================
   WHATSAPP SHARE
   ============================================================ */
async function shareMemberWhatsApp_(memberName, grade) {
  try {
    await loadPosterImage_();
  } catch { toast('Poster load failed'); return; }

  const off = document.createElement('canvas');
  drawCertToCanvas_(off, memberName, state.selectedFont);

  const msg = buildCongratsMsg_(memberName, grade);
  const safeName = (memberName || 'Member').replace(/\s+/g, '_');

  off.toBlob(async (blob) => {
    if (!blob) { fallbackWaLink_(msg); return; }
    const file = new File([blob], `${safeName}_Certificate.png`, { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], text: msg, title: 'AssabiqQuun Certificate' });
        return;
      } catch (e) { if (e.name === 'AbortError') return; }
    }
    fallbackWaLink_(msg);
  }, 'image/png');
}

function fallbackWaLink_(msg) {
  window.open('https://wa.me/?text=' + encodeURIComponent(msg), '_blank');
  toast('WhatsApp opened — attach image manually');
}

/* ============================================================
   UPLINE SETTINGS
   ============================================================ */
async function openUplineSettings_() {
  showScreen('upline-settings');
  const wrap = document.getElementById('settings-font-buttons');
  const ownName = state.uplineName_self || 'Upline';
  wrap.innerHTML = FONT_OPTIONS.map(f => `
    <button class="font-btn ${state.selectedFont === f.css ? 'active' : ''}"
            data-font="${escapeAttr(f.css)}"
            style="font-family: ${f.css}">
      ${escapeHtml(ownName)}
    </button>`).join('');

  wrap.querySelectorAll('.font-btn').forEach(btn => {
    btn.onclick = () => {
      state.selectedFont = btn.getAttribute('data-font');
      localStorage.setItem('aq_font', state.selectedFont);
      wrap.querySelectorAll('.font-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      redrawSettingsPreview_();
    };
  });

  await redrawSettingsPreview_();
}

async function redrawSettingsPreview_() {
  const loading = document.getElementById('settings-canvas-loading');
  if (loading) loading.classList.remove('hidden');
  try {
    await loadPosterImage_();
    const canvas = document.getElementById('settings-canvas');
    drawCertToCanvas_(canvas, state.uplineName_self || 'Upline', state.selectedFont);
    if (loading) loading.classList.add('hidden');
  } catch {
    if (loading) loading.textContent = 'Preview failed to load';
  }
}

/* ============================================================
   EVENT WIRING
   ============================================================ */
document.addEventListener('DOMContentLoaded', async () => {
  const unlockOnce = () => { ensureAudioUnlocked_(); };
  document.addEventListener('pointerdown', unlockOnce, { once: true, passive: true });
  document.addEventListener('touchstart', unlockOnce, { once: true, passive: true });

  document.querySelectorAll('[data-back]').forEach(btn => {
    btn.onclick = () => {
      if (btn.getAttribute('data-back') === 'home') backToHome();
      else showScreen(btn.getAttribute('data-back'));
    };
  });

  document.getElementById('btn-knowledge-test').onclick = () => {
    if (document.getElementById('btn-knowledge-test').disabled) return;
    showScreen('entry');
  };

  document.getElementById('btn-upline-portal').onclick = () => openUplineLoginScreen_();

  document.getElementById('btn-verify').onclick = handleVerify;
  document.getElementById('btn-modal-back').onclick = () => document.getElementById('modal-verify').classList.remove('active');
  document.getElementById('btn-modal-yes').onclick = handleConfirmYes;

  document.getElementById('btn-done-home').onclick = backToHome;

  document.getElementById('btn-upline-login').onclick = handleUplineLogin;

  document.getElementById('btn-dash-home').onclick = backToHome;
  document.getElementById('btn-open-settings').onclick = () => openUplineSettings_();

  document.getElementById('btn-settings-back').onclick = () => showScreen('upline-dash');

  document.getElementById('btn-modal-close').onclick = () => document.getElementById('modal-member').classList.remove('active');
  document.getElementById('btn-copy-msg').onclick = copyMemberMsg_;

  try {
    await loadSettingsAndQuestions();
    updateTimeGate();
    setInterval(updateTimeGate, 1000);

    const saved = restoreState_();
    if (saved && saved.currentScreen && saved.currentScreen !== 'home') {
      state.memberName = saved.memberName || '';
      state.testCode = saved.testCode || '';
      state.uplineName = saved.uplineName || '';
      state.sessionId = saved.sessionId || buildSessionId_();
      state.answers = saved.answers || Array(10).fill('');
      state.currentQ = saved.currentQ || 0;
      state.testStarted = saved.testStarted || false;
      state.testLocked = saved.testLocked || false;
      state.testCompletedAt = saved.testCompletedAt || 0;
      state.uplineName_self = saved.uplineName_self || '';

      const screen = saved.currentScreen;
      if (screen === 'upline-dash' && state.uplineName_self) {
        showScreen('home');
      } else if (screen === 'done' || state.testLocked) {
        showScreen('done');
      } else if (state.testStarted) {
        showScreen('test');
        resumeTest_();
      } else if (screen === 'waiting') {
        enterWaitingRoom();
      } else {
        showScreen('home');
      }
    }
  } catch (e) {
    console.warn('Config load failed', e);
    const note = document.getElementById('lock-note');
    if (note) note.textContent = 'Connection error';
  }
});

async function resumeTest_() {
  if (!state.testStarted) return;
  showScreen('test');
  await ensureAudioUnlocked_();
  await initGeminiLive_();
  const roundLabel = document.getElementById('test-round-label');
  if (roundLabel) roundLabel.textContent = 'Round 1';
  for (let i = state.currentQ; i < 10; i++) {
    state.currentQ = i;
    await runRound1Question_(i);
  }
  await runRound2_();
  await finishTest_();
}
