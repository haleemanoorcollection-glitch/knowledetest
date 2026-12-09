/**
 * _worker.js — Cloudflare Pages Functions / Workers
 * Environment: GEMINI_API_KEY (secret), LIVE_USERS (KV binding), ASSETS (auto)
 *
 * API Endpoints:
 *   POST /api/join              → {memberName, uplineName, sessionId} → KV (TTL 3600s)
 *   GET  /api/participants      → ?sessionId=YYYY-MM-DD_HHMM → filtered list
 *   POST /api/gemini-session    → verifies participant, returns { apiKey, model }
 *
 * All other routes → served from static assets.
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};

const LIVE_MODEL = 'models/gemini-4-live';
const LIVE_VOICE = 'Fola';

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
/* POST /api/join                                                      */
/* Body: { memberName, uplineName, sessionId }                         */
/* ------------------------------------------------------------------ */
async function handleJoin(request, env) {
  let body;
  try { body = await request.json(); }
  catch { return errorResponse('Invalid JSON body'); }

  const memberName = String(body.memberName || '').trim();
  const uplineName = String(body.uplineName || '').trim();
  const sessionId  = String(body.sessionId || '').trim();

  if (!memberName || !uplineName) {
    return errorResponse('memberName and uplineName are required');
  }
  if (!sessionId) {
    return errorResponse('sessionId is required');
  }

  const kvKey = `${sessionId}:participant:${memberName}`;
  const record = JSON.stringify({
    memberName,
    uplineName,
    sessionId,
    joinedAt: new Date().toISOString(),
  });
  await env.LIVE_USERS.put(kvKey, record, { expirationTtl: 3600 });

  const participants = await listParticipants(env, sessionId);
  return jsonResponse({ success: true, participants });
}

/* ------------------------------------------------------------------ */
/* GET /api/participants?sessionId=...                                 */
/* ------------------------------------------------------------------ */
async function handleParticipants(request, env, url) {
  const sessionId = String(url.searchParams.get('sessionId') || '').trim();
  if (!sessionId) return errorResponse('sessionId query param is required');

  const participants = await listParticipants(env, sessionId);
  return jsonResponse({ success: true, participants });
}

async function listParticipants(env, sessionId) {
  const prefix = `${sessionId}:participant:`;
  const listed = await env.LIVE_USERS.list({ prefix });
  const keys = listed.keys || [];
  const records = await Promise.all(keys.map(async (k) => {
    const raw = await env.LIVE_USERS.get(k.name);
    if (!raw) return null;
    try {
      const obj = JSON.parse(raw);
      return { memberName: obj.memberName, uplineName: obj.uplineName };
    } catch { return null; }
  }));
  return records.filter(r => r !== null);
}

/* ------------------------------------------------------------------ */
/* POST /api/gemini-session                                            */
/* Body: { memberName, sessionId }                                     */
/* Verifies the user is an active participant of THIS session.         */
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
/* Router                                                              */
/* ------------------------------------------------------------------ */
async function handleApiRequest(request, env, url) {
  const method = request.method;
  const pathname = url.pathname;

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (pathname === '/api/join' && method === 'POST') return handleJoin(request, env);
  if (pathname === '/api/participants' && method === 'GET') return handleParticipants(request, env, url);
  if (pathname === '/api/gemini-session' && method === 'POST') return handleGeminiSession(request, env);
  if (pathname === '/api/health') return jsonResponse({ ok: true });

  return errorResponse('Not found', 404);
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */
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
