// Study App payment server (Cloudflare Worker, Paystack).
// Secrets: PAYSTACK_SECRET, FIREBASE_KEY, WEB_API_KEY, GEMINI_API_KEY (enables /ai)
// Optional vars: AI_FREE_DAILY, AI_PREMIUM_DAILY, AI_PER_MINUTE, AI_MAX_CHARS
const SITE = "https://utahf23.github.io/Studyapp/";
const DB = "ai-studio-studyapp-06558c54-d610-4a91-9639-b1f8e1ca57ef";
const PLANS = { // id: [name, days, naira] - must match PLAN_SUB in index.html
  "daily-1": ["1 Day", 1, 300], "daily-3": ["3 Days", 3, 600], "weekly-1": ["1 Week", 7, 1000],
  "monthly-1": ["1 Month", 30, 1500], "monthly-3": ["3 Months", 90, 3500],
  "semester-4": ["1 Semester (4 months)", 120, 4500], "yearly-12": ["12 Months", 365, 9000]
};
const cors = {
  "Access-Control-Allow-Origin": "https://utahf23.github.io",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
};
const reply = (d, status = 200) => Response.json(d, { status, headers: cors });
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const enc = o => b64(new TextEncoder().encode(JSON.stringify(o)));
const OWNER = "utahf23@gmail.com", MODEL = "gemini-3.5-flash-lite";
// Burst limit per isolate (best effort). The daily AI cap in Firestore is the authoritative one.
const hits = new Map();
const tooFast = (key, max) => {
  const now = Date.now(), list = (hits.get(key) || []).filter(t => now - t < 6e4);
  list.push(now); hits.set(key, list);
  if (hits.size > 5000) hits.delete(hits.keys().next().value);
  return list.length > max;
};

async function googleToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const body = enc({ alg: "RS256", typ: "JWT" }) + "." + enc({
    iss: sa.client_email, scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600
  });
  const der = Uint8Array.from(atob(sa.private_key.replace(/-----[^-]+-----|\s/g, "")), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(body));
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: body + "." + b64(sig) })
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("Firebase key rejected");
  return j.access_token;
}

const paystack = (env, path, opts = {}) => fetch("https://api.paystack.co/transaction/" + path, {
  signal: AbortSignal.timeout(15000), ...opts, headers: { Authorization: "Bearer " + env.PAYSTACK_SECRET.trim(), "Content-Type": "application/json" }
});

async function store(env, uid) {
  const sa = JSON.parse(env.FIREBASE_KEY);
  const url = `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/${DB}/documents/premium/${uid}`;
  const headers = { Authorization: "Bearer " + await googleToken(sa) };
  const res = await fetch(url, { headers });
  if (!res.ok && res.status !== 404) throw new Error("Database error " + res.status);
  const doc = res.ok ? await res.json() : null;
  const f = doc?.fields || {};
  const list = x => (x?.arrayValue?.values || []).map(v => v.stringValue);
  const data = {
    until: Date.parse(f.premiumUntil?.timestampValue || "") || 0,
    plan: f.plan?.stringValue || "", price: Number(f.price?.integerValue || 0),
    refs: list(f.refs), pending: list(f.pending)
  };
  const save = async d => {
    const arr = a => ({ arrayValue: { values: a.map(s => ({ stringValue: s })) } });
    const cond = doc ? "currentDocument.updateTime=" + encodeURIComponent(doc.updateTime) : "currentDocument.exists=false";
    const r = await fetch(url + "?" + cond, { method: "PATCH", headers, body: JSON.stringify({ fields: {
      premiumUntil: { timestampValue: new Date(d.until).toISOString() },
      plan: { stringValue: d.plan }, price: { integerValue: String(d.price) },
      refs: arr(d.refs), pending: arr(d.pending)
    } }) });
    if (!r.ok) throw new Error("Could not save. Try again.");
  };
  return { data, save };
}

// Adds any successful, unused payments to the user's plan.
async function credit(env, uid, extra) {
  const { data, save } = await store(env, uid);
  let changed = false;
  for (const ref of new Set([...data.pending, ...(extra ? [extra] : [])])) {
    const { data: t } = await paystack(env, "verify/" + encodeURIComponent(ref)).then(r => r.json());
    const p = PLANS[t?.metadata?.plan];
    if (t?.status !== "success" || !p || t.metadata.uid !== uid || t.currency !== "NGN" || t.amount < p[2] * 100) continue;
    data.pending = data.pending.filter(x => x !== ref);
    changed = true;
    if (data.refs.includes(ref)) continue;
    data.until = Math.max(Date.parse(t.paid_at) || Date.now(), data.until) + p[1] * 864e5;
    data.plan = p[0]; data.price = p[2];
    data.refs = [...data.refs, ref].slice(-50);
  }
  if (changed) await save(data);
  return data;
}

async function webhook(req, env) {
  const raw = await req.text();
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.PAYSTACK_SECRET.trim()),
    { name: "HMAC", hash: "SHA-512" }, false, ["verify"]);
  const sig = req.headers.get("x-paystack-signature") || "";
  const bytes = Uint8Array.from(sig.match(/../g) || [], h => parseInt(h, 16));
  if (!await crypto.subtle.verify("HMAC", key, bytes, new TextEncoder().encode(raw))) return reply({ error: "Bad signature" }, 401);
  const e = JSON.parse(raw), uid = e.data?.metadata?.uid;
  if (e.event === "charge.success" && /^[A-Za-z0-9_-]{1,128}$/.test(uid || "")) await credit(env, uid, e.data.reference);
  return reply({ ok: true });
}

// Atomic daily counters in usage/{uid}_{day}; clients are denied by firestore.rules.
async function count(env, uid, requests, tokens = 0) {
  const sa = JSON.parse(env.FIREBASE_KEY), root = `projects/${sa.project_id}/databases/${DB}/documents`;
  const inc = (fieldPath, n) => ({ fieldPath, increment: { integerValue: String(n) } });
  const r = await fetch(`https://firestore.googleapis.com/v1/${root}:commit`, {
    method: "POST", headers: { Authorization: "Bearer " + await googleToken(sa) },
    body: JSON.stringify({ writes: [{ transform: {
      document: `${root}/usage/${uid}_${new Date().toISOString().slice(0, 10)}`,
      fieldTransforms: [inc("requests", requests), inc("tokens", tokens)]
    } }] })
  });
  if (!r.ok) throw new Error("Usage store error " + r.status);
  return Number((await r.json()).writeResults[0].transformResults[0].integerValue);
}

function cleanContents(c, maxChars) {
  if (!Array.isArray(c) || !c.length || c.length > 60) return null;
  let chars = 0, images = 0;
  const out = [];
  for (const m of c) {
    if (!Array.isArray(m?.parts)) return null;
    const parts = [];
    for (const p of m.parts) {
      const d = p?.inlineData;
      if (typeof p?.text === "string") { chars += p.text.length; parts.push({ text: p.text }); }
      else if (/^image\/(jpeg|png|webp|gif)$/.test(d?.mimeType) && typeof d.data === "string" && d.data.length <= 8e6 && ++images <= 5)
        parts.push({ inlineData: { mimeType: d.mimeType, data: d.data } });
      else return null;
    }
    out.push({ role: m.role === "model" ? "model" : "user", parts });
  }
  return chars && chars <= maxChars ? out : null;
}

async function ai(req, env, ctx, user) {
  if (!env.GEMINI_API_KEY) return reply({ code: "ai_off" }, 503);
  const uid = user.localId, busy = { code: "rate_limited", error: "Too many requests. Wait a moment and try again." };
  if (tooFast("ai:" + uid, +env.AI_PER_MINUTE || 20)) return reply(busy, 429);
  if (+req.headers.get("Content-Length") > 42e6) return reply({ error: "Request too large." }, 413);
  const body = await req.json().catch(() => null);
  const contents = cleanContents(body?.contents, +env.AI_MAX_CHARS || 600000);
  if (!contents) return reply({ error: "Invalid or oversized request." }, 400);
  const owner = user.emailVerified && user.email?.toLowerCase() === OWNER;
  const premium = owner || (await store(env, uid)).data.until > Date.now();
  const cap = premium ? +env.AI_PREMIUM_DAILY || 500 : +env.AI_FREE_DAILY || 60;
  if (await count(env, uid, 1) > cap) return reply({ ...busy, error: "Daily AI limit reached. It resets at 1:00 am." }, 429);
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:streamGenerateContent?alt=sse`, {
    method: "POST", signal: AbortSignal.timeout(90000),
    headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY.trim() },
    body: JSON.stringify({ contents, ...(body.json && { generationConfig: { responseMimeType: "application/json" } }) })
  }).catch(() => null);
  if (!r?.ok) {
    await count(env, uid, -1);
    return reply(r?.status === 429 ? busy : { error: "AI request failed. Try again." }, r?.status === 429 ? 429 : 502);
  }
  const [out, meter] = r.body.tee();
  ctx.waitUntil(new Response(meter).text().then(t => {
    const n = [...t.matchAll(/"totalTokenCount":\s*(\d+)/g)].pop();
    return n && count(env, uid, 0, +n[1]);
  }).catch(() => {}));
  return new Response(out, { headers: { ...cors, "Content-Type": "text/event-stream" } });
}

export default {
  async fetch(req, env, ctx) {
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    const path = new URL(req.url).pathname;
    try {
      if (path === "/paystack/webhook" && req.method === "POST") return await webhook(req, env);
      if (tooFast("ip:" + req.headers.get("CF-Connecting-IP"), 120)) return reply({ error: "Too many requests." }, 429);
      const idToken = (req.headers.get("Authorization") || "").slice(7);
      if (!idToken) return reply({ error: "Please log in again." }, 401);
      const who = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + env.WEB_API_KEY.trim(), {
        method: "POST", body: JSON.stringify({ idToken })
      }).then(r => r.json());
      const user = who.users?.[0];
      if (!user) return reply({ error: "Please log in again." }, 401);
      const uid = user.localId;
      if (path === "/ai" && req.method === "POST") return await ai(req, env, ctx, user);
      if (tooFast(path + uid, path === "/paystack/create" ? 5 : 30)) return reply({ error: "Too many requests. Wait a minute." }, 429);

      if (path === "/paystack/create" && req.method === "POST") {
        const { plan } = await req.json();
        const p = PLANS[plan];
        if (!p) return reply({ error: "Unknown plan" }, 400);
        const reference = "sa-" + crypto.randomUUID();
        const { data, save } = await store(env, uid);
        await save({ ...data, pending: [...data.pending, reference].slice(-20) });
        const r = await paystack(env, "initialize", { method: "POST", body: JSON.stringify({
          email: user.email, amount: p[2] * 100, reference,
          callback_url: SITE + "?pay=" + reference, metadata: { plan, uid }
        }) }).then(r => r.json());
        if (!r.data?.authorization_url) return reply({ error: "Paystack: " + (r.message || "could not start payment") }, 502);
        return reply({ url: r.data.authorization_url });
      }

      if (path === "/entitlement") {
        const data = await credit(env, uid);
        return reply({ until: data.until, plan: data.plan, price: data.price, refs: data.refs });
      }
      return reply({ error: "Not found" }, 404);
    } catch (e) {
      console.error(e.message);
      return reply({ error: "Payment server error. Try again." }, 500);
    }
  }
};
