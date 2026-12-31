// app.js: Firebase login + cloud sync (provisioned Firestore database) + Gemini via Firebase AI Logic.
// Keeps index.html's UI untouched by overriding the app's runtime hooks.

import { initializeApp } from "https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js";
import {
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
} from "https://www.gstatic.com/firebasejs/12.0.0/firebase-app-check.js";
import {
  getAI,
  getGenerativeModel,
  GoogleAIBackend,
} from "https://www.gstatic.com/firebasejs/12.0.0/firebase-ai.js";
import {
  getAuth,
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendEmailVerification,
  updateProfile,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
} from "https://www.gstatic.com/firebasejs/12.0.0/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js";

/* ---------- Firebase handles (populated asynchronously so window.claude is ready immediately) ---------- */
let firebaseConfig = null;
let app = null;
let auth = null;
let db = null;
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

let initError = null;
let initPromise = null;

async function ensureFirebase() {
  if (auth && db) return { app, auth, db, firebaseConfig };
  if (initError) throw initError;
  if (!initPromise) {
    initPromise = (async () => {
      const cfgRes = await fetch("./firebase-applet-config.json", { cache: "no-store" });
      if (!cfgRes.ok) {
        throw new Error("Could not load Firebase configuration.");
      }
      firebaseConfig = await cfgRes.json();
      app = initializeApp(firebaseConfig);
      auth = getAuth(app);
      db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
      attachAuthListener();
      return { app, auth, db, firebaseConfig };
    })().catch(err => {
      initError = err;
      console.error("Firebase init failed:", err);
      throw err;
    });
  }
  return initPromise;
}

/* ---------- Structured Firestore Error Handling ---------- */
const OperationType = {
  CREATE: "create",
  UPDATE: "update",
  DELETE: "delete",
  LIST: "list",
  GET: "get",
  WRITE: "write",
};

function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path: path.replace(/users\/[^/]+/, "users/*"),
  };
  console.error("Firestore Error: ", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

/* ---------- Helpers ---------- */
const LS_KEY = typeof K !== "undefined" && K ? K : "studyapp1";
const val = id => (document.getElementById(id) || { value: "" }).value.trim();
const say = m => {
  try {
    window.toast(m);
  } catch {
    console.log(m);
  }
};

function authMsg(e) {
  const c = (e && e.code) || "";
  if (c === "auth/invalid-credential" || c === "auth/wrong-password" || c === "auth/user-not-found")
    return "Wrong email or password.";
  if (c === "auth/email-already-in-use")
    return "An account with this email already exists. Log in instead.";
  if (c === "auth/weak-password") return "Password must be at least 6 characters.";
  if (c === "auth/invalid-email") return "Enter a valid email address.";
  if (c === "auth/network-request-failed") return "No internet connection.";
  if (c === "auth/too-many-requests") return "Too many attempts. Wait a moment and try again.";
  if (c === "auth/popup-closed-by-user" || c === "auth/cancelled-popup-request") return "";
  if (c === "auth/popup-blocked") return "Popup was blocked. Allow popups for this site and try again.";
  if (c === "auth/unauthorized-domain")
    return "Add this domain in Firebase Console > Authentication > Settings > Authorized domains.";
  if (c === "auth/operation-not-allowed")
    return "This sign-in method is disabled. Enable it in Firebase Console > Authentication > Sign-in method.";
  if (c === "auth/account-exists-with-different-credential")
    return "An account already exists with this email using a different sign-in method.";
  return "Sign-in failed. Please try again.";
}

// Uploads live only on this device, so keep them per account across sign-out.
const libKey = uid => LS_KEY + ":lib:" + uid;
function stashLib(uid) {
  try {
    const lib = JSON.parse(localStorage.getItem(LS_KEY) || "{}").lib;
    localStorage.removeItem(LS_KEY);
    if (uid && lib && lib.length) localStorage.setItem(libKey(uid), JSON.stringify(lib));
  } catch {}
}
function restoreLib(uid) {
  try {
    const kept = JSON.parse(localStorage.getItem(libKey(uid)) || "null");
    if (!kept) return;
    if (!S.lib || !S.lib.length) S.lib = kept;
    localStorage.removeItem(libKey(uid));
  } catch {}
}

/* ---------- Login / Signup / Sign Out ---------- */
window.__fbAuthReady = true;
let pendingName = "";

async function googleIn() {
  try {
    await ensureFirebase();
    await signInWithPopup(auth, googleProvider);
  } catch (e) {
    console.warn("Google sign-in error:", e?.code || e);
    const m = authMsg(e);
    if (m) say(m);
  }
}

window.signUp = async function (g) {
  if (g) return googleIn();
  const email = val("em").toLowerCase();
  const pw = val("pw");
  const name = val("nm0");
  if (!email.includes("@") || email.length < 5) return say("Enter a valid email address");
  if (pw.length < 6) return say("Password must be at least 6 characters");
  pendingName = name;
  try {
    await ensureFirebase();
    const cred = await createUserWithEmailAndPassword(auth, email, pw);
    if (name) {
      await updateProfile(cred.user, { displayName: name.slice(0, 100) }).catch(() => {});
    }
    sendEmailVerification(cred.user).catch(() => {});
    say("Account created. Check your email to verify your address.");
  } catch (e) {
    pendingName = "";
    console.warn("Sign-up error:", e?.code || e);
    const m = authMsg(e);
    if (m) say(m);
  }
};

window.logIn = async function (g) {
  if (g) return googleIn();
  const email = val("em").toLowerCase();
  const pw = val("pw");
  if (!email) return say("Enter your email address");
  if (!pw) return say("Enter your password");
  try {
    await ensureFirebase();
    await signInWithEmailAndPassword(auth, email, pw);
  } catch (e) {
    console.warn("Log-in error:", e?.code || e);
    const m = authMsg(e);
    if (m) say(m);
  }
};

window.resendVerification = async function () {
  try { await ensureFirebase(); } catch {}
  const u = auth && auth.currentUser;
  if (!u) return say("Please log in first.");
  if (u.emailVerified) return say("Your email is already verified.");
  try {
    await sendEmailVerification(u);
    say("Verification email sent.");
  } catch (e) {
    const m = authMsg(e);
    say(m || "Could not send verification email right now.");
  }
};

window.appSignOut = async function () {
  try { await ensureFirebase(); } catch {}
  if (auth && auth.currentUser && cloudReady && !(await pushNow()) && !forceOut) {
    forceOut = true;
    return say("Backup failed. Tap Sign out again to leave anyway.");
  }
  leaving = true;
  cloudReady = false;
  clearTimeout(syncTimer);
  const uid = auth && auth.currentUser && auth.currentUser.uid;
  try {
    if (auth) await signOut(auth);
  } catch {
    leaving = false;
    return say("Could not sign out. Try again.");
  }
  try {
    stashLib(uid);
    sessionStorage.removeItem("counted");
  } catch {}
  location.reload();
};

/* ---------- Premium: owner access + Paystack payments ---------- */
const BILLING_URL = "https://studyapp-pay.utahf23.workers.dev"; // Cloudflare Worker (Paystack)
const OWNER = "utahf23@gmail.com";
const isOwner = u => !!u && u.emailVerified && (u.email || "").toLowerCase() === OWNER;
function grantOwner() {
  S.sub = { l: "Owner", p: 0, until: Date.now() + 3153600000000 };
  S.needPop = 0;
}

async function billing(path, body) {
  const token = await auth.currentUser.getIdToken();
  const r = await fetch(BILLING_URL + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "Payment server error. Try again.");
  return j;
}

async function refreshPlan() {
  const u = auth.currentUser;
  if (!u) return null;
  if (isOwner(u)) {
    grantOwner();
    save();
    R();
    return null;
  }
  if (!BILLING_URL) return null;
  try {
    const j = await billing("/entitlement");
    if (auth.currentUser !== u) return null;
    if (j.until) {
      S.sub = { l: j.plan, p: j.price, until: j.until };
      if (j.until > Date.now()) S.needPop = 0;
    } else {
      S.sub = null;
      S.tier = "free";
    }
    save();
    R();
    return j;
  } catch (e) {
    console.warn("Plan check failed", e);
    return null;
  }
}

async function afterPayment() {
  const ref = new URLSearchParams(location.search).get("pay");
  const first = await refreshPlan();
  if (!ref || !BILLING_URL) return;
  history.replaceState(null, "", location.pathname);
  let j = first;
  for (let i = 0; i < 6; i++) {
    if (j && Array.isArray(j.refs) && j.refs.includes(ref)) return say("Payment confirmed. Premium is active.");
    await new Promise(r => setTimeout(r, 5000));
    j = await refreshPlan();
  }
  say("Payment not confirmed yet. If you were charged, reopen the app shortly.");
}

async function inPlayApp() {
  if (!("getDigitalGoodsService" in window)) return false;
  try {
    await window.getDigitalGoodsService("https://play.google.com/billing");
    return true;
  } catch {
    return false;
  }
}

let paying = false;
addEventListener("pageshow", () => {
  paying = false;
});
window.buySub = async function () {
  try { await ensureFirebase(); } catch {}
  const u = auth && auth.currentUser;
  if (isOwner(u)) return say("Your account already has every plan.");
  if (!u) return say("Please log in first.");
  if (!BILLING_URL) return say("Payments are not set up yet.");
  if (paying) return;
  if (!navigator.onLine) return say("You are offline. Connect to subscribe.");
  paying = true;
  if (await inPlayApp()) {
    paying = false;
    return say("Subscriptions in the Android app are coming soon.");
  }
  const b = document.getElementById("pbs");
  if (b) {
    b.disabled = true;
    b.textContent = "Opening Paystack...";
  }
  try {
    await pushNow();
    const j = await billing("/paystack/create", { plan: psub()[4] });
    location.assign(j.url);
  } catch (e) {
    paying = false;
    say(e.message);
    R();
  }
};

if (BILLING_URL && typeof window.plans === "function") {
  const basePlans = window.plans;
  window.plans = () =>
    basePlans().replace(
      "Payments are not connected yet, so subscribing here is a preview.",
      "Payments are handled securely by Paystack."
    );
}

/* ---------- Cloud Sync (Firestore: users/{uid}/data/state & users/{uid}/profile/info) ---------- */
let cloudReady = false;
let stateDocExists = false;
let stateDocHasOwner = false;
let profileDocExists = false;
let syncTimer = null;
let leaving = false;
let forceOut = false;
let lastSynced = 0;
let lastJson = "";

const statePath = uid => `users/${uid}/data/state`;
const stateRef = uid => doc(db, "users", uid, "data", "state");
const profilePath = uid => `users/${uid}/profile/info`;
const profileRef = uid => doc(db, "users", uid, "profile", "info");

function snapshotJson() {
  const copy = Object.assign({}, S);
  delete copy.lib;
  delete copy.accts;
  return JSON.stringify(copy);
}

async function syncProfile(user) {
  if (!user || !navigator.onLine) return;
  const path = profilePath(user.uid);
  const displayName = String(S.name || user.displayName || "Student").trim().slice(0, 100) || "Student";
  const email = String(user.email || "").trim().slice(0, 254);

  try {
    if (!profileDocExists) {
      const snap = await getDoc(profileRef(user.uid));
      profileDocExists = snap.exists();
    }
    if (profileDocExists) {
      await updateDoc(profileRef(user.uid), {
        displayName,
        email,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(profileRef(user.uid), {
        ownerId: user.uid,
        displayName,
        email,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      profileDocExists = true;
    }
  } catch (e) {
    try {
      handleFirestoreError(e, profileDocExists ? OperationType.UPDATE : OperationType.CREATE, path);
    } catch {}
  }
}

async function pushNow() {
  const u = auth && auth.currentUser;
  if (!u || !cloudReady || !navigator.onLine) return false;
  const path = statePath(u.uid);
  try {
    const json = snapshotJson();
    if (json.length > 900000) {
      console.warn("State too large for one Firestore document.");
      return false;
    }
    const updated = Date.now();
    if (!stateDocExists) {
      await setDoc(stateRef(u.uid), {
        ownerId: u.uid,
        json,
        updated,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      stateDocExists = true;
      stateDocHasOwner = true;
    } else if (!stateDocHasOwner) {
      await updateDoc(stateRef(u.uid), {
        ownerId: u.uid,
        json,
        updated,
        updatedAt: serverTimestamp(),
      });
      stateDocHasOwner = true;
    } else {
      await updateDoc(stateRef(u.uid), {
        json,
        updated,
        updatedAt: serverTimestamp(),
      });
    }
    lastSynced = updated;
    lastJson = json;
    return true;
  } catch (e) {
    try {
      handleFirestoreError(e, stateDocExists ? OperationType.UPDATE : OperationType.CREATE, path);
    } catch {}
    return false;
  }
}

async function pullIfNewer() {
  const u = auth && auth.currentUser;
  if (!u || !cloudReady || !navigator.onLine || !lastJson || snapshotJson() !== lastJson) return;
  try {
    const snap = await getDocFromServer(stateRef(u.uid));
    if (snap.exists() && snap.data().updated > lastSynced && snapshotJson() === lastJson) {
      cloudReady = false;
      location.reload();
    }
  } catch {}
}

function queueSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(pushNow, 2500);
}

const _setItem = Storage.prototype.setItem;
Storage.prototype.setItem = function (k, v) {
  _setItem.call(this, k, v);
  if (this === window.localStorage && k === LS_KEY) queueSync();
};
addEventListener("visibilitychange", () => {
  if (document.hidden) pushNow();
  else pullIfNewer();
});

function attachAuthListener() {
onAuthStateChanged(auth, async user => {
  cloudReady = false;
  stateDocExists = false;
  stateDocHasOwner = false;
  profileDocExists = false;
  if (leaving) return;

  if (user && S.acct && S.acct.toLowerCase() !== (user.email || user.uid).toLowerCase()) {
    leaving = true;
    let old = "";
    try { old = localStorage.getItem(LS_KEY + ":uid") || ""; } catch {}
    stashLib(old);
    location.reload();
    return;
  }

  let loaded = false;
  if (!user) {
    if (S.user) {
      S.user = 0;
      save();
      R();
    }
    return;
  }

  const keepLib = S.lib;
  try {
    const snap = await getDoc(stateRef(user.uid));
    if (snap.exists()) {
      const data = snap.data();
      stateDocExists = true;
      stateDocHasOwner = typeof data.ownerId === "string" && data.ownerId.length > 0;
      if (data.json) {
        const parsed = JSON.parse(data.json);
        if (parsed && typeof parsed === "object") {
          S = Object.assign(
            {
              user: 1,
              name: "",
              les: 0,
              rev: { g: 0, t: 0 },
              quiz: [],
              log: {},
              cards: [],
              tasks: [],
              notes: [],
              qh: [],
              courses: [],
              revlog: [],
              miss: [],
              exams: [],
              asg: [],
              vids: {},
              friends: [],
              rooms: [],
              journal: [],
              v2: 1,
              v3: 1,
              v4: 1,
              v5: 1,
            },
            parsed
          );
          if (!S.rev || typeof S.rev !== "object") S.rev = { g: 0, t: 0 };
          if (!S.log || typeof S.log !== "object") S.log = {};
          if (!Array.isArray(S.cards)) S.cards = [];
          if (!Array.isArray(S.tasks)) S.tasks = [];
          if (!Array.isArray(S.quiz)) S.quiz = [];
          if (!Array.isArray(S.notes)) S.notes = [];
          if (!Array.isArray(S.qh)) S.qh = [];
          if (!Array.isArray(S.courses)) S.courses = [];
          if (!Array.isArray(S.revlog)) S.revlog = [];
          if (keepLib) S.lib = keepLib;
        }
      }
    } else {
      stateDocExists = false;
      S.needOnb = 1;
      S.needPop = 0;
    }
    loaded = true;
  } catch (e) {
    try {
      handleFirestoreError(e, OperationType.GET, statePath(user.uid));
    } catch {}
    say("Could not load your cloud data. Check your internet.");
  }

  const em = user.email || "";
  const nice = em ? em.split("@")[0] : "Student";
  const fallbackName = nice ? nice[0].toUpperCase() + nice.slice(1) : "Student";
  S.name = user.displayName || pendingName || S.name || fallbackName;
  S.user = 1;
  S.acct = em || user.uid;
  try { localStorage.setItem(LS_KEY + ":uid", user.uid); } catch {}
  restoreLib(user.uid);
  pendingName = "";
  if (isOwner(user)) grantOwner();
  if (loaded) window.countReturn();
  cloudReady = loaded;
  save();
  R();
  pushNow();
  syncProfile(user);
  afterPayment();
});
}

window.syncUserProfile = () => {
  if (auth && auth.currentUser) syncProfile(auth.currentUser);
};
window.pushStateNow = async () => {
  try {
    await ensureFirebase();
    if (auth && auth.currentUser && cloudReady) return await pushNow();
  } catch {}
  return false;
};

/* ---------- AI file helpers ---------- */
function readAsDataUrl(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result || ""));
    r.onerror = () => rej(new Error("read failed"));
    r.readAsDataURL(file);
  });
}

function guessImageMime(file) {
  const t = String(file.type || "").toLowerCase();
  if (/^image\/(jpeg|jpg|png|webp|gif)$/.test(t)) return t === "image/jpg" ? "image/jpeg" : t;
  const n = String(file.name || "").toLowerCase();
  if (n.endsWith(".png")) return "image/png";
  if (n.endsWith(".webp")) return "image/webp";
  if (n.endsWith(".gif")) return "image/gif";
  return "image/jpeg";
}

async function fileToPayload(file) {
  const mime = guessImageMime(file);
  const rawUrl = await readAsDataUrl(file);
  const rawData = rawUrl.split(",")[1] || "";
  // Resize/compress large photos or unusual formats so they always upload cleanly.
  const needsCompress =
    rawData.length > 2_000_000 ||
    !/^image\/(jpeg|jpg|png|webp|gif)$/i.test(String(file.type || ""));
  if (needsCompress && typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file);
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bmp.width * scale));
      canvas.height = Math.max(1, Math.round(bmp.height * scale));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      if (bmp.close) bmp.close();
      const outUrl = canvas.toDataURL("image/jpeg", 0.85);
      const outData = outUrl.split(",")[1] || "";
      if (outData) return { data: outData, mimeType: "image/jpeg" };
    } catch {}
  }
  if (!rawData || rawData.length > 8_000_000) {
    throw { code: "error", text: "Image is too large. Try a smaller photo." };
  }
  return { data: rawData, mimeType: mime };
}

/* ---------- Gemini AI via Firebase AI Logic (runs in the browser, so GitHub Pages works) ---------- */
const GEMINI_MODEL = "gemini-3.5-flash-lite";
// The web app registered for App Check (AI Logic rejects requests without it).
const AI_APP_ID = "1:652603344523:web:dff685e5093b109e40f68e";
const RECAPTCHA_KEY = "6Ld5Tk0uAAAAAPmeECwCOoOKcyMl58e9ck_0l-0Q";
let aiModel = null;

function getModel() {
  if (aiModel) return aiModel;
  const aiApp = initializeApp({ ...firebaseConfig, appId: AI_APP_ID }, "ai");
  initializeAppCheck(aiApp, {
    provider: new ReCaptchaEnterpriseProvider(RECAPTCHA_KEY),
    isTokenAutoRefreshEnabled: true,
  });
  aiModel = getGenerativeModel(getAI(aiApp, { backend: new GoogleAIBackend() }), { model: GEMINI_MODEL }, { timeout: 90000 });
  return aiModel;
}

// Server-limited AI route. Returns null while the Worker has no AI key, so the direct route is used.
let proxyOff = false;
async function viaServer(request, json, onText) {
  if (proxyOff) return null;
  let r;
  try {
    r = await fetch(BILLING_URL + "/ai", {
      method: "POST", signal: AbortSignal.timeout(95000),
      headers: { Authorization: "Bearer " + await auth.currentUser.getIdToken(), "Content-Type": "application/json" },
      body: JSON.stringify({ contents: request.contents, json }),
    });
  } catch { throw new Error("No connection to the AI server. Try again."); }
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    if (r.status === 404 || j.code === "ai_off") { proxyOff = true; return null; }
    throw new Error((r.status === 429 ? "429 " : "") + (j.error || "AI request failed."));
  }
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "", text = "";
  for (;;) {
    const { value, done } = await reader.read();
    buf += value || "";
    const lines = buf.split("\n");
    buf = done ? "" : lines.pop();
    for (const l of lines) {
      if (!l.startsWith("data:")) continue;
      const parts = JSON.parse(l.slice(5)).candidates?.[0]?.content?.parts || [];
      text += parts.filter(p => !p.thought).map(p => p.text || "").join("");
      if (!json && onText && text) onText({ text });
    }
    if (done) return text;
  }
}

function aiError(e) {
  const m = String((e && e.message) || e);
  console.warn("Gemini error", e);
  if (/429|quota|resource.exhausted/i.test(m))
    return { code: "rate_limited", text: "Too many requests. Wait a moment and try again." };
  if (/app.?check|recaptcha|401/i.test(m))
    return { code: "error", text: "App Check blocked the AI request. [" + m.slice(0, 160) + "]" };
  return { code: "error", text: "AI error: " + m.slice(0, 200) };
}

const inFlight = new Map();
function sample(input, opts) {
  opts = opts || {};
  if (opts.onText || (opts.images && opts.images.length)) return runSample(input, opts);
  const key = JSON.stringify([input, !!opts.json, !!opts.chatMode]);
  if (!inFlight.has(key)) inFlight.set(key, runSample(input, opts).finally(() => inFlight.delete(key)));
  return inFlight.get(key);
}

async function runSample(input, opts) {
  opts = opts || {};
  try {
    await ensureFirebase();
    if (typeof auth.authStateReady === "function") await auth.authStateReady();
  } catch {
    throw { code: "error", text: "Could not connect. Check your internet and reload." };
  }
  if (!auth.currentUser) throw { code: "auth", text: "Please log in to use AI." };

  const msgs = typeof input === "string" ? [{ role: "user", content: input }] : input;
  const contents = msgs.map(m => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: String(m.content) }],
  }));
  const last = contents[contents.length - 1];
  if (opts.chatMode || Array.isArray(input)) {
    last.parts.push({
      text: "\n\nReply style: answer directly in under 120 words, in plain text with no Markdown symbols. Go longer only if I ask for detail.",
    });
  }
  if (opts.images && opts.images.length) {
    const files = await Promise.all(opts.images.map(fileToPayload));
    last.parts.push(...files.map(f => ({ inlineData: f })));
  }

  try {
    const request = opts.json
      ? { contents, generationConfig: { responseMimeType: "application/json" } }
      : { contents };
    let text = await viaServer(request, !!opts.json, opts.onText);
    if (text === null) {
      const result = await getModel().generateContentStream(request);
      text = "";
      for await (const chunk of result.stream) {
        text += chunk.text();
        if (!opts.json && opts.onText) opts.onText({ text });
      }
    }
    if (!text) throw new Error("Empty reply. Try again.");
    return { text };
  } catch (e) {
    throw aiError(e);
  }
}

sample.json = async (input, opts) => {
  const { text } = await sample(input, Object.assign({}, opts, { json: true }));
  const cleaned = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  try {
    return JSON.parse(cleaned);
  } catch {
    // Fallback: extract outer JSON array or object if wrapped in commentary
    const arrStart = cleaned.indexOf("[");
    const arrEnd = cleaned.lastIndexOf("]");
    const objStart = cleaned.indexOf("{");
    const objEnd = cleaned.lastIndexOf("}");
    const candidates = [];
    if (arrStart !== -1 && arrEnd > arrStart) candidates.push(cleaned.slice(arrStart, arrEnd + 1));
    if (objStart !== -1 && objEnd > objStart) candidates.push(cleaned.slice(objStart, objEnd + 1));
    for (const c of candidates) {
      try {
        return JSON.parse(c);
      } catch {}
    }
    throw { code: "error", text: "The AI reply was incomplete. Try again." };
  }
};

sample.limits = async () => ({ images: { maxCount: 5 } });

window.claude = { use: async () => sample };

/* ---------- Authenticated YouTube Lookup (for real streaming + thumbnails) ---------- */
window.ytFind = async function (q, excludeIds) {
  if (!q) return null;
  try {
    await ensureFirebase();
    if (typeof auth.authStateReady === "function") await auth.authStateReady();
    const user = auth.currentUser;
    if (!user) return null;
    const doYt = async refresh => {
      const token = await user.getIdToken(refresh);
      return fetch("/api/youtube/search?q=" + encodeURIComponent(String(q).trim()), {
        credentials: "include",
        headers: { "X-Firebase-Token": token },
      });
    };
    let res = await doYt(false);
    if (res.status === 401) res = await doYt(true);
    if (!res.ok) return null;
    const list = await res.json();
    if (!Array.isArray(list) || !list.length) return null;
    const skip = excludeIds instanceof Set ? excludeIds : new Set();
    const pick = list.find(x => x && /^[A-Za-z0-9_-]{11}$/.test(x.id) && !skip.has(x.id));
    return pick || null;
  } catch {
    return null;
  }
};

window.ytCheck = async function (id) {
  if (!/^[A-Za-z0-9_-]{11}$/.test(String(id || ""))) return null;
  try {
    await ensureFirebase();
    if (typeof auth.authStateReady === "function") await auth.authStateReady();
    const user = auth.currentUser;
    if (!user) return undefined;
    const doOe = async refresh => {
      const token = await user.getIdToken(refresh);
      return fetch("/api/youtube/oembed?id=" + encodeURIComponent(id), {
        credentials: "include",
        headers: { "X-Firebase-Token": token },
      });
    };
    let res = await doOe(false);
    if (res.status === 401) res = await doOe(true);
    if (res.status === 404) return null;
    if (!res.ok) return undefined;
    const j = await res.json();
    return { title: j.title, author: j.author, thumbnail: j.thumbnail };
  } catch {
    return undefined;
  }
};

// Kick off Firebase initialization in the background right away.
ensureFirebase().catch(() => {});
