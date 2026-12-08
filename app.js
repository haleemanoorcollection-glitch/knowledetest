/* ============================================================
   AssabiqQuun Knowledge Test — app.js (final)
   Fixes: zero-delay PCM streaming, question field mapping,
   synchronized timer, repeat round, correct result submit
   ============================================================ */

const GAS_URL = 'https://script.google.com/macros/s/AKfycbyNTHP8oOS9ItktaUEQLLXhsn9radDVwCofNqKs9w8ZBOnDhKJ_nqtIHdT6TcpTUCrg/exec';
const WORKER_BASE = '';
const POSTER_URL = 'https://raw.githubusercontent.com/haleemanoorcollection-glitch/congratsposter/main/IMG-20261028-WA0034(3).jpg';

/* ============================================================
   STATE
   ============================================================ */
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

  // Gemini Live
  geminiSocket: null,
  audioContext: null,
  audioUnlocked: false,
  audioMode: 'live',           // 'live' | 'tts' | 'webspeech'
  pendingAudioSources: new Set(),
  turnCompleteFlag: false,
  playbackStarted: false,      // flipped when first chunk of current turn actually plays
  firstChunkPlayed: false,

  // Test flow
  testStarted: false,
  testLocked: false,

  // Upline / cert
  uplineData: null,
  certMember: null,
  posterImage: null,
  selectedFont: "'Cinzel', serif",

  currentScreen: 'home'
};

/* ============================================================
   API HELPERS
   ============================================================ */
async function gasCall(action, payload = {}) {
  // POST, no custom Content-Type → avoids CORS preflight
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

/* ============================================================
   LOAD CONFIG + QUESTIONS (FIX #2: correct key mapping)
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
    timerSec:      Number(q.timerSec ?? q.Timer_Sec ?? 10) || 10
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
      showScreen('soon');
      const msgEl = document.getElementById('soon-msg');
      if (msgEl) msgEl.textContent = 'Ready? Tap below to begin.';
      const tapBtn = document.getElementById('btn-tap-start');
      if (tapBtn) tapBtn.classList.remove('hidden');
      return;
    }
    if (countdownEnd && now >= countdownEnd) {
      if (state.currentScreen !== 'soon') showScreen('soon');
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
   AUDIO UNLOCK (user gesture)
   ============================================================ */
async function unlockAudioAndStart() {
  try {
    if (!state.audioContext) {
      state.audioContext = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
    }
    if (state.audioContext.state === 'suspended') {
      await state.audioContext.resume();
    }
    // Prime with silent buffer (fixes iOS/Android Chrome)
    const buf = state.audioContext.createBuffer(1, 1, 24000);
    const src = state.audioContext.createBufferSource();
    src.buffer = buf;
    src.connect(state.audioContext.destination);
    src.start(0);
    state.audioUnlocked = true;
  } catch (e) {
    console.warn('Audio unlock failed', e);
  }
  const tapBtn = document.getElementById('btn-tap-start');
  if (tapBtn) tapBtn.classList.add('hidden');
  await startTestSequence();
}

/* ============================================================
   GEMINI LIVE — single persistent WS (FIX #1)
   ============================================================ */
async function initGeminiLive() {
  try {
    const res = await workerCall('/api/gemini-live', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction:
          'Read ONLY the exact text given to you aloud immediately. ' +
          'Do not add any extra words. Do not greet. Do not ask questions.'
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

    socket.onmessage = handleGeminiMessage;
    socket.onclose = () => { console.warn('Gemini WS closed'); state.audioMode = 'tts'; };
    socket.onerror = (e) => { console.warn('Gemini WS error', e); state.audioMode = 'tts'; };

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
        let msg;
        try {
          msg = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data));
        } catch { return; }
        if (msg.setupComplete) {
          socket.removeEventListener('message', onSetup);
          resolve();
        }
      };
      socket.addEventListener('message', onSetup);
      setTimeout(resolve, 4000);
    });

    state.audioMode = 'live';
    return true;
  } catch (e) {
    console.warn('Gemini init failed → fallback mode', e);
    state.audioMode = 'tts';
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
          // Immediate playback (do NOT wait for turnComplete)
          playPCMBase64(part.inlineData.data);
        }
      }
    }
    if (sc.turnComplete) state.turnCompleteFlag = true;
  }
}

/* Play one PCM chunk right now. Flips status label on first chunk. */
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

    // First audible byte of this turn → update label
    if (!state.firstChunkPlayed) {
      state.firstChunkPlayed = true;
      setSpeakingLabel('🎙️ Teacher Speaking...');
    }
  } catch (e) { console.warn('PCM decode err', e); }
}

/* ============================================================
   STATUS LABEL (FIX #1)
   ============================================================ */
function setSpeakingLabel(text) {
  const el = document.querySelector('#ai-speaking p');
  if (el) el.textContent = text;
}
function setPreparingLabel() {
  setSpeakingLabel('⏳ Teacher Preparing...');
}
function setSpeakingUI() {
  const sp = document.getElementById('ai-speaking');
  const qp = document.getElementById('question-panel');
  if (sp) sp.classList.remove('hidden');
  if (qp) qp.classList.add('hidden');
  setPreparingLabel();
  state.firstChunkPlayed = false;
}
function showQuestionPanel() {
  const sp = document.getElementById('ai-speaking');
  const qp = document.getElementById('question-panel');
  if (sp) sp.classList.add('hidden');
  if (qp) qp.classList.remove('hidden');
}

/* ============================================================
   SPEAK — resolves when turnComplete AND audio drain finished
   ============================================================ */
async function speak(text) {
  // Reset per-turn flags
  state.turnCompleteFlag = false;
  state.firstChunkPlayed = false;
  setPreparingLabel();

  // Mode 1: Live WS
  if (state.audioMode === 'live'
      && state.geminiSocket
      && state.geminiSocket.readyState === WebSocket.OPEN) {
    state.geminiSocket.send(JSON.stringify({ realtimeInput: { text } }));
    await waitForSpeechEnd();
    return;
  }

  // Mode 2: /api/gemini-tts fallback
  if (state.audioMode !== 'webspeech') {
    try {
      const res = await workerCall('/api/gemini-tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text })
      });
      if (res.success && res.audio && state.audioContext) {
        await playAndWait(res.audio);
        return;
      }
    } catch (e) { console.warn('TTS fallback failed', e); }
    state.audioMode = 'webspeech';
  }

  // Mode 3: Web Speech
  await speakWebSpeech(text);
}

function waitForSpeechEnd(timeoutMs = 30000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      const noAudio = state.pendingAudioSources.size === 0;
      if (state.turnCompleteFlag && noAudio) { resolve(); return; }
      if (Date.now() - started > timeoutMs) { resolve(); return; }
      setTimeout(check, 100);
    };
    check();
  });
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
      setSpeakingLabel('🎙️ Teacher Speaking...');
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
      u.onstart = () => setSpeakingLabel('🎙️ Teacher Speaking...');
      u.onend = () => resolve();
      u.onerror = () => resolve();
      window.speechSynthesis.speak(u);
      setTimeout(resolve, Math.max(2000, text.length * 80));
    } catch { resolve(); }
  });
}

/* ============================================================
   TEST SEQUENCE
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
  await sleep(800);

  // Intro
  const intro = String(state.settings.Intro_Script || '')
    .replace(/\{AI_Name\}/g, state.settings.AI_Name || 'Teacher');
  setSpeakingUI();
  await speak(intro);

  // Round 1
  const roundLabel = document.getElementById('test-round-label');
  if (roundLabel) roundLabel.textContent = 'Round 1';

  for (let i = 0; i < 10; i++) {
    state.currentQ = i;
    await runQuestionRound1(i);
  }

  // Round 2
  await runRound2();

  // Grade & Submit
  await submitAndFinish();
}

async function runQuestionRound1(index) {
  const q = state.questions[index];
  if (!q) {
    console.warn('Missing question at index', index);
    return;
  }

  const prog = document.getElementById('test-q-progress');
  if (prog) prog.textContent = `Q${index + 1}/10`;

  // 1) Hide question, show AI speaking
  setSpeakingUI();

  // 2) Speak question (uses questionEN / questionRoman keys)
  const textToSpeak = q.questionEN || q.questionRoman || `Question ${index + 1}`;
  await speak(`Question ${index + 1}. ${textToSpeak}`);

  // 3) Reveal question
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
  if (sendBtn) {
    sendBtn.disabled = false;
    sendBtn.textContent = 'Send';
  }
  showQuestionPanel();

  // 4) Timer — FIX #3: full timerSec always, Send only locks input
  await runTimer(index, q.timerSec || 10);
}

/* FIX #3: Send locks input but NEVER skips the countdown. */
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

    // User can press Send once → locks input & button, timer continues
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
      // Capture final value (in case user typed but never pressed Send)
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

/* FIX #4: Repeat round */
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
    const textToSpeak = q.questionEN || q.questionRoman || `Question ${i + 1}`;
    await speak(`Question ${i + 1}. ${textToSpeak}`);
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
   GRADING & SUBMIT (FIX #5)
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
  let finalScore = 0;
  for (let i = 0; i < 10; i++) {
    const q = state.questions[i];
    if (q) finalScore += gradeAnswer(q.answerKeyword, state.answers[i]);
  }
  const finalGrade = calculateGrade(finalScore);

  // FIX #5: exact JSON keys, no custom headers
  try {
    await fetch(GAS_URL, {
      method: 'POST',
      body: JSON.stringify({
        action: 'submitResult',
        memberName: state.memberName,
        testCode: state.testCode,
        score: finalScore,
        grade: finalGrade
      })
    });
  } catch (e) {
    console.warn('Submit failed', e);
  }

  state.testLocked = true;
  updateTimeGate();

  if (state.geminiSocket) {
    try { state.geminiSocket.close(); } catch {}
    state.geminiSocket = null;
  }

  showScreen('done');
}

/* ============================================================
   UPLINE PORTAL (FIX #5)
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

function normalizeResultRow(r) {
  // Support both camelCase and snake/Pascal keys from API
  return {
    date:       String(r.date ?? r.Date ?? '').trim(),
    memberName: String(r.memberName ?? r.Member_Name ?? '').trim(),
    score:      r.score ?? r.Score ?? 0,
    grade:      String(r.grade ?? r.Grade ?? '').trim()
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
    const d = r.date || '—';
    (grouped[d] = grouped[d] || []).push(r);
  });
  const dates = Object.keys(grouped).sort().reverse();

  wrap.innerHTML = dates.map(date => `
    <div class="date-group">
      <div class="date-group-header">📅 ${escapeHtml(date)}</div>
      ${grouped[date].map(r => `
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
  { label: 'Poppins',          css: "'Poppins', sans-serif" }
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

  const tapBtn = document.getElementById('btn-tap-start');
  if (tapBtn) tapBtn.onclick = unlockAudioAndStart;

  try {
    await loadSettingsAndQuestions();
    updateTimeGate();
    setInterval(updateTimeGate, 1000);
  } catch (e) {
    const note = document.getElementById('lock-note');
    if (note) note.textContent = 'Connection error';
  }
});
