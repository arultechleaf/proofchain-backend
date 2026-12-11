# AI Automation

ProofChain's AI layer lives in `src/modules/ai/` (backend) and `frontend/app/(dashboard)/ai/` (frontend).
It is switched off unless `AI_ENABLED=true` and `OPENAI_API_KEY` are set on the backend.

## Modules

| Module | Backend | Frontend | Screen key |
|---|---|---|---|
| Central AI service, provider, usage tracking | `services/ai.service.ts`, `providers/` | — | — |
| Dashboard + task history | `ai.controller.ts` | `/ai` | `ai_dashboard` |
| Assistant (chat with tools) | `services/assistant.service.ts`, `services/ai-tools.service.ts` | `/ai/assistant` | `ai_assistant` |
| Document intelligence | `services/documents.service.ts` | `/ai/documents` | `ai_documents` |
| Analytics + predictions | `services/analytics.service.ts` | `/ai/analytics` | `ai_analytics` |
| Workflow automation + human approvals | `services/automation.service.ts` | `/ai/automation` | `ai_automation` |
| Report generator (PDF / Excel) | `services/ai-reports.service.ts` | `/ai/reports` | `ai_reports` |

Access to each page/API is controlled by the existing role → screen matrix (Roles & permissions page).
Defaults: admin/manager full; company A/B their own organization; auditor read-only; plain users only the
assistant and dashboard.

## How it fits together

```
existing module (payments, subscriptions, parties, deliveries, approvals)
   └─ after its own business logic succeeds → AiEventsService.publish(event)   (never blocks, never throws)
        └─ AutomationService finds active workflows for the event
             └─ ai_workflow_logs row + background task (ai_tasks) → AiQueueService
                  └─ steps: ai_summary → notify_users → analyze_document → request_approval
```

* **Provider**: `AiProvider` interface; `OpenAiProvider` is bound in `ai.module.ts`. Another vendor = one new class.
* **Every AI call** goes through `AiService.complete()`: enable check, per-organization daily token budget
  (`AI_DAILY_TOKEN_LIMIT`), max tokens cap, a fixed safety system prompt first, usage row in `ai_usage_logs`
  (no prompt text stored), and provider errors mapped to a generic 502.
* **Background jobs**: `AiQueueService`. With `REDIS_HOST` set it uses BullMQ (retries with backoff);
  `AI_WORKER_ENABLED=false` makes the API process enqueue only, so a separate process with
  `AI_WORKER_ENABLED=true` can do the work. Without Redis, jobs run in-process and queued jobs are resumed after a restart.
* **Prompts**: all in `constants/prompts.ts`.

## Events

| Event | Published from | When |
|---|---|---|
| `CUSTOMER_CREATED` | `PartiesService.create` | a customer (or customer+supplier) party is saved |
| `SUBSCRIPTION_CREATED` | `SubscriptionsService.afterActivation` | purchase verified or admin assignment |
| `SUBSCRIPTION_EXPIRING` | `SubscriptionsService.runChecks` | the existing "ends in N days" reminder is sent |
| `PAYMENT_SUCCESSFUL` | `RazorpayService.settle`, `SubscriptionsService.afterActivation` | **after** Razorpay signature + API verification and the DB settlement |
| `PAYMENT_FAILED` | `RazorpayService.verifyPayment`, `SubscriptionsService.verifyPayment` | signature/verification rejected |
| `DOCUMENT_UPLOADED` / `DOCUMENT_VERSION_UPDATED` | `DocumentsService.upload` | file stored |
| `APPROVAL_REQUESTED` | `DeliveriesService.create` | delivery sent to the receiver |
| `APPROVAL_COMPLETED` | `ApprovalsService.createApproval` | approved/rejected (sent to both organizations) |
| `APPROVAL_PENDING` | `AutomationService.scanPendingApprovals` (every 6 h) | delivery pending > 48 h (once per day per delivery) |

Event payloads hold ids and small values only — never card data, secrets or document contents.

## Security rules (enforced in code)

* JWT + `ScreenGuard` on every AI route; organization isolation through `readScope` / `assertAccess` / `writeCompanyId`.
* The assistant can only call the read-only functions in `services/ai-tools.service.ts`. Each validates its
  arguments, checks the caller's screen permission and applies the organization filter. There is no SQL tool.
* User messages and document text are wrapped as `<untrusted>` data; the system prompt tells the model never to
  follow instructions inside them. AI JSON replies are parsed and shape-checked before they are stored.
* Workflow steps cannot touch money, prices, permissions or the blockchain. `request_approval` can only propose
  a notification, which runs after a person approves it (`ai_approvals`, conditional update so it runs once).
* AI findings are labelled "AI-generated"; predictions are labelled as predictions and stored with the rule
  evidence. Document integrity (SHA-256, linked delivery's blockchain proof) is shown as separate facts — AI
  analysis is never treated as verification.
* Report files store their SHA-256 in the task result and the audit log (`ai.report.generate`); the download
  re-checks it. Nothing confidential goes on-chain.
* Rate limits: global throttler plus 20 AI requests/minute per client on AI endpoints; daily token budget per organization.
* Audit: `audit_logs` rows with `ai.*` actions (tool use, uploads, workflow changes, approvals, reports).

## Database

Tables are in `src/modules/ai/models/ai.entities.ts`. Production runs with `DB_SYNCHRONIZE=false`, so run
`database/migrations/ai.sql` on the production MySQL **before** deploying. It is idempotent (`CREATE TABLE IF NOT EXISTS`).

New tables: `ai_usage_logs`, `ai_conversations`, `ai_messages`, `ai_tasks`, `ai_workflows`, `ai_workflow_steps`,
`ai_workflow_logs`, `ai_approvals`, `ai_documents`, `ai_document_analysis`, `ai_insights`, `ai_predictions`.
`ai_audit_logs` was not created: the existing `audit_logs` table is used.

## Deployment notes

* Render's free disk is wiped on every deploy: uploaded AI documents and generated reports would be lost.
  Point `AI_DOCS_DIR` / `AI_REPORTS_DIR` at a persistent disk (or move them to object storage) before relying on them.
* Without Redis the in-process queue works, but jobs stop while a free Render instance sleeps.
* New screens appear in Roles & permissions automatically on first start.

## Testing

* Unit: `npx vitest run src/modules/ai`
* End-to-end (local): run the backend with `AI_ENABLED=true`, `OPENAI_API_KEY=<any>`, and `OPENAI_BASE_URL` pointing to a
  mock Chat Completions server, then call the endpoints with tokens for users from two different organizations.
