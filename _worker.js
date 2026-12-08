/**
 * _worker.js — Cloudflare Pages Functions / Workers
 * Environment: GEMINI_API_KEY (secret), LIVE_USERS (KV binding), ASSETS (auto)
 *
 * API Endpoints:
 *   POST /api/join           → {memberName, uplineName} → saves to KV (TTL 3600s)
 *   GET  /api/participants   → returns all active participants
 *   POST /api/gemini-live    → returns ephemeral token + WS URL for text-only Gemini Live
 *
 * All other routes → served from static assets (index.html, style.css, app.js)
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};

const GEMINI_LIVE_WS_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained';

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

// ---------------------------------------------------------------------------
// GET /api/participants
// ---------------------------------------------------------------------------
async function handleParticipants(env) {
  const participants = await listParticipants(env);
  return jsonResponse({ success: true, participants });
}

async function listParticipants(env) {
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
// ---------------------------------------------------------------------------
async function handleGeminiLive(request, env) {
  let body = {};
  try {
    body = await request.json();
  } catch {
    // allow empty body
  }

  const model = String(body.model || 'models/gemini-2.5-flash-native-audio-preview-12-2025').trim();
  const systemInstruction =
    String(body.systemInstruction || "You are a helpful assistant. Respond in the user's language.").trim();

  const tokenConfig = {
    uses: 1,
    expireTime: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    newSessionExpireTime: new Date(Date.now() + 1 * 60 * 1000).toISOString(),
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
    wsUrl: `${GEMINI_LIVE_WS_URL}?access_token=${encodeURIComponent(tokenName)}`,
    token: tokenName,
    expiresIn: 1800,
    note: 'Send text via realtimeInput.text only. Audio input is not supported.',
  });
}

// ---------------------------------------------------------------------------
// Router — only handles /api/* routes
// ---------------------------------------------------------------------------
async function handleApiRequest(request, env, pathname) {
  const method = request.method;

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (pathname === '/api/join' && method === 'POST') {
    return handleJoin(request, env);
  }
  if (pathname === '/api/participants' && method === 'GET') {
    return handleParticipants(env);
  }
  if (pathname === '/api/gemini-live' && method === 'POST') {
    return handleGeminiLive(request, env);
  }
  if (pathname === '/api/health') {
    return jsonResponse({ ok: true });
  }

  return errorResponse('Not found', 404);
}

// ---------------------------------------------------------------------------
// Cloudflare Pages / Workers entry point
// ---------------------------------------------------------------------------
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // API routes → handled by worker
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApiRequest(request, env, url.pathname);
      } catch (err) {
        console.error('Unhandled API error:', err);
        return errorResponse('Internal server error', 500);
      }
    }

    // Everything else → static assets (index.html, style.css, app.js, etc.)
    return env.ASSETS.fetch(request);
  },
};
