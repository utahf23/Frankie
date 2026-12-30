// Study App payment server (Cloudflare Worker, Paystack).
// Secrets: PAYSTACK_SECRET, FIREBASE_KEY, WEB_API_KEY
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
  ...opts, headers: { Authorization: "Bearer " + env.PAYSTACK_SECRET.trim(), "Content-Type": "application/json" }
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

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    const path = new URL(req.url).pathname;
    try {
      const idToken = (req.headers.get("Authorization") || "").slice(7);
      const who = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + env.WEB_API_KEY.trim(), {
        method: "POST", body: JSON.stringify({ idToken })
      }).then(r => r.json());
      const user = who.users?.[0];
      if (!user) return reply({ error: "Please log in again." }, 401);
      const uid = user.localId;

      if (path === "/paystack/create" && req.method === "POST") {
        const { plan } = await req.json();
        const p = PLANS[plan];
        if (!p) return reply({ error: "Unknown plan" }, 400);
        const reference = "sa-" + crypto.randomUUID();
        const { data, save } = await store(env, uid);
        await save({ ...data, pending: [...data.pending, reference].slice(-5) });
        const r = await paystack(env, "initialize", { method: "POST", body: JSON.stringify({
          email: user.email, amount: p[2] * 100, reference,
          callback_url: SITE + "?pay=" + reference, metadata: { plan, uid }
        }) }).then(r => r.json());
        if (!r.data?.authorization_url) return reply({ error: "Paystack: " + (r.message || "could not start payment") }, 502);
        return reply({ url: r.data.authorization_url });
      }

      if (path === "/entitlement") {
        const { data, save } = await store(env, uid);
        let changed = false;
        for (const ref of [...data.pending]) {
          const { data: t } = await paystack(env, "verify/" + encodeURIComponent(ref)).then(r => r.json());
          const p = PLANS[t?.metadata?.plan];
          if (t?.status !== "success" || !p || t.metadata.uid !== uid || t.amount < p[2] * 100) continue;
          data.pending = data.pending.filter(x => x !== ref);
          changed = true;
          if (data.refs.includes(ref)) continue;
          data.until = Math.max(Date.parse(t.paid_at) || Date.now(), data.until) + p[1] * 864e5;
          data.plan = p[0]; data.price = p[2];
          data.refs = [...data.refs, ref].slice(-50);
        }
        if (changed) await save(data);
        return reply({ until: data.until, plan: data.plan, price: data.price, refs: data.refs });
      }
      return reply({ error: "Not found" }, 404);
    } catch (e) {
      console.error(e);
      return reply({ error: "Payment server error. Try again." }, 500);
    }
  }
};
