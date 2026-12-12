/**
 * _worker.js — Cloudflare Pages Functions / Workers
 * Env: GEMINI_API_KEY (secret), LIVE_USERS (KV), ASSETS (auto)
 *
 * Endpoints:
 *   POST /api/join             → { memberName, uplineName, sessionId } → roster KV TTL 1200
 *   GET  /api/participants     → ?sessionId=... → roster KV (single get, no list)
 *   POST /api/gemini-session   → { memberName, sessionId } → { apiKey, model, voice }
 *   GET  /api/audio            → ?sessionId=...&clipId=... → cached audio
 *   POST /api/audio            → { sessionId, clipId, audioBase64 } → store TTL 1200
 *
 * All other routes → static assets.
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};

const LIVE_MODEL = 'models/gemini-4-live';
const LIVE_VOICE = 'Fola';
const KV_TTL = 1200; // 20 minutes

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}
function errorResponse(message, status = 400) {
  return jsonResponse({ success: false, error: message }, status);
}

/* ------------------------------------------------------------------ */
/* ROSTER — single key per session                                    */
/* ------------------------------------------------------------------ */
async function readRoster_(env, sessionId) {
  const raw = await env.LIVE_USERS.get(`roster:${sessionId}`);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}
async function writeRoster_(env, sessionId, participants) {
  await env.LIVE_USERS.put(
    `roster:${sessionId}`,
    JSON.stringify(participants),
    { expirationTtl: KV_TTL }
  );
}

/* ------------------------------------------------------------------ */
/* POST /api/join                                                      */
/* ------------------------------------------------------------------ */
async function handleJoin(request, env) {
  let body;
  try { body = await request.json(); }
  catch { return errorResponse('Invalid JSON body'); }

  const memberName = String(body.memberName || '').trim();
  const uplineName = String(body.uplineName || '').trim();
  const sessionId  = String(body.sessionId || '').trim();

  if (!memberName || !uplineName || !sessionId) {
    return errorResponse('memberName, uplineName and sessionId are required');
  }

  const roster = await readRoster_(env, sessionId);
  const exists = roster.some(p =>
    String(p.memberName).trim().toLowerCase() === memberName.toLowerCase()
  );
  if (!exists) {
    roster.push({ memberName, uplineName });
    await writeRoster_(env, sessionId, roster);
  }

  // Also keep a per-member marker for /api/gemini-session verification
  try {
    await env.LIVE_USERS.put(
      `${sessionId}:participant:${memberName}`,
      JSON.stringify({ memberName, uplineName, sessionId, joinedAt: new Date().toISOString() }),
      { expirationTtl: KV_TTL }
    );
  } catch {}

  return jsonResponse({ success: true, participants: roster });
}

/* ------------------------------------------------------------------ */
/* GET /api/participants                                               */
/* ------------------------------------------------------------------ */
async function handleParticipants(env, url) {
  const sessionId = String(url.searchParams.get('sessionId') || '').trim();
  if (!sessionId) return errorResponse('sessionId query param is required');
  const participants = await readRoster_(env, sessionId);
  return jsonResponse({ success: true, participants });
}

/* ------------------------------------------------------------------ */
/* POST /api/gemini-session                                            */
/* ------------------------------------------------------------------ */
async function handleGeminiSession(request, env) {
  let body;
  try { body = await request.json(); }
  catch { return errorResponse('Invalid JSON body'); }

  const memberName = String(body.memberName || '').trim();
  const sessionId  = String(body.sessionId || '').trim();
  if (!memberName || !sessionId) {
    return errorResponse('memberName and sessionId are required', 401);
  }

  const kvKey = `${sessionId}:participant:${memberName}`;
  const raw = await env.LIVE_USERS.get(kvKey);
  if (!raw) return errorResponse('Not an active participant', 403);

  if (!env.GEMINI_API_KEY) {
    return errorResponse('Server misconfigured (missing API key)', 500);
  }

  return jsonResponse({
    success: true,
    apiKey: env.GEMINI_API_KEY,
    model: LIVE_MODEL,
    voice: LIVE_VOICE,
  });
}

/* ------------------------------------------------------------------ */
/* GET /api/audio                                                      */
/* ------------------------------------------------------------------ */
async function handleAudioGet(env, url) {
  const sessionId = String(url.searchParams.get('sessionId') || '').trim();
  const clipId    = String(url.searchParams.get('clipId') || '').trim();
  if (!sessionId || !clipId) {
    return errorResponse('sessionId and clipId are required');
  }
  const raw = await env.LIVE_USERS.get(`audio:${sessionId}:${clipId}`);
  if (!raw) return jsonResponse({ found: false });
  try {
    const obj = JSON.parse(raw);
    return jsonResponse({ found: true, audioBase64: obj.audioBase64 });
  } catch {
    return jsonResponse({ found: false });
  }
}

/* ------------------------------------------------------------------ */
/* POST /api/audio                                                     */
/* ------------------------------------------------------------------ */
async function handleAudioPost(request, env) {
  let body;
  try { body = await request.json(); }
  catch { return errorResponse('Invalid JSON body'); }

  const sessionId   = String(body.sessionId || '').trim();
  const clipId      = String(body.clipId || '').trim();
  const audioBase64 = String(body.audioBase64 || '');

  if (!sessionId || !clipId || !audioBase64) {
    return errorResponse('sessionId, clipId and audioBase64 are required');
  }

  await env.LIVE_USERS.put(
    `audio:${sessionId}:${clipId}`,
    JSON.stringify({ audioBase64, savedAt: Date.now() }),
    { expirationTtl: KV_TTL }
  );
  return jsonResponse({ success: true });
}

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */
async function handleApiRequest(request, env, url) {
  const method = request.method;
  const pathname = url.pathname;

  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });

  if (pathname === '/api/join' && method === 'POST') return handleJoin(request, env);
  if (pathname === '/api/participants' && method === 'GET') return handleParticipants(env, url);
  if (pathname === '/api/gemini-session' && method === 'POST') return handleGeminiSession(request, env);
  if (pathname === '/api/audio' && method === 'GET') return handleAudioGet(env, url);
  if (pathname === '/api/audio' && method === 'POST') return handleAudioPost(request, env);
  if (pathname === '/api/health') return jsonResponse({ ok: true });

  return errorResponse('Not found', 404);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApiRequest(request, env, url);
      } catch (err) {
        console.error('Unhandled API error:', err);
        return errorResponse('Internal server error', 500);
      }
    }
    return env.ASSETS.fetch(request);
  },
};
