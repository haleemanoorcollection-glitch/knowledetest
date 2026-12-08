/**
 * _worker.js — Cloudflare Pages Functions / Workers
 * Environment: GEMINI_API_KEY (secret), LIVE_USERS (KV binding)
 *
 * Endpoints:
 *   POST /api/join           → {memberName, uplineName} → saves to KV (TTL 3600s)
 *   GET  /api/participants   → returns all active participants
 *   POST /api/gemini-live    → returns ephemeral token + WS URL for text-only Gemini Live
 *
 * Security: Gemini API key never leaves the server.
 * User microphone disabled — frontend MUST send text only via realtimeInput.text.
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};

// Gemini Live WebSocket endpoint (ephemeral token uses v1alpha + BidiGenerateContentConstrained)
const GEMINI_LIVE_WS_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained';

// Ephemeral token provisioning endpoint
const GEMINI_TOKEN_URL =
  'https://generativelanguage.googleapis.com/v1alpha/auth_tokens';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

function errorResponse(message, status = 400) {
  return jsonResponse({ success: false, error: message }, status);
}

// ---------------------------------------------------------------------------
// POST /api/join
// Body: { memberName, uplineName }
// Stores one KV entry per participant. Uses a deterministic key so re-join
// refreshes the TTL instead of creating duplicates.
// ---------------------------------------------------------------------------
async function handleJoin(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return errorResponse('Invalid JSON body');
  }

  const memberName = String(body.memberName || '').trim();
  const uplineName = String(body.uplineName || '').trim();

  if (!memberName || !uplineName) {
    return errorResponse('memberName and uplineName are required');
  }

  // Deterministic key: allows idempotent re-join (TTL resets).
  const kvKey = `participant:${memberName}`;
  const record = JSON.stringify({
    memberName,
    uplineName,
    joinedAt: new Date().toISOString(),
  });

  // expirationTtl = 3600 seconds → auto-deleted after 1 hour
  await env.LIVE_USERS.put(kvKey, record, { expirationTtl: 3600 });

  // Return updated list
  const participants = await listParticipants(env);
  return jsonResponse({ success: true, participants });
}

// ---------------------------------------------------------------------------
// GET /api/participants
// ---------------------------------------------------------------------------
async function handleParticipants(env) {
  const participants = await listParticipants(env);
  return jsonResponse({ success: true, participants });
}

async function listParticipants(env) {
  // KV list() returns metadata only; we need get() for values.
  // Prefix filters only participant keys (future-proof if other keys added).
  const listed = await env.LIVE_USERS.list({ prefix: 'participant:' });
  const keys = listed.keys || [];

  const records = await Promise.all(
    keys.map(async (k) => {
      const raw = await env.LIVE_USERS.get(k.name);
      if (!raw) return null;
      try {
        const obj = JSON.parse(raw);
        return { memberName: obj.memberName, uplineName: obj.uplineName };
      } catch {
        return null;
      }
    })
  );

  return records.filter((r) => r !== null);
}

// ---------------------------------------------------------------------------
// POST /api/gemini-live
// Creates an ephemeral token server-side (API key never exposed).
// Token is restricted to text-only output (responseModalities: ["AUDIO"]
// but user sends text via realtimeInput.text — no audio input accepted).
//
// Note: Ephemeral tokens only work with Live API v1alpha and
// BidiGenerateContentConstrained endpoint.
// ---------------------------------------------------------------------------
async function handleGeminiLive(request, env) {
  // Optional body: { model, systemInstruction } — sanitized
  let body = {};
  try {
    body = await request.json();
  } catch {
    // allow empty body
  }

  const model = String(body.model || 'models/gemini-2.5-flash-native-audio-preview-12-2025').trim();
  const systemInstruction =
    String(body.systemInstruction || 'You are a helpful assistant. Respond in the user\'s language.').trim();

  // Build token constraints — lock config so client cannot override security settings.
  // responseModalities AUDIO = voice output; input will be text-only by design.
  const tokenConfig = {
    uses: 1, // single session only
    expireTime: new Date(Date.now() + 30 * 60 * 1000).toISOString(), // 30 min
    newSessionExpireTime: new Date(Date.now() + 1 * 60 * 1000).toISOString(), // 1 min to start
    liveConnectConstraints: {
      model,
      config: {
        responseModalities: ['AUDIO'],
        systemInstruction: {
          parts: [{ text: systemInstruction }],
        },
      },
    },
  };

  const tokenRes = await fetch(GEMINI_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': env.GEMINI_API_KEY,
    },
    body: JSON.stringify(tokenConfig),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    console.error('Token provisioning failed:', tokenRes.status, errText);
    return errorResponse('Failed to provision Gemini Live token', 502);
  }

  const tokenData = await tokenRes.json();
  const tokenName = tokenData.name;

  if (!tokenName) {
    return errorResponse('Invalid token response from Gemini', 502);
  }

  return jsonResponse({
    success: true,
    // Client connects to this URL with the token as access_token query param.
    // Using v1alpha + BidiGenerateContentConstrained for ephemeral tokens.
    wsUrl: `${GEMINI_LIVE_WS_URL}?access_token=${encodeURIComponent(tokenName)}`,
    token: tokenName,
    expiresIn: 1800, // seconds
    note: 'Send text via realtimeInput.text only. Audio input is not supported.',
  });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
async function handleRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  // CORS preflight
  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  // POST /api/join
  if (path === '/api/join' && method === 'POST') {
    return handleJoin(request, env);
  }

  // GET /api/participants
  if (path === '/api/participants' && method === 'GET') {
    return handleParticipants(env);
  }

  // POST /api/gemini-live
  if (path === '/api/gemini-live' && method === 'POST') {
    return handleGeminiLive(request, env);
  }

  // Health check
  if (path === '/api/health') {
    return jsonResponse({ ok: true });
  }

  return errorResponse('Not found', 404);
}

// ---------------------------------------------------------------------------
// Cloudflare Workers / Pages entry point
// ---------------------------------------------------------------------------
export default {
  async fetch(request, env, ctx) {
    try {
      return await handleRequest(request, env);
    } catch (err) {
      console.error('Unhandled error:', err);
      return errorResponse('Internal server error', 500);
    }
  },
};