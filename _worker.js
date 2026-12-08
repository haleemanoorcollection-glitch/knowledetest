/**
 * _worker.js — Cloudflare Pages Functions / Workers
 * Environment: GEMINI_API_KEY (secret), LIVE_USERS (KV binding), ASSETS (auto)
 *
 * API Endpoints:
 *   POST /api/join           → {memberName, uplineName} → saves to KV (TTL 3600s)
 *   GET  /api/participants   → returns all active participants
 *   POST /api/gemini-live    → returns ephemeral token + WS URL (voice-only, Aoede)
 *   POST /api/gemini-tts     → fallback: returns base64 PCM audio for one text (generateContent)
 *
 * All other routes → served from static assets.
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

// Native TTS model used for fallback audio (no WebSocket needed)
const GEMINI_TTS_MODEL = 'gemini-2.5-flash-preview-tts';
const GEMINI_TTS_URL =
  `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_TTS_MODEL}:generateContent`;

// Default Gemini Live model + voice
const DEFAULT_LIVE_MODEL = 'models/gemini-2.5-flash-native-audio-preview-12-2025';
const DEFAULT_VOICE = 'Aoede';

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
// POST /api/gemini-live — ephemeral token, voice locked to Aoede, AUDIO only
// ---------------------------------------------------------------------------
async function handleGeminiLive(request, env) {
  let body = {};
  try {
    body = await request.json();
  } catch {
    // allow empty body
  }

  const model = String(body.model || DEFAULT_LIVE_MODEL).trim();
  const voice = String(body.voice || DEFAULT_VOICE).trim();
  const systemInstruction =
    String(
      body.systemInstruction ||
        'You are a bilingual Urdu/English teacher. Speak clearly and warmly. ' +
        'Read the exact text you are given, verbatim. Do NOT ask follow-up questions.'
    ).trim();

  const tokenConfig = {
    uses: 1,
    expireTime: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    newSessionExpireTime: new Date(Date.now() + 1 * 60 * 1000).toISOString(),
    liveConnectConstraints: {
      model,
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: voice },
          },
        },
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
  if (!tokenName) return errorResponse('Invalid token response from Gemini', 502);

  return jsonResponse({
    success: true,
    wsUrl: `${GEMINI_LIVE_WS_URL}?access_token=${encodeURIComponent(tokenName)}`,
    token: tokenName,
    model,
    voice,
    expiresIn: 1800,
    note: 'Send text via realtimeInput.text only. Audio input is not supported.',
  });
}

// ---------------------------------------------------------------------------
// POST /api/gemini-tts — fallback audio via generateContent (single-shot)
// Body: { text, voice? }
// Returns: { audio: base64 PCM(24kHz int16 LE), mimeType }
// ---------------------------------------------------------------------------
async function handleGeminiTTS(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return errorResponse('Invalid JSON body');
  }

  const text = String(body.text || '').trim();
  const voice = String(body.voice || DEFAULT_VOICE).trim();
  if (!text) return errorResponse('text is required');

  const payload = {
    contents: [{ parts: [{ text }] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: voice },
        },
      },
    },
  };

  const res = await fetch(`${GEMINI_TTS_URL}?key=${env.GEMINI_API_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error('TTS failed:', res.status, errText);
    return errorResponse('TTS generation failed', 502);
  }

  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const audioPart = parts.find((p) => p.inlineData && p.inlineData.data);
  if (!audioPart) return errorResponse('No audio returned', 502);

  return jsonResponse({
    success: true,
    audio: audioPart.inlineData.data, // base64 PCM int16 LE @ 24kHz
    mimeType: audioPart.inlineData.mimeType || 'audio/L16;rate=24000',
    sampleRate: 24000,
    voice,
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

  if (pathname === '/api/join' && method === 'POST') return handleJoin(request, env);
  if (pathname === '/api/participants' && method === 'GET') return handleParticipants(env);
  if (pathname === '/api/gemini-live' && method === 'POST') return handleGeminiLive(request, env);
  if (pathname === '/api/gemini-tts' && method === 'POST') return handleGeminiTTS(request, env);
  if (pathname === '/api/health') return jsonResponse({ ok: true });

  return errorResponse('Not found', 404);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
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
