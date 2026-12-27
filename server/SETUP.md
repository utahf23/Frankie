# Payment server (Paystack)
Cloudflare Worker `studyapp-pay`: https://studyapp-pay.utahf23.workers.dev
Source: server/worker.js. Secrets: PAYSTACK_SECRET, FIREBASE_KEY, WEB_API_KEY.
Premium is stored in Firestore `premium/{uid}`, written only by the Worker.
