# DEPLOY.md: PAQ Wallet, adelanto de salario y Telopresto

## Status
- State: `draft`
- Last verified deploy: none yet with this document.
- Rule: the state becomes `verified` only when a deploy that followed this document end to end
  finished with a passing smoke test. A deploy that departs from it fixes the document right then.

## Type
Vercel (Git integration): `develop` → preview, `main` → production.

## Environments
- Preview: every push to `develop` (and to PR branches) gets a Vercel preview URL.
- Production: merging to `main` is the deploy.
- Local: `next dev` with the test bypass (`ENABLE_TEST_BYPASS=true`) simulates the credit line, the
  disbursement and WhatsApp. It cannot prove RENAP from Vercel, real WhatsApp delivery or a real
  disbursement.
- Both products live in the same deployment: `/adelanto` (salary advance) and `/telopresto`
  (guarantors, guarantor page at `/telopresto/aval/<token>`). `/` redirects to `/adelanto`.

## Requirements
- Access: the Vercel project (env vars, deployments), the GitHub repo (merge), the Airtable base,
  the Make account of the pagaré and Step 1 scenarios, the WhatsApp Business account (templates).
- Variables (names only). Production must have:
  - Storage: `AIRTABLE_TOKEN`, `AIRTABLE_BASE_ID`. `/adelanto` needs them to disburse (the Step 3
    lock reads storage); without them Step 3 shows a retry message.
  - Credit line and disbursement (SOAP): `SOAP_URL`, `SOAP_USERNAME`, `SOAP_PASSWORD_URL_ENCODE`.
  - Pagaré: `PDFMONKEY_API_KEY`, `PDFMONKEY_TEMPLATE_ID`, `PAGARE_WEBHOOK_URL` (its Make scenario
    sends the pagaré PDF over WhatsApp for both products).
  - `SECURITY_TOKEN_SECRET` (the code falls back to a public default: always set it).
  - Guarantor route: `APP_BASE_URL` (origin of the guarantor links; must be the domain approved in
    the invitation template's button, because only the token travels), `JOBS_SECRET`,
    `RENAP_TOKEN` (`RENAP_BASE_URL` optional).
  - WhatsApp Cloud API: `WHATSAPP_TOKEN` (a permanent token with messaging permission),
    `WHATSAPP_PHONE_NUMBER_ID`; `WHATSAPP_API_VERSION` optional (default `v22.0`).
- Production must NOT have: `ENABLE_TEST_BYPASS` (with it the test OTP code skips the real
  validation), `WHATSAPP_LIVE_IN_SIMULATION`, `NEXT_PUBLIC_TEST_MODE`, `TEST_*`.
- No longer read by the code (remove): `TELOPRESTO_RUTA`, `MAKE_WEBHOOK_URL`, `MAKE_WEBHOOK_API_KEY`.
- Airtable (one base): `applications` with the `route` single select (`adelanto`, `telopresto`);
  the `requests`, `guarantors` and `guarantor-leads` tables; the `send-claim` text field in those
  three. A write to a missing field is rejected.
- WhatsApp templates approved in the account of `WHATSAPP_PHONE_NUMBER_ID` (`es`, UTILITY):
  `paq_wallet_util_telopresto_invitacion_aval`, `paq_wallet_util_telopresto_solicitud_rechazada`,
  `paq_wallet_util_telopresto_solicitud_vencida`, `paq_wallet_util_telopresto_solicitud_no_aprobada`,
  `paq_wallet_util_telopresto_agradecimiento_aval`.

## Steps
1. Gates on the branch to merge: `npm test`, `npx tsc --noEmit` (only the known
   `components/ui/calendar.tsx` error), `npm run build`.
2. Merge the stacked PRs into `develop`, bottom first (#6 → #7 → … → #13).
3. Preview env vars (Vercel, Preview scope): the list above, with `APP_BASE_URL` = the preview
   domain only if the invitation button points there (otherwise invitations open production).
4. Smoke test on the preview (below).
5. Production env vars (Vercel, Production scope): add the new ones, remove the old ones.
6. Checkpoint: note the id of the current production deployment.
7. Merge `develop` → `main`. Wait for the deployment to be Ready.
8. Right after it is live: turn off only the Make scenario of Step 1 (the old webhook). The pagaré
   scenario stays on.
9. Schedule the guarantor job outside Vercel, every 5 minutes:
   `POST https://<production domain>/api/jobs/guarantors` with header
   `Authorization: Bearer <JOBS_SECRET>`, no body, timeout ≥ 300 s. Alert when the status is not
   200 or the JSON has `"ok": false` (errors, unrecorded or stuck releases). `409` = a run is
   already in progress (fine).
10. Smoke test on production (below) and record the evidence.

## Checkpoint before deploying
- Id of the current production deployment (Vercel → Deployments), saved on the task.
- State of the Step 1 Make scenario (on) and of the scheduler (not created yet).

## Rollback
1. Vercel: promote the previous production deployment (Instant Rollback). About 1 minute.
2. Turn the Step 1 Make scenario back on (the old code sends Step 1 there).
3. Pause the guarantor job scheduler.
4. New Airtable fields and tables can stay: the old code ignores them.

Point of no return: disbursements and WhatsApp messages already sent. Nothing else.

## Smoke test and blast radius
- Smoke test:
  - `GET /` → 307 to `/adelanto`; `/adelanto` and `/telopresto` open Step 0 with their titles.
  - `/dev/avales/rutina` and `/dev/aval/aprobado` → 404 (dev tools exist only in `next dev`).
  - `POST /api/jobs/guarantors` without auth → 401; with `JOBS_SECRET` → 200, `simulation: false`,
    no `links` in the body.
  - One real `/adelanto` request by the team (OTP, Step 3, pagaré WhatsApp with the PDF) and its row
    in `applications` with `route = adelanto`.
  - One real `/telopresto` request by the team with team members as guarantors: invitation
    WhatsApp, guarantor page, RENAP confirmation, quorum, disbursement, pagaré WhatsApp, thanks.
- Blast radius: the WhatsApp line is shared with other PAQ Wallet messages (its quality rating
  too); the Airtable base is shared with local tests (test rows are marked `test` and real runs
  skip them). Check after the deploy that the other templates of the line keep sending.
- Evidence on the task: deployment id, commit, smoke test results.

## Who authorizes
- Authorizes: Kike (merges to `develop` and `main`, env vars, Make scenarios).
- Autonomy needed for an agent to run it: Full access. Otherwise an agent prepares the change and
  the exact steps, and a human runs them.
- Never done by an agent: DNS and firewall changes, payments, deleting production data.

## Automation gaps
- The guarantor job is scheduled by hand outside the repo (no cron in code).
- Env vars are set by hand in Vercel.
- The Step 1 Make scenario is turned off by hand.
- Airtable fields and tables are created by hand.

## Related runbooks
- None yet.
