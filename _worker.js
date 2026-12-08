/**
 * _worker.js — Cloudflare Pages Functions / Workers
 * Environment: GEMINI_API_KEY (secret), LIVE_USERS (KV binding), ASSETS (auto)
 *
 * API Endpoints:
 *   POST /api/join              → {memberName, uplineName} → saves to KV (TTL 3600s)
 *   GET  /api/participants      → returns all active participants
 *   POST /api/gemini-session    → verifies participant, returns { apiKey, model, models }
 *
 * All other routes → served from static assets.
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};

// Preferred model first; the client will try each in order if setup fails.
const LIVE_MODELS = [
  'models/gemini-2.5-flash-native-audio-preview-12-2025',
  'models/gemini-2.5-flash-preview-native-audio-dialog',
  'models/gemini-2.0-flash-live-001',
];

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
/* ------------------------------------------------------------------ */
async function handleJoin(request, env) {
  let body;
  try { body = await request.json(); }
  catch { return errorResponse('Invalid JSON body'); }

  const memberName = String(body.memberName || '').trim();
  const uplineName = String(body.uplineName || '').trim();
  if (!memberName || !uplineName) {
    return errorResponse('memberName and uplineName are required');
  }

  const kvKey = `participant:${memberName}`;
  const record = JSON.stringify({
    memberName,
    uplineName,
    joinedAt: new Date().toISOString(),
  });
  await env.LIVE_USERS.put(kvKey, record, { expirationTtl: 3600 });

  const participants = await listParticipants(env);
  return jsonResponse({ success: true, participants });
}

/* ------------------------------------------------------------------ */
/* GET /api/participants                                               */
/* ------------------------------------------------------------------ */
async function handleParticipants(env) {
  const participants = await listParticipants(env);
  return jsonResponse({ success: true, participants });
}

async function listParticipants(env) {
  const listed = await env.LIVE_USERS.list({ prefix: 'participant:' });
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
/* Body: { memberName }                                                */
/* Verifies the user is an active participant, then returns API key.   */
/* ------------------------------------------------------------------ */
async function handleGeminiSession(request, env) {
  let body;
  try { body = await request.json(); }
  catch { return errorResponse('Invalid JSON body'); }

  const memberName = String(body.memberName || '').trim();
  if (!memberName) return errorResponse('memberName is required', 401);

  const kvKey = `participant:${memberName}`;
  const raw = await env.LIVE_USERS.get(kvKey);
  if (!raw) return errorResponse('Not an active participant', 403);

  if (!env.GEMINI_API_KEY) {
    return errorResponse('Server misconfigured (missing API key)', 500);
  }

  return jsonResponse({
    success: true,
    apiKey: env.GEMINI_API_KEY,
    model: LIVE_MODELS[0],
    models: LIVE_MODELS,
    voice: 'Aoede',
    systemInstruction:
      'You are a female teacher conducting a test. Read ONLY the exact text sent ' +
      'to you aloud immediately in a natural Urdu/English voice. Never add extra ' +
      'words or change your voice.',
  });
}

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */
async function handleApiRequest(request, env, pathname) {
  const method = request.method;

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (pathname === '/api/join' && method === 'POST') return handleJoin(request, env);
  if (pathname === '/api/participants' && method === 'GET') return handleParticipants(env);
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
        return await handleApiRequest(request, env, url.pathname);
      } catch (err) {
        console.error('Unhandled API error:', err);
        return errorResponse('Internal server error', 500);
      }
    }
    return env.ASSETS.fetch(request);
  },
};
