/* ============================================================
   AssabiqQuun Knowledge Test — app.js
   Locked: gemini-4-live · Fola · Urdu voice
   Audio unlocked on "Yes" · Strict time-gate · Fresh sessions
   ============================================================ */

const GAS_URL = 'https://script.google.com/macros/s/AKfycbyNTHP8oOS9ItktaUEQLLXhsn9radDVwCofNqKs9w8ZBOnDhKJ_nqtIHdT6TcpTUCrg/exec';
const WORKER_BASE = '';
const POSTER_URL = 'https://raw.githubusercontent.com/haleemanoorcollection-glitch/congratsposter/main/IMG-20261028-WA0034(3).jpg';

const GEMINI_WS_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const LIVE_MODEL = 'models/gemini-4-live';
const LIVE_VOICE = 'Fola';

const SYSTEM_INSTRUCTION =
  'You are a text-to-speech announcer for a test. Whenever you receive a message, ' +
  'ONLY read the text inside the quotes aloud word-for-word in a soft Pakistani Urdu ' +
  'accent. NEVER answer the question, NEVER refuse, and NEVER add any words of your own.';

const urduOrdinals = [
  "پہلا سوال:", "دوسرا سوال:", "تیسرا سوال:", "چوتھا سوال:", "پانچواں سوال:",
  "چھٹا سوال:", "ساتواں سوال:", "آٹھواں سوال:", "نواں سوال:", "دسواں سوال:",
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

  geminiSocket: null,
  geminiReady: false,
  audioContext: null,
  audioUnlocked: false,
  nextStartTime: 0,
  pendingAudioSources: new Set(),
  turnCompleteFlag: false,
  firstChunkPlayed: false,

  session: null,

  testStarted: false,
  testLocked: false,

  uplineData: null,
  certMember: null,
  posterImage: null,
  selectedFont: "'Cinzel', serif",

  currentScreen: 'home',
};

/* ============================================================
   PK-TIME HELPERS
   ============================================================ */
const PK_TZ = 'Asia/Karachi';

/* Build a Date object for today's HH:MM in PK time */
function pkTimeToDate_(hhmm) {
  if (!hhmm) return null;
  const parts = String(hhmm).trim().split(':');
  if (parts.length < 2) return null;
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);

  // Get today's Y-M-D as string in PK
  const now = new Date();
  const parts2 = new Intl.DateTimeFormat('en-CA', {
    timeZone: PK_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const y = Number(parts2.find(p => p.type === 'year').value);
  const mo = Number(parts2.find(p => p.type === 'month').value);
  const d = Number(parts2.find(p => p.type === 'day').value);

  // PK is UTC+5 (no DST)
  return new Date(Date.UTC(y, mo - 1, d, h - 5, m, 0));
}

function nowPk_() { return new Date(); }

/* Build sessionId like "2026-12-09_1750" (PK date + Open_Time) */
function buildSessionId_() {
  const openTime = state.settings.Open_Time || '00:00';
  const parts2 = new Intl.DateTimeFormat('en-CA', {
    timeZone: PK_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(nowPk_());
  const y = parts2.find(p => p.type === 'year').value;
  const mo = parts2.find(p => p.type === 'month').value;
  const d = parts2.find(p => p.type === 'day').value;
  return `${y}-${mo}-${d}_${openTime.replace(':', '')}`;
}

/* ============================================================
   API HELPERS
   ============================================================ */
async function gasCall(action, payload = {}) {
  const res = await fetch(GAS_URL, {
    method: 'POST',
    body: JSON.stringify({ action, ...payload }),
  });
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
  window.scrollTo(0, 0);
}
function toast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2200);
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
    return d.toLocaleDateString('en-GB', {
      day: '2-digit', month: 'short', year: 'numeric',
    });
  } catch { return String(raw); }
}

/* ============================================================
   STRICT TIME GATE (FIX #2)
   ============================================================ */
function updateTimeGate() {
  const btn = document.getElementById('btn-knowledge-test');
  const note = document.getElementById('lock-note');
  if (!btn) return;

  if (state.testLocked) {
    btn.disabled = true;
    note.textContent = 'Test has already started or ended. Late entry is not allowed.';
    return;
  }

  const openTime = pkTimeToDate_(state.settings.Open_Time);
  const realStart = pkTimeToDate_(state.settings.Real_Start_Time);
  if (!openTime) {
    btn.disabled = false;
    note.textContent = 'Tap to begin';
    return;
  }

  const now = nowPk_();

  // Too early
  if (now < openTime) {
    btn.disabled = true;
    const diffMs = openTime - now;
    const mins = Math.floor(diffMs / 60000);
    const secs = Math.floor((diffMs % 60000) / 1000);
    note.textContent = `Opens at ${state.settings.Open_Time} PKT (in ${mins}m ${secs}s)`;
    return;
  }

  // Past real start → strict lock, no late entry
  if (realStart && now >= realStart) {
    btn.disabled = true;
    note.textContent = 'Test has already started or ended. Late entry is not allowed.';
    return;
  }

  // Between Open_Time and Real_Start_Time → allowed
  btn.disabled = false;
  note.textContent = 'Tap to begin';
}

/* ============================================================
   LOAD CONFIG + QUESTIONS
   ============================================================ */
async function loadSettingsAndQuestions() {
  const data = await gasCall('getTestConfig');
  if (!data || !data.settings) throw new Error('Config load failed');
  state.settings = data.settings;

  const raw = data.questions || [];
  state.questions = raw.map(q => ({
    qNo:           q.qNo           ?? q.Q_No,
    questionEN:    q.questionEN    ?? q.Question_EN ?? '',
    questionRoman: q.questionRoman ?? q.Question_Roman ?? '',
    questionUR:    q.questionUR    ?? q.Question_UR ?? '',
    answerKeyword: q.answerKeyword ?? q.Answer_Keyword ?? '',
    timerSec:      Number(q.timerSec ?? q.Timer_Sec ?? 10) || 10,
  }));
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
  } catch {
    errEl.textContent = 'Connection error. Try again.';
  } finally {
    document.getElementById('btn-verify').disabled = false;
  }
}

/* FIX #1: Unlock audio on "Yes" click (inside user gesture) */
async function handleConfirmYes() {
  document.getElementById('modal-confirm-upline').classList.remove('active');

  // --- AUDIO UNLOCK (user gesture) ---
  try {
    if (!state.audioContext) {
      state.audioContext = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
    }
    if (state.audioContext.state === 'suspended') {
      await state.audioContext.resume();
    }
    // Play 0.05s silent buffer to fully unlock mobile audio
    const buf = state.audioContext.createBuffer(1, Math.floor(24000 * 0.05), 24000);
    const src = state.audioContext.createBufferSource();
    src.buffer = buf;
    src.connect(state.audioContext.destination);
    src.start(0);
    state.nextStartTime = state.audioContext.currentTime + buf.duration;
    state.audioUnlocked = true;
    console.log('Audio unlocked on Yes click');
  } catch (e) {
    console.warn('Audio unlock failed', e);
  }

  // Session ID for this scheduled test
  state.sessionId = buildSessionId_();

  // Register in KV under this session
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
  const countdownEl = document.getElementById('countdown-display');

  const tick = () => {
    const now = nowPk_();
    const countdownEnd = pkTimeToDate_(state.settings.Countdown_End_Time);
    const realStart = pkTimeToDate_(state.settings.Real_Start_Time);

    // Auto-start at Real_Start_Time — no tap button, audio already unlocked
    if (realStart && now >= realStart) {
      clearInterval(state.countdownInterval);
      state.countdownInterval = null;
      if (!state.testStarted) {
        startTestSequence(); // fires automatically
      }
      return;
    }

    if (countdownEnd && now >= countdownEnd) {
      if (state.currentScreen !== 'soon') {
        showScreen('soon');
        const msgEl = document.getElementById('soon-msg');
        if (msgEl) msgEl.textContent = 'Test will start soon...';
        // Hide the old tap button if it exists in the DOM
        const tapBtn = document.getElementById('btn-tap-start');
        if (tapBtn) tapBtn.classList.add('hidden');
      }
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

/* FIX #3: participants fetched per-session */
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
  state.participantsInterval = setInterval(fetchAndRender, 4000);
}

function renderParticipants(list) {
  const countEl = document.getElementById('participant-count');
  if (countEl) countEl.textContent = list.length;
  const grid = document.getElementById('participants-grid');
  if (!grid) return;
  grid.innerHTML = list.map(p => `
    <div class="participant-card">
      <div class="p-name">${escapeHtml(p.memberName)}</div>
      <div class="p-upline">👤 ${escapeHtml(p.uplineName)}</div>
    </div>`).join('');
}

/* ============================================================
   GEMINI LIVE
   ============================================================ */
async function fetchSessionConfig() {
  const res = await workerCall('/api/gemini-session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      memberName: state.memberName,
      sessionId: state.sessionId,
    }),
  });
  if (!res.success || !res.apiKey) throw new Error(res.error || 'No API key');
  state.session = res;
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
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: LIVE_VOICE } },
            },
          },
          systemInstruction: {
            parts: [{ text: SYSTEM_INSTRUCTION }],
          },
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

      handleGeminiMessage(ev);
    };

    socket.onerror = (e) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(e instanceof Error ? e : new Error('WS error'));
      }
    };

    socket.onclose = () => {
      state.geminiReady = false;
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(new Error('WS closed before setup'));
      }
    };
  });
}

async function initGeminiLive() {
  let session;
  try { session = await fetchSessionConfig(); }
  catch (e) { console.warn('Session config failed', e); return false; }

  try {
    const socket = await openGeminiSocket_(session.apiKey);
    state.geminiSocket = socket;
    state.geminiReady = true;
    socket.addEventListener('close', () => {
      state.geminiReady = false;
      console.warn('Gemini WS closed');
    });
    console.log('Gemini Live ready:', LIVE_MODEL, '/', LIVE_VOICE);
    return true;
  } catch (e) {
    console.warn('gemini-4-live setup failed', e);
    return false;
  }
}

function handleGeminiMessage(event) {
  let msg;
  try {
    const text = typeof event.data === 'string'
      ? event.data
      : new TextDecoder().decode(event.data);
    msg = JSON.parse(text);
  } catch { return; }

  if (msg.serverContent) {
    const sc = msg.serverContent;
    if (sc.modelTurn && sc.modelTurn.parts) {
      for (const part of sc.modelTurn.parts) {
        if (part.inlineData && part.inlineData.data) {
          schedulePCM(part.inlineData.data);
        }
      }
    }
    if (sc.turnComplete) state.turnCompleteFlag = true;
  }
}

function schedulePCM(base64Pcm) {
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
      setSpeakingLabel('🎙️ Teacher Speaking...');
    }
  } catch (e) { console.warn('PCM decode err', e); }
}

/* ============================================================
   STATUS LABELS
   ============================================================ */
function setSpeakingLabel(text) {
  const el = document.querySelector('#ai-speaking p');
  if (el) el.textContent = text;
}
function setSpeakingUI() {
  const sp = document.getElementById('ai-speaking');
  const qp = document.getElementById('question-panel');
  if (sp) sp.classList.remove('hidden');
  if (qp) qp.classList.add('hidden');
  setSpeakingLabel('⏳ Teacher Preparing...');
  state.firstChunkPlayed = false;
}
function showQuestionPanel() {
  const sp = document.getElementById('ai-speaking');
  const qp = document.getElementById('question-panel');
  if (sp) sp.classList.add('hidden');
  if (qp) qp.classList.remove('hidden');
}

/* ============================================================
   SPEAK
   ============================================================ */
function buildAnnouncerPrompt_(textToSpeak) {
  return `Read this exact text aloud word-for-word and do not answer it: "${textToSpeak}"`;
}

async function speak(text) {
  state.turnCompleteFlag = false;
  state.firstChunkPlayed = false;
  setSpeakingLabel('⏳ Teacher Preparing...');

  if (!state.geminiSocket || state.geminiSocket.readyState !== WebSocket.OPEN) {
    await sleep(1500);
    return;
  }

  try {
    state.geminiSocket.send(JSON.stringify({
      clientContent: {
        turns: [{ role: 'user', parts: [{ text: buildAnnouncerPrompt_(text) }] }],
        turnComplete: true,
      },
    }));
  } catch (e) {
    console.warn('Send failed', e);
    await sleep(1500);
    return;
  }

  await waitForSpeechEnd();
}

async function speakQuestion(index, questionText) {
  const prefix = urduOrdinals[index] || `سوال نمبر ${index + 1}:`;
  await speak(`${prefix} ${questionText}`);
}

function waitForSpeechEnd(timeoutMs = 30000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      const noAudioLeft = state.pendingAudioSources.size === 0;
      const queueDrained = state.audioContext
        ? state.audioContext.currentTime >= state.nextStartTime - 0.05
        : true;
      if (state.turnCompleteFlag && noAudioLeft && queueDrained) { resolve(); return; }
      if (Date.now() - started > timeoutMs) { resolve(); return; }
      setTimeout(check, 100);
    };
    check();
  });
}

/* ============================================================
   TEST SEQUENCE (auto-starts at Real_Start_Time)
   ============================================================ */
async function startTestSequence() {
  if (state.testStarted) return;
  state.testStarted = true;
  showScreen('test');

  if (state.participantsInterval) {
    clearInterval(state.participantsInterval);
    state.participantsInterval = null;
  }

  await initGeminiLive();

  const intro = String(state.settings.Intro_Script || '')
    .replace(/\{AI_Name\}/g, state.settings.AI_Name || 'Teacher');
  setSpeakingUI();
  await speak(intro);

  const roundLabel = document.getElementById('test-round-label');
  if (roundLabel) roundLabel.textContent = 'Round 1';

  for (let i = 0; i < 10; i++) {
    state.currentQ = i;
    await runQuestionRound1(i);
  }

  await runRound2();
  await submitAndFinish();
}

async function runQuestionRound1(index) {
  const q = state.questions[index];
  if (!q) return;

  const prog = document.getElementById('test-q-progress');
  if (prog) prog.textContent = `Q${index + 1}/10`;

  setSpeakingUI();
  const spokenText = q.questionUR || q.questionRoman || q.questionEN || `Question ${index + 1}`;
  await speakQuestion(index, spokenText);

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
  if (sendBtn) { sendBtn.disabled = false; sendBtn.textContent = 'Send'; }
  showQuestionPanel();

  await runTimer(index, q.timerSec || 10);
}

function runTimer(index, seconds) {
  return new Promise((resolve) => {
    if (state.timerInterval) clearInterval(state.timerInterval);
    state.timerLeft = seconds;
    const total = seconds;
    const fill = document.getElementById('q-timer-fill');
    const txt = document.getElementById('q-timer-text');
    if (fill) { fill.style.width = '100%'; fill.classList.remove('warn'); }
    if (txt) txt.textContent = seconds + 's';

    const inp = document.getElementById('input-answer');
    const sendBtn = document.getElementById('btn-send-answer');

    if (sendBtn) {
      sendBtn.disabled = false;
      sendBtn.textContent = 'Send';
      sendBtn.onclick = () => {
        state.answers[index] = (inp?.value || '').trim();
        if (inp) inp.disabled = true;
        sendBtn.disabled = true;
        sendBtn.textContent = '✅ Answer Saved! Waiting for timer...';
      };
    }

    let resolved = false;
    const finish = () => {
      if (resolved) return;
      resolved = true;
      clearInterval(state.timerInterval);
      state.timerInterval = null;
      if (inp && !inp.disabled) {
        state.answers[index] = inp.value.trim();
      }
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

async function runRound2() {
  const roundLabel = document.getElementById('test-round-label');
  if (roundLabel) roundLabel.textContent = 'Round 2 — Repeat';

  const qp = document.getElementById('question-panel');
  if (qp) qp.classList.add('hidden');
  const sp = document.getElementById('ai-speaking');
  if (sp) sp.classList.remove('hidden');

  await speak('Main saare questions repeat kar rahi hoon, ek dafa ghaur se parh lein');

  renderRepeatPanel();
  const rp = document.getElementById('repeat-panel');
  if (rp) rp.classList.remove('hidden');

  const gap = (parseInt(state.settings.Repeat_Gap_Sec, 10) || 4) * 1000;
  for (let i = 0; i < 10; i++) {
    const q = state.questions[i];
    if (!q) continue;
    const spokenText = q.questionUR || q.questionRoman || q.questionEN || `Question ${i + 1}`;
    await speakQuestion(i, spokenText);
    await sleep(gap);
  }

  await new Promise((resolve) => {
    const finishBtn = document.getElementById('btn-finish');
    if (!finishBtn) { resolve(); return; }
    finishBtn.onclick = () => {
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
  if (!wrap) return;
  wrap.innerHTML = state.questions.map((q, i) => `
    <div class="repeat-row">
      <label>Q${i + 1}. ${escapeHtml(q.questionEN || '')}</label>
      <input id="repeat-input-${i}" type="text"
             value="${escapeAttr(state.answers[i] || '')}"
             placeholder="Your answer..." />
    </div>`).join('');
}

/* ============================================================
   GRADING & SUBMIT — with retry (FIX #3)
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

/* Submit with automatic retry (3 attempts, exponential backoff) */
async function submitResultWithRetry_(payload, maxAttempts = 3) {
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(GAS_URL, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      // GAS sometimes returns 200 even on error; treat as success if we got a response
      if (res.ok) {
        console.log(`submitResult succeeded (attempt ${attempt})`);
        return true;
      }
      lastErr = new Error('HTTP ' + res.status);
    } catch (e) {
      lastErr = e;
      console.warn(`submitResult attempt ${attempt} failed`, e);
    }
    await sleep(800 * attempt); // backoff
  }
  console.error('submitResult failed after retries', lastErr);
  return false;
}

async function submitAndFinish() {
  let finalScore = 0;
  for (let i = 0; i < 10; i++) {
    const q = state.questions[i];
    if (q) finalScore += gradeAnswer(q.answerKeyword, state.answers[i]);
  }
  const finalGrade = calculateGrade(finalScore);

  // Save reliably — retries inside helper
  const saved = await submitResultWithRetry_({
    action: 'submitResult',
    memberName: state.memberName,
    testCode: state.testCode,
    score: finalScore,
    grade: finalGrade,
  });

  if (!saved) {
    toast('Result save failed. Contact your upline.');
  }

  state.testLocked = true;
  updateTimeGate();

  if (state.geminiSocket) {
    try { state.geminiSocket.close(); } catch {}
    state.geminiSocket = null;
  }
  state.geminiReady = false;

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
  } catch {
    errEl.textContent = 'Connection error. Try again.';
  } finally {
    document.getElementById('btn-upline-login').disabled = false;
  }
}

function normalizeResultRow(r) {
  return {
    date:       r.date ?? r.Date ?? '',
    memberName: String(r.memberName ?? r.Member_Name ?? '').trim(),
    score:      r.score ?? r.Score ?? 0,
    grade:      String(r.grade ?? r.Grade ?? '').trim(),
  };
}

function renderUplineDashboard(data) {
  const nameEl = document.getElementById('upline-name-dash');
  if (nameEl) nameEl.textContent = data.uplineName || 'My Members';

  const wrap = document.getElementById('upline-results');
  if (!wrap) return;

  const results = (data.results || []).map(normalizeResultRow);
  if (results.length === 0) {
    wrap.innerHTML = '<p style="color:#a0a0b0;text-align:center;padding:40px 0">No members yet</p>';
    return;
  }

  const grouped = {};
  results.forEach(r => {
    const key = String(r.date || '').trim() || '—';
    (grouped[key] = grouped[key] || []).push(r);
  });
  const dateKeys = Object.keys(grouped).sort().reverse();

  wrap.innerHTML = dateKeys.map(rawDate => `
    <div class="date-group">
      <div class="date-group-header">📅 ${escapeHtml(formatDateDisplay(rawDate))}</div>
      ${grouped[rawDate].map(r => `
        <div class="member-row">
          <div class="member-info">
            <div class="member-name">${escapeHtml(r.memberName)}</div>
            <div class="member-meta">Score ${r.score}/10</div>
          </div>
          <span class="grade-pill ${escapeHtml(r.grade)}">${escapeHtml(r.grade)}</span>
          <button class="arrow-btn"
                  data-member="${escapeAttr(r.memberName)}"
                  data-grade="${escapeAttr(r.grade)}">➔</button>
        </div>`).join('')}
    </div>`).join('');

  wrap.querySelectorAll('.arrow-btn').forEach(btn => {
    btn.onclick = () => openCertificate(
      btn.getAttribute('data-member'),
      btn.getAttribute('data-grade')
    );
  });
}

/* ============================================================
   CERTIFICATE
   ============================================================ */
const FONT_OPTIONS = [
  { label: 'Cinzel',           css: "'Cinzel', serif" },
  { label: 'Great Vibes',      css: "'Great Vibes', cursive" },
  { label: 'Playfair Display', css: "'Playfair Display', serif" },
  { label: 'Montserrat',       css: "'Montserrat', sans-serif" },
  { label: 'Poppins',          css: "'Poppins', sans-serif" },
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
  if (!wrap) return;
  wrap.innerHTML = FONT_OPTIONS.map((f, i) => `
    <button class="font-btn ${i === 0 ? 'active' : ''}"
            data-font="${escapeAttr(f.css)}"
            style="font-family: ${f.css}">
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
    if (loader) loader.classList.remove('hidden');
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      state.posterImage = img;
      if (loader) loader.classList.add('hidden');
      drawPoster();
      resolve();
    };
    img.onerror = () => {
      if (loader) loader.textContent = 'Poster failed to load';
      resolve();
    };
    img.src = POSTER_URL + '?t=' + Date.now();
  });
}

function drawPoster() {
  const canvas = document.getElementById('poster-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const img = state.posterImage;
  if (!img) return;

  canvas.width = img.naturalWidth || 1080;
  canvas.height = img.naturalHeight || 1350;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  const name = state.certMember ? state.certMember.name : '';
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
  const ta = document.getElementById('congrats-msg');
  if (ta) ta.value = msg;
}

function downloadCertificate() {
  const canvas = document.getElementById('poster-canvas');
  if (!canvas) return;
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
  if (!canvas) return;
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
   EVENT WIRING
   ============================================================ */
document.addEventListener('DOMContentLoaded', async () => {
  document.querySelectorAll('[data-back]').forEach(btn => {
    btn.onclick = () => showScreen(btn.getAttribute('data-back'));
  });
  const ktBtn = document.getElementById('btn-knowledge-test');
  if (ktBtn) ktBtn.onclick = () => {
    if (ktBtn.disabled) return;
    showScreen('entry');
  };
  const upBtn = document.getElementById('btn-upline-portal');
  if (upBtn) upBtn.onclick = () => showScreen('upline-login');

  const verifyBtn = document.getElementById('btn-verify');
  if (verifyBtn) verifyBtn.onclick = handleVerify;

  const cBack = document.getElementById('btn-confirm-back');
  if (cBack) cBack.onclick = () => document.getElementById('modal-confirm-upline').classList.remove('active');
  const cYes = document.getElementById('btn-confirm-yes');
  if (cYes) cYes.onclick = handleConfirmYes;

  const loginBtn = document.getElementById('btn-upline-login');
  if (loginBtn) loginBtn.onclick = handleUplineLogin;

  const dlBtn = document.getElementById('btn-download-cert');
  if (dlBtn) dlBtn.onclick = downloadCertificate;
  const cpBtn = document.getElementById('btn-copy-msg');
  if (cpBtn) cpBtn.onclick = copyCongratsMsg;
  const shBtn = document.getElementById('btn-share-whatsapp');
  if (shBtn) shBtn.onclick = shareBoth;
  const cbBtn = document.getElementById('btn-cert-back');
  if (cbBtn) cbBtn.onclick = () => showScreen('upline-dash');

  // Hide any legacy "Tap to Start" button
  const tapBtn = document.getElementById('btn-tap-start');
  if (tapBtn) tapBtn.classList.add('hidden');

  try {
    await loadSettingsAndQuestions();
    updateTimeGate();
    setInterval(updateTimeGate, 1000);
  } catch {
    const note = document.getElementById('lock-note');
    if (note) note.textContent = 'Connection error';
  }
});
