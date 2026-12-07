/**
 * Cloudflare Worker — Web Push Bildirim Servisi (RFC 8292 VAPID + RFC 8291 aes128gcm)
 * Harici paket / npm gerektirmez; doğrudan Cloudflare Dashboard editörüne yapıştırılıp deploy edilir.
 *
 * Gerekli KV Binding:
 *   SUBSCRIPTIONS -> Bir KV Namespace bağlayın
 *
 * Gerekli Ortam Değişkenleri (Variables and Secrets):
 *   ALLOWED_ORIGIN    -> https://kerem-apk.github.io
 *   VAPID_PUBLIC_KEY  -> Yönetim panelinden üretilen VAPID Public Key
 *   VAPID_PRIVATE_JWK -> Yönetim panelinden üretilen VAPID Private JWK (Secret olarak ekleyin)
 *   ADMIN_SECRET      -> Yönetim panelinden üretilen Admin Secret (Secret olarak ekleyin)
 */

const SUBS_KV_KEY = "all_subs";
const encoder = new TextEncoder();

export default {
  async fetch(request, env) {
    const corsHeaders = buildCorsHeaders(request, env);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    try {
      if (request.method === "GET" && (path === "/" || path === "/health")) {
        return jsonResponse(
          {
            ok: true,
            configured: Boolean(env.SUBSCRIPTIONS && env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_JWK && env.ADMIN_SECRET),
            hasKv: Boolean(env.SUBSCRIPTIONS),
            hasVapid: Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_JWK),
            hasSecret: Boolean(env.ADMIN_SECRET),
            allowedOrigin: env.ALLOWED_ORIGIN || "",
          },
          200,
          corsHeaders
        );
      }

      if (!env.SUBSCRIPTIONS) {
        return jsonResponse(
          { error: "SUBSCRIPTIONS KV bağlantısı eksik. Worker Settings > Bindings kısmından ekleyin." },
          500,
          corsHeaders
        );
      }

      if (request.method === "POST" && path === "/subscribe") {
        return await handleSubscribe(request, env, corsHeaders);
      }

      if (request.method === "POST" && path === "/status") {
        return await handleStatus(request, env, corsHeaders);
      }

      if (request.method === "GET" && path === "/stats") {
        if (!isAdminAuthorized(request, env)) {
          return jsonResponse({ error: "Yetkisiz istek." }, 401, corsHeaders);
        }
        return await handleStats(env, corsHeaders);
      }

      if (request.method === "POST" && path === "/send") {
        if (!isAdminAuthorized(request, env)) {
          return jsonResponse({ error: "Yetkisiz istek." }, 401, corsHeaders);
        }
        return await handleSend(request, env, corsHeaders);
      }

      return jsonResponse({ error: "Bulunamadı." }, 404, corsHeaders);
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : "Beklenmeyen sunucu hatası." },
        500,
        corsHeaders
      );
    }
  },
};

function buildCorsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGIN || "").trim().replace(/\/+$/, "");
  let allowOrigin = allowed || "*";

  if (origin) {
    const cleanOrigin = origin.replace(/\/+$/, "");
    const isLocalhost = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(cleanOrigin);
    if (!allowed || cleanOrigin.toLowerCase() === allowed.toLowerCase() || isLocalhost) {
      allowOrigin = cleanOrigin;
    }
  }

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin",
  };
}

function jsonResponse(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

function timingSafeEqual(a, b) {
  const bytesA = encoder.encode(String(a || ""));
  const bytesB = encoder.encode(String(b || ""));
  if (bytesA.length !== bytesB.length || bytesA.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

function isAdminAuthorized(request, env) {
  const secret = (env.ADMIN_SECRET || "").trim();
  if (!secret) return false;
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return false;
  return timingSafeEqual(auth.slice(7).trim(), secret);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function loadAllSubs(env) {
  const raw = await env.SUBSCRIPTIONS.get(SUBS_KV_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function saveAllSubs(env, subsMap) {
  await env.SUBSCRIPTIONS.put(SUBS_KV_KEY, JSON.stringify(subsMap));
}

function sanitizeAppsList(apps) {
  if (!Array.isArray(apps)) return [];
  const seen = new Set();
  const out = [];
  for (const item of apps) {
    const id = String(item || "").trim();
    if (!id || id.length > 80 || !/^[A-Za-z0-9_-]+$/.test(id)) continue;
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
    if (out.length >= 60) break;
  }
  return out;
}

async function handleSubscribe(request, env, corsHeaders) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Geçersiz JSON." }, 400, corsHeaders);
  }

  const sub = body && body.subscription;
  if (
    !sub ||
    typeof sub.endpoint !== "string" ||
    !sub.endpoint.startsWith("https://") ||
    !sub.keys ||
    typeof sub.keys.p256dh !== "string" ||
    typeof sub.keys.auth !== "string"
  ) {
    return jsonResponse({ error: "Geçersiz PushSubscription verisi." }, 400, corsHeaders);
  }

  const apps = sanitizeAppsList(body.apps);
  const key = (await sha256Hex(sub.endpoint)).slice(0, 32);
  const allSubs = await loadAllSubs(env);

  if (apps.length === 0) {
    delete allSubs[key];
  } else {
    allSubs[key] = {
      subscription: {
        endpoint: sub.endpoint,
        keys: {
          p256dh: sub.keys.p256dh,
          auth: sub.keys.auth,
        },
      },
      apps,
      updatedAt: new Date().toISOString(),
    };
  }

  await saveAllSubs(env, allSubs);
  return jsonResponse({ ok: true, apps }, 200, corsHeaders);
}

async function handleStatus(request, env, corsHeaders) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Geçersiz JSON." }, 400, corsHeaders);
  }

  const endpoint = body && typeof body.endpoint === "string" ? body.endpoint : "";
  if (!endpoint.startsWith("https://")) {
    return jsonResponse({ ok: true, apps: [] }, 200, corsHeaders);
  }

  const key = (await sha256Hex(endpoint)).slice(0, 32);
  const allSubs = await loadAllSubs(env);
  const record = allSubs[key];
  return jsonResponse({ ok: true, apps: record && Array.isArray(record.apps) ? record.apps : [] }, 200, corsHeaders);
}

async function handleStats(env, corsHeaders) {
  const allSubs = await loadAllSubs(env);
  const perApp = {};
  let totalSubscribers = 0;

  for (const record of Object.values(allSubs)) {
    if (!record || !Array.isArray(record.apps) || record.apps.length === 0) continue;
    totalSubscribers++;
    for (const appId of record.apps) {
      perApp[appId] = (perApp[appId] || 0) + 1;
    }
  }

  return jsonResponse({ ok: true, totalSubscribers, perApp }, 200, corsHeaders);
}

async function handleSend(request, env, corsHeaders) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_JWK) {
    return jsonResponse({ error: "VAPID anahtarları Worker ortam değişkenlerinde tanımlı değil." }, 500, corsHeaders);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Geçersiz JSON." }, 400, corsHeaders);
  }

  const appId = String(body.appId || "").trim();
  const appName = String(body.appName || "").trim();
  if (!appId || !appName) {
    return jsonResponse({ error: "appId ve appName zorunludur." }, 400, corsHeaders);
  }

  const buildType = String(body.buildType || "").trim().toLowerCase();
  const version = body.version ? String(body.version).trim() : "";
  const siteUrl = String(body.url || (env.ALLOWED_ORIGIN ? env.ALLOWED_ORIGIN.replace(/\/+$/, "") + "/" : "/")).trim();

  let suffix = "";
  if (buildType === "release" && version) {
    const vText = version.toLowerCase().startsWith("v") ? version : "v" + version;
    suffix = ` (${vText} Release)`;
  } else if (buildType === "debug") {
    suffix = " (Debug)";
  }

  const customBody = body.body ? String(body.body).trim() : "";
  const notificationPayload = JSON.stringify({
    title: appName,
    body: customBody || `${appName} uygulamasından yeni APK geldi!${suffix}`,
    url: siteUrl,
    appId,
    tag: `apk-update-${appId}`,
  });

  const vapidPrivateKey = await importVapidPrivateKey(env.VAPID_PRIVATE_JWK);
  const vapidPublicKey = env.VAPID_PUBLIC_KEY.trim();
  const vapidSubject = (env.VAPID_SUBJECT || "mailto:admin@kerem-apk.github.io").trim();

  const allSubs = await loadAllSubs(env);
  const targets = Object.entries(allSubs).filter(
    ([, rec]) => rec && Array.isArray(rec.apps) && rec.apps.includes(appId) && rec.subscription && rec.subscription.endpoint
  );

  let sent = 0;
  let failed = 0;
  let removed = 0;
  const errors = [];
  let dirty = false;

  const results = await Promise.all(
    targets.map(async ([subKey, rec]) => {
      try {
        const res = await sendWebPush(rec.subscription, notificationPayload, {
          publicKey: vapidPublicKey,
          privateKey: vapidPrivateKey,
          subject: vapidSubject,
        });
        return { subKey, status: res.status, text: res.ok ? "" : await res.text() };
      } catch (err) {
        return { subKey, status: 0, text: err instanceof Error ? err.message : String(err) };
      }
    })
  );

  for (const r of results) {
    if (r.status >= 200 && r.status < 300) {
      sent++;
    } else if (r.status === 404 || r.status === 410) {
      delete allSubs[r.subKey];
      removed++;
      dirty = true;
    } else {
      failed++;
      errors.push(`HTTP ${r.status}: ${r.text.slice(0, 140)}`);
    }
  }

  if (dirty) {
    await saveAllSubs(env, allSubs);
  }

  return jsonResponse(
    {
      ok: true,
      appId,
      matched: targets.length,
      sent,
      failed,
      removed,
      errors: errors.slice(0, 5),
    },
    200,
    corsHeaders
  );
}

/* ---------------- Web Push Crypto (RFC 8292 VAPID + RFC 8291 aes128gcm) ---------------- */

function base64UrlToBytes(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function concatBytes(...arrays) {
  const total = arrays.reduce((sum, arr) => sum + arr.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

async function importVapidPrivateKey(jwkString) {
  const jwk = typeof jwkString === "string" ? JSON.parse(jwkString) : jwkString;
  return await crypto.subtle.importKey(
    "jwk",
    {
      kty: jwk.kty || "EC",
      crv: jwk.crv || "P-256",
      x: jwk.x,
      y: jwk.y,
      d: jwk.d,
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
}

async function createVapidAuthHeader(endpoint, vapid) {
  const audience = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const headerB64 = bytesToBase64Url(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payloadB64 = bytesToBase64Url(encoder.encode(JSON.stringify({ aud: audience, exp, sub: vapid.subject })));
  const signingInput = encoder.encode(`${headerB64}.${payloadB64}`);

  const sigBuffer = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    vapid.privateKey,
    signingInput
  );
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuffer));
  return `vapid t=${headerB64}.${payloadB64}.${sigB64}, k=${vapid.publicKey}`;
}

async function encryptPayloadAes128Gcm(plaintextBytes, uaPublicBytes, authSecretBytes) {
  const asKeyPair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  );
  const asPublicBytes = new Uint8Array(await crypto.subtle.exportKey("raw", asKeyPair.publicKey));
  const salt = crypto.getRandomValues(new Uint8Array(16));

  const uaPublicKey = await crypto.subtle.importKey(
    "raw",
    uaPublicBytes,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaPublicKey }, asKeyPair.privateKey, 256)
  );

  // RFC 8291 Section 3.3: IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_pub || as_pub, 32)
  const ecdhHkdfKey = await crypto.subtle.importKey("raw", ecdhSecret, "HKDF", false, ["deriveBits"]);
  const keyInfo = concatBytes(encoder.encode("WebPush: info\0"), uaPublicBytes, asPublicBytes);
  const ikm = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: authSecretBytes, info: keyInfo },
      ecdhHkdfKey,
      256
    )
  );

  // RFC 8291 Section 3.4 & RFC 8188: CEK (16 bytes) and NONCE (12 bytes)
  const ikmHkdfKey = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const cekBytes = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt, info: encoder.encode("Content-Encoding: aes128gcm\0") },
      ikmHkdfKey,
      128
    )
  );
  const nonceBytes = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt, info: encoder.encode("Content-Encoding: nonce\0") },
      ikmHkdfKey,
      96
    )
  );

  // RFC 8188 final record delimiter byte 0x02
  const padded = concatBytes(plaintextBytes, new Uint8Array([2]));
  const cekKey = await crypto.subtle.importKey("raw", cekBytes, "AES-GCM", false, ["encrypt"]);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonceBytes, tagLength: 128 }, cekKey, padded)
  );

  // RFC 8188 header: salt (16) || rs (4, uint32 BE) || idlen (1 = 65) || as_public (65)
  const recordSize = Math.max(4096, padded.length + 17);
  const rsBytes = new Uint8Array(4);
  new DataView(rsBytes.buffer).setUint32(0, recordSize, false);

  return concatBytes(salt, rsBytes, new Uint8Array([asPublicBytes.length]), asPublicBytes, ciphertext);
}

async function sendWebPush(subscription, payloadString, vapid) {
  const uaPublicBytes = base64UrlToBytes(subscription.keys.p256dh);
  const authSecretBytes = base64UrlToBytes(subscription.keys.auth);
  const encryptedBody = await encryptPayloadAes128Gcm(
    encoder.encode(payloadString),
    uaPublicBytes,
    authSecretBytes
  );
  const authHeader = await createVapidAuthHeader(subscription.endpoint, vapid);

  return await fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      "Authorization": authHeader,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      "TTL": "86400",
      "Urgency": "high",
    },
    body: encryptedBody,
  });
}
