# PRD — CarePro on WhatsApp

Owner-approved scope: proposal v2 plus decisions of 30 Nov 2026 (see "Decisions" below). This PRD is the source of truth for the factory lanes. Stories use GIVEN / WHEN / THEN; every story is admin-only unless it says otherwise.

## Decisions (owner, 30 Nov 2026)

1. Admin-built triggers: WHEN + IF + FOR + THEN + LIMITS (phase 2).
2. Templates and triggers are approved by an **Admin who is not their maker**.
3. WhatsApp carries **totals and rates only**; reports that list patients go by email only.
4. Two-way replies are **out for now** (being defined in `two-way.md`). Inbound messages: only STOP / START are acted on; delivery statuses and template status changes are processed.
5. Alerts are shown in the app with their status (phase 2).
6. The Meta Business account, WhatsApp Business account and number belong to **Prodigy Health**.
7. How often triggers are checked is configurable (15-minute base tick; phase 2).
8. Connection is **direct to the Meta WhatsApp Cloud API**; no vendor.

## Phase 1 — Connector, templates, recipients

### Epic W0 — Foundations (lane wa-contracts)

- **W0.1 WhatsApp area in Settings.** GIVEN an admin, WHEN they open Settings, THEN a "WhatsApp" section shows tabs Connection, Templates, Recipients, Delivery log. GIVEN a non-admin, THEN the section is absent and every `/api/octa/whatsapp/*` route except the webhook returns 403.
- **W0.2 Master switch.** GIVEN WhatsApp sending is off (the default), WHEN anything tries to send, THEN nothing reaches Meta and the outcome is "switched off". An admin turns it on or off in Connection; each change is audited with who and when.
- **W0.3 Shared contracts.** The connector interface (send template, upload media, create template, get template status, get phone number health), the template, consent and delivery-record types, storage keys and the fake Meta exist, so the three Wave 2 lanes build against them in parallel.

### Epic W1 — Meta connector (lane wa-connector)

- **W1.1 Connection settings.** GIVEN an admin, WHEN they save the WhatsApp Business account ID, phone number ID, Meta app ID and Graph API version, THEN they are stored versioned and audited. The access token, app secret and webhook verify token are **not** typed into the app: they are read from SSM SecureString `/aster/stage1/nonclinical/rest/whatsapp` (as SMTP is), and the screen shows only "token present / missing".
- **W1.2 Test connection.** WHEN an admin presses Test connection, THEN the app calls Meta for the phone number and shows display name, verified name status, quality rating and messaging limit tier; on failure it shows a plain reason (no token, token rejected, wrong ID, Meta unreachable) and never the token.
- **W1.3 Webhook verification.** GIVEN Meta calls `GET /api/octa/whatsapp/webhook` with `hub.mode=subscribe` and the right verify token, THEN it returns `hub.challenge`; otherwise 403.
- **W1.4 Webhook events.** GIVEN a POST with a valid `X-Hub-Signature-256` for the raw body, THEN: message statuses (sent, delivered, read, failed + Meta error code) update the delivery log; template status changes (approved, rejected + reason, paused, disabled) and quality changes update the template; an inbound text of exactly STOP or START (any case) from a known number opts that user out or back in; any other inbound message is counted, with its type and time only, never its text. GIVEN no or a wrong signature, THEN 401 and nothing is stored. The webhook is outside the session/CSRF guard and nothing else is.
- **W1.5 Health panel.** Connection shows: token present, last successful Test, number quality and tier, today's sent / delivered / read / failed counts, templates by status, and when the last webhook arrived.
- **W1.6 Send.** The server-side send (used by test send now, triggers later): only to an active user with consent and no opt-out; only a template version approved by an admin and by Meta; fills its variables; optional PDF document header (uploaded to Meta first); one request key per send so a retry never sends twice; outcome sent / failed / uncertain recorded; uncertain is never resent automatically; an hourly budget; master switch respected; audited with counts, never content.

### Epic W2 — Template builder with approval (lane wa-templates)

- **W2.1 Draft.** WHEN an admin creates a template, THEN they set name (lowercase, digits, underscore; unique), language, category (utility / marketing), header (none / text / document / image), body, footer, and buttons (up to two "open link" buttons pointing at the Command Center, optionally with a page suffix variable, and one phone button). Limits enforced as Meta's: body ≤ 1024 characters, header text and footer ≤ 60, button text ≤ 25.
- **W2.2 Variables from a catalogue.** Variables are inserted from a catalogue (unit, cluster, KPI name, KPI value, target, change, period, date, Command Center link, recipient first name), each with a sample value; the admin never types `{{1}}`. The catalogue has **no patient fields**, and free text cannot add one.
- **W2.3 Preview.** A phone-style preview shows the template filled with the samples, updating as they type.
- **W2.4 Admin approval (maker-checker).** WHEN the maker submits, THEN status is "Waiting for admin approval" and the maker cannot approve or edit it. ANOTHER admin approves or rejects with a comment; both are audited.
- **W2.5 Meta approval.** WHEN an admin approves, THEN the template is sent to Meta with its samples; status becomes "With Meta" and then Approved / Rejected (with Meta's reason) / Paused / Disabled from the webhook, with a manual "Refresh status" as backup. Meta's quality rating is shown.
- **W2.6 Versions.** Editing an approved template creates a new draft version (sent to Meta under a new name such as `name_v2`); triggers keep the current approved version until the new one is approved. A template can be retired; a retired one can't be chosen for new sends.
- **W2.7 List.** Templates list with name, version, category, language, our status, Meta status, quality, last change and by whom; filter by status.

### Epic W3 — Recipients, consent, test send, delivery log (lane wa-recipients)

- **W3.1 Recipients list.** Admin sees every active user with role, units, WhatsApp number (the existing phone field, shown masked except the last 4 digits), consent state (none / opted in / opted out) and when.
- **W3.2 Record consent.** An admin records consent for a user: date, how it was given (written form / email / in the app) and a note; audited. Withdrawing is the same. A user without a valid number can't be opted in.
- **W3.3 My WhatsApp (any signed-in user).** From their own menu a user sees their number and can give or withdraw consent for themselves; audited.
- **W3.4 Opt-out wins.** A STOP from WhatsApp or a withdrawal in the app marks the user opted out; nothing is sent until they opt in again (START or in the app).
- **W3.5 Test send.** An admin picks an approved template and sends it **to their own number only**, with sample values; the result (sent / failed + reason) shows at once and in the delivery log.
- **W3.6 Delivery log.** Every message: time, template and version, recipient name, masked number, why it was sent (test now; trigger later), status trail (sent → delivered → read, or failed + reason). Filter by date, status, template, recipient. Never message text with values beyond the template name, never a patient field.

## Phase 2 — Trigger builder (stories written when phase 1 is merged)

WHEN (time, data refreshed, KPI check, system event, app action, another trigger) + IF (KPI, filters, period, compare with, operator, persistence, minimum base; AND / OR groups) + FOR (unit / cluster / group / department; one message per scope or one combined) + THEN (WhatsApp template, email, report from the report builder for the firing scope, Command Center snapshot PDF, recipients by user / role-for-scope / group / department SLM, escalation steps on in-app acknowledgement, in-app alert record) + LIMITS (cooldown, re-arm, quiet hours, daily cap, priority and digest, active dates). Lifecycle: draft → test → admin approval (not maker) → active / paused / retired, with versions, backtest over 30–90 days, and a firing log. Check frequency configurable on a 15-minute base tick.

## Phase 3 — Two-way (being defined with the owner; see `two-way.md`)

## Outside code (owner / Prodigy Health)

Meta Business verification for Prodigy Health; WhatsApp Business account and a number not on WhatsApp; display name approval; a permanent system-user token, app secret and verify token put into SSM by the owner; the webhook URL registered in the Meta app; the deploy (route, SSM read permission, scheduler) done by the owner.
