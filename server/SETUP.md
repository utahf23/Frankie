# Payment server (Paystack)
Cloudflare Worker `studyapp-pay`: https://studyapp-pay.utahf23.workers.dev
Source: server/worker.js. Secrets: PAYSTACK_SECRET, FIREBASE_KEY, WEB_API_KEY.
Premium is stored in Firestore `premium/{uid}`, written only by the Worker.

## After merging
1. Redeploy both Workers (studyapp-pay, studyapp-push). Test one login, one AI reply and one payment check.
2. Paystack dashboard > Settings > Webhooks: https://studyapp-pay.utahf23.workers.dev/paystack/webhook
3. Server AI limits: add secret GEMINI_API_KEY to studyapp-pay. Once AI works through it, disable direct Firebase AI Logic access, or limits can still be bypassed.
4. Set a budget alert and quota for the Gemini key.
5. Backups: not set up yet. Firestore managed backups need the Blaze plan.
