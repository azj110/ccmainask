# WhatsApp phase 1 — what the owner sets up

Nothing here is done by code or by Claude. Each step says how to check it. Until every step is
done the feature is safe: sending is off, the webhook answers 501, and nothing reaches Meta.

## 1. Meta (Prodigy Health)

1. Meta Business verification for Prodigy Health.
2. A WhatsApp Business account (WABA) and a phone number that is **not** on WhatsApp today;
   display name approved.
3. A Meta app with the WhatsApp product, and a **system user** with a **permanent** token that has
   `whatsapp_business_messaging` and `whatsapp_business_management` on that WABA.
4. Note four IDs: WABA ID, phone number ID, app ID, and the Graph API version to use (e.g. `v21.0`).

Check: in Meta's WhatsApp Manager the number shows "Connected" and the display name "Approved".

## 2. Secrets in SSM (never in the app, never in chat)

Create a **SecureString** parameter in `ap-south-1`:

- Name: `/aster/stage1/nonclinical/rest/whatsapp`
- Value (one line of JSON, no spaces inside the values):
  `{"accessToken":"<system-user token>","appSecret":"<Meta app secret>","verifyToken":"<a long random string you choose>"}`

Check: Settings → WhatsApp → Connection shows **token present**, **app secret present**,
**verify token present**. (The app reads the parameter once and caches it; after rotating the
token it re-reads on Meta's first 401.)

## 3. Lambda permission to read it

The REST API Lambda's role needs `ssm:GetParameter` (with decryption by the parameter's KMS key)
on `arn:aws:ssm:ap-south-1:<account>:parameter/aster/stage1/nonclinical/rest/whatsapp`.
The own-UAT stack (`infra/cdk/src/stacks/own-uat-stack.ts`) grants only its suffixed path, Redshift
and SMTP today — add this ARN there (and to the live stack's role the same way SMTP was added).

Check: as above — if the role cannot read it, the screen shows all three as **missing** and the
Lambda log has `{"event":"octa_whatsapp","reason":"secrets_unavailable"}` (never the value).

## 4. The webhook URL

Meta calls `https://<site>/uat/api/octa/whatsapp/webhook`. CloudFront already forwards every path to
the REST API; the REST gate lets exactly this path through for Meta (GET with the three `hub.*`
keys, POST up to 16 KB) and the app proves each call by the verify token (GET) or the
`X-Hub-Signature-256` HMAC of the raw body (POST). API Gateway must pass the body unchanged.

In the Meta app → WhatsApp → Configuration:

- Callback URL: the URL above. Verify token: the same `verifyToken` as in SSM. Press **Verify and save**.
- Subscribe to fields: `messages`, `message_template_status_update`, `message_template_quality_update`.

Check: Meta shows the callback as verified; Connection → **Last webhook** shows a time after Meta's
test event.

## 5. Connection settings and Test

Settings → WhatsApp → Connection: enter WABA ID, phone number ID, app ID, Graph version → Save →
**Test connection**.

Check: it shows the display name, verified-name status, quality (GREEN) and messaging tier. A plain
reason (token rejected, wrong ID, Meta unreachable) means fix that step; the token is never shown.

## 6. First template and a test to yourself

1. Admin A drafts a template on Templates and submits it.
2. Admin B (not A) approves → it goes to Meta ("With Meta").
3. Meta approves (minutes to hours) → status **Approved** by webhook (or press **Refresh status**).
4. Your user has a mobile number in Users; open **My WhatsApp** in your menu and opt in.
5. Turn **Sending: on** at the top of Settings → WhatsApp.
6. Recipients → **Test send to me** → pick the template → Send.

Check: the message arrives on your phone; Delivery log shows sent → delivered → read with your
number masked. Reply **STOP** from your phone: My WhatsApp shows opted out and a second test is
refused (`opted_out`). Reply **START** to opt back in.

## Limits and switches

- Master switch (Settings → WhatsApp) — off by default; off means nothing is sent.
- Hourly budget: 200 messages per IST hour; env var `OCTA_WA_HOURLY_MAX` (1–10000) changes it.
- Image-header templates can be built but are refused at send for now (`image_header_unsupported`).
- Template button links must start with the app's public URL (`OCTA_APP_URL`).

## Rollback

Turn sending off (immediate). To remove completely: delete the webhook in the Meta app, delete the
SSM parameter; the app then shows everything missing and refuses all sends.

---

# Phase 2 (trigger builder): what the owner adds

Phase 2 needs no new secret. It adds two timers and runs on the existing warm Lambda.

## 7. Deploy the stack change

`infra/cdk/src/stacks/own-uat-stack.ts` now has two more EventBridge rules on the warm Lambda:

- `WhatsAppTriggerTick` every 15 minutes `{octaScheduled:true, job:"triggers"}` — checks due triggers,
  releases held messages, sends escalations and digests, and runs queued backtests.
- `ScheduledWorkHourly` every hour `{octaScheduled:true, job:"scheduled"}` — the scheduled reports,
  nudges and alerts that were never wired in own UAT.

The warm Lambda runs one at a time, so a tick that meets a warm run waits for it. Do the same on
the live stack the way the warm rules were added there.

Check: CloudWatch logs show `octa_trigger_tick` every 15 minutes with `active`, `ran`, `fired`.

## 8. Settings → WhatsApp → Triggers → Groups and limits

Quiet hours (default 21:00–08:00 IST), daily cap per person (default 10), digest time (default
09:00) and, optionally, an approved template for the WhatsApp digest. High priority always sends
at once; Normal waits for the end of quiet hours; Low goes to the digest.

## 9. First triggers (the phase 2 "done when")

1. Admin A builds a trigger (try "This quarter vs last quarter" in the IF section), Save draft,
   Send for approval. Admin B approves; then Switch on.
2. Open it and press **Backtest** (30–90 days): see when it would have fired and how many messages
   each person would get. Nothing is sent. On AWS the result arrives within about 15 minutes.
3. **Test now** sends it only to you.
4. After the next data refresh, check the **Firing log**, the WhatsApp on the unit head's phone,
   and the alert strip on that hospital's Command Center. Acknowledge it: the escalation stops.
5. Build and backtest three real triggers and sign them off.

## Rollback

Pause or retire a trigger (immediate); or turn the master switch off (no WhatsApp at all). The
timer rules can be disabled in EventBridge without a deploy.
