# BOB — Brain On Brief

BOB (Brain On Brief) is a personal productivity and knowledge assistant demo. It turns captured thoughts into tasks, app-linked subtasks, notes, due dates, priorities, and reminders. It includes a Knowledge chat, personal/workspace task domains, profile settings, and a dark animated interface. The frontend is served by a FastAPI application; Knowledge chat uses LangChain with Chroma vector retrieval and an OpenAI-compatible chat model when configured.

## Project layout

```text
backend/    FastAPI app (api.py) and core logic (server.py)
frontend/   index.html, app.js, styles.css, PWA files, and assets/
tests/      API tests
scripts/    VAPID key generator
data/       Local JSON storage and keys (created at runtime, never committed)
```

Run the tests with `python -m unittest discover -s tests` (requires `httpx`). Account tests run only when `TEST_DATABASE_URL` points to a disposable PostgreSQL database.

## Run locally

Requires Python 3.10 or newer.

```powershell
python -m pip install -r requirements.txt
python backend/server.py
```

Open [http://127.0.0.1:8765](http://127.0.0.1:8765). FastAPI's interactive endpoint docs are available at [http://127.0.0.1:8765/docs](http://127.0.0.1:8765/docs). Without deployment credentials, the local app stores notes and tasks in JSON under `data/`.

When Neon CLI has populated `.env.local`, run the FastAPI app with those variables using:

```powershell
python -m dotenv -f .env.local run -- python -m uvicorn --app-dir backend api:app --host 127.0.0.1 --port 8765
```

The hosted app reads `DATABASE_URL` from its environment. Email or Google sign-in must also be enabled for each hosted user's notes and tasks to be stored in PostgreSQL; local unauthenticated mode continues to use `data/`.

## Ways to use BOB

- **Guest chat:** hosted visitors can chat without signing in. Guests cannot save or read notes and tasks, and guest chat is rate limited. Set `ENABLE_GUEST_CHAT=0` to turn it off.
- **Email and password:** available when `DATABASE_URL` is set on a hosted service. Passwords are stored as salted scrypt hashes. Emails are not verified and there is no password reset yet. Set `ENABLE_PASSWORD_LOGIN=0` to turn it off, or `1` to try it locally.
- **Google:** optional, and appears when all three `GOOGLE_*` settings are present. Set `ENABLE_GOOGLE_LOGIN=0` to hide it without removing them. A Google account and an email account with the same address stay separate.

## Demo features and boundaries

- Create tasks with a personal or workspace domain, a topic space, due date/time, estimated duration, priority, and reminder.
- Tasks are ordered by explicit priority and due-time urgency. In chat, try: `I have 90 minutes left. What should I focus on?`
- Ask `What should I focus on today?` or `Suggest my to-do list` for an ordered list with a start and end time for each task, planned between 8 AM and 10 PM. Nothing changes unless you choose **Use suggested times**, which sets reminders. The RAG context also includes task status, priority, due date, and estimate so grounded answers can use those details.
- For an optional time plan, ask `I have 90 minutes available. Suggest a schedule for my tasks.` BOB proposes local start times from task estimates (using 25 minutes when no estimate is set). Choose **Use suggested times** to set reminders, or **Keep as suggestions** to leave tasks unchanged; accepting suggestions never changes task due dates.
- Capture tasks and notes in either the Home chat or Knowledge chat. Supported action examples include `Create a task to plan my launch in Canva`, `Add a subtask design draft to Plan my launch in Figma`, `Update task Plan my launch notes: ...`, and `Complete task Plan my launch`.
- When a conversation sounds like an intention or an idea, BOB can offer to prefill a task instead of silently saving it. The user reviews priority, deadline, estimate, and reminder before confirming; a detected app is linked as an openable subtask after save.
- Ask for recent headlines in chat. BOB fetches Google News RSS results for those queries and links the headlines. The search query is sent to Google News; results are headlines, not a verified news summary.
- BOB supports casual conversation, brain teasers, reflective listening, task organization, and starter workflows for the built-in apps. It is an AI thought partner, not a therapist or crisis service; it does not diagnose or replace professional care.
- With no AI provider configured, local replies cover greetings, a small set of supportive/intellectual prompts, app starter workflows, and note retrieval. Open-ended factual synthesis requires an OpenAI-compatible API key; AI output is not guaranteed accurate.
- Chat transcripts are saved locally in the browser, separately for the Home and Knowledge chats and scoped by signed-in account. When a model is configured, up to 8 recent messages are sent with a chat request for conversational context; transcripts are not saved as server-side chat history.
- The first launch of an app shows its known free/paid status and an official information link. Prices and plan features can change; verify them on the linked vendor page.
- App shortcuts open web URLs in a new tab. They do not sign in to, create content in, or control third-party apps.
- Voice dictation and read-aloud use browser capabilities. The browser's available voices vary.

## LangChain chat answers

Keep the provider key in the server environment, not in source control. With a key, the chat endpoint indexes relevant saved note/task/app-guide chunks in a per-account Chroma collection, retrieves matching context, and sends only those excerpts, the user's question, and up to 8 recent turns through a LangChain prompt/model chain. The local Chroma index is rebuildable from the account's notes and tasks. Without a key, BOB uses local keyword retrieval, app starter guidance, and a small set of local conversation replies. The default OpenAI-compatible provider is OpenAI; `OPENAI_BASE_URL` can point to another compatible service. For embeddings, `OPENAI_EMBEDDING_MODEL` defaults to `text-embedding-3-small`; `OPENAI_EMBEDDING_BASE_URL` can override the embedding endpoint if it differs from the chat endpoint. LangChain and retrieval improve grounding but cannot guarantee factual accuracy.

```powershell
$env:OPENAI_API_KEY = "your-api-key"
$env:OPENAI_MODEL = "gpt-4o-mini"
$env:OPENAI_BASE_URL = "https://api.openai.com/v1"
python backend/server.py
```

When enabled, BOB sends the question and relevant saved note/task excerpts to that provider. Do not store sensitive information unless you have reviewed the provider's data terms. Current-affairs requests use Google News RSS separately and do not rely on the model for live news.

### Using Google Gemini

Set `GEMINI_API_KEY` (from [Google AI Studio](https://aistudio.google.com/apikey)) and leave `OPENAI_API_KEY` empty; if both are set, OpenAI is used. BOB calls Gemini through its OpenAI-compatible endpoint with `gemini-3.5-flash-lite` for chat and `gemini-embedding-001` for retrieval. Override these with `GEMINI_MODEL` and `GEMINI_EMBEDDING_MODEL`. Google's free tier is rate limited, and Google uses free-tier content to improve its products, so do not store sensitive information in notes or tasks.

## Render deployment

The included `render.yaml` deploys the FastAPI app and serves the bundled frontend from the same origin, so the browser's `/api/...` requests need no separate CORS or frontend-host configuration.

1. Create a Render PostgreSQL database and a web service from this repository's `render.yaml`. Use the repository root as the service root directory.
2. Set `DATABASE_URL` to the database's internal connection URL. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI` in the web service environment; the callback URL must be `https://YOUR-SERVICE.onrender.com/api/auth/callback` and must also be authorized in the Google OAuth client. The Google settings are optional; `DATABASE_URL` is required.
3. Set `GEMINI_API_KEY` or `OPENAI_API_KEY` to enable LangChain + Chroma answers. It is optional; without it, chat still searches saved content locally. Never put keys in the repository.
4. Optional reminder delivery: set `RESEND_API_KEY` and `RESEND_FROM_EMAIL` for email, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_PHONE_NUMBER` for SMS, plus `TWILIO_WHATSAPP_FROM` for WhatsApp. Set these only in the host's secret environment. Resend currently lists a free transactional tier (3,000 emails/month, 100/day); Twilio SMS and WhatsApp are usage-priced and may incur charges. Configure and verify the sender/domain in each provider before enabling those channels. Background phone push also requires HTTPS and VAPID keys (`SECONDBRAIN_VAPID_PUBLIC_KEY`, `SECONDBRAIN_VAPID_PRIVATE_KEY`, and `SECONDBRAIN_VAPID_SUBJECT`); generate the pair with `py scripts/generate_vapid_keys.py` and keep the private key only in host secrets.
5. Deploy and verify `https://YOUR-SERVICE.onrender.com/health`, Google sign-in, saving a note, and asking the Knowledge chat a question about it.

Render's local filesystem is ephemeral. PostgreSQL persists account notes and tasks; Chroma is a rebuildable retrieval index. Configure durable object storage before relying on uploaded attachments, otherwise local attachment files may be lost during service replacement or restart. The UI is the app in this repository; it is not automatically synchronized with the separate Figma Make prototype.

## AWS App Runner deployment

The included `Dockerfile` runs FastAPI/Uvicorn on port 8080. The AWS deployment target is App Runner with PostgreSQL (RDS) for account data and private S3 storage for attachments. AWS services can incur charges; review current prices and budgets before creating them. No AWS resources are provisioned by this repository.

1. In one AWS region, create an encrypted RDS PostgreSQL database and a private S3 bucket. Keep S3 Block Public Access enabled.
2. Configure App Runner VPC egress to the RDS VPC. Allow PostgreSQL port 5432 from the App Runner VPC connector's security group only.
3. Give the App Runner instance role least-privilege S3 access (`s3:GetObject`, `s3:PutObject`, and `s3:DeleteObject`) to `arn:aws:s3:::YOUR-BUCKET/task-attachments/*`. BOB requests S3 server-side encryption for uploaded attachments.
4. Build and push the container to ECR using AWS CLI and Docker:

   ```powershell
   $Region = "YOUR_AWS_REGION"
   $Repository = "bob-brain-on-brief"
   $AccountId = aws sts get-caller-identity --query Account --output text
   $Registry = "$AccountId.dkr.ecr.$Region.amazonaws.com"
   aws ecr create-repository --repository-name $Repository --region $Region
   aws ecr get-login-password --region $Region | docker login --username AWS --password-stdin $Registry
   docker build -t $Repository .
   docker tag "${Repository}:latest" "${Registry}/${Repository}:latest"
   docker push "${Registry}/${Repository}:latest"
   ```

5. In App Runner, create a service from that ECR image. Set the container port and health check to `8080` and `/health`. Attach the ECR access role and the instance role from step 3. For this single-process demo, cap App Runner scaling at one instance so its reminder scheduler does not send duplicate pushes.
6. Configure secrets through App Runner/Secrets Manager (never in the image): `DATABASE_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `AWS_S3_BUCKET`, and optionally `OPENAI_API_KEY`, `OPENAI_MODEL`, and `OPENAI_BASE_URL`. Set `REQUIRE_GOOGLE_AUTH=1`, `SECONDBRAIN_SECURE_COOKIE=1`, and `ENABLE_REMINDER_SCHEDULER=1`.
7. After App Runner gives the service a URL (or after configuring a custom domain), set `GOOGLE_REDIRECT_URI` to its exact `/api/auth/callback` URL and add that URL to the Google OAuth client's authorized redirect URIs. Redeploy.
8. Verify Google login/logout, separate-account data isolation, task and subtask updates, app links, S3 attachment upload/download/delete, RAG answers, and `/health`.

The database schema is created at startup. Existing local JSON data is not automatically imported. Chroma's local index can be rebuilt from PostgreSQL; RDS and S3 are the persistent sources of truth. Never commit credentials or paste them into chat.

## Privacy and production readiness

Signed-in accounts have isolated PostgreSQL workspaces. Reminder contact email is separate from the Google sign-in email; changing the Google sign-in account is not supported. Email (Resend), SMS (Twilio), and WhatsApp (Twilio) delivery are optional and require provider secrets plus explicit channel preferences. The app does not verify ownership of entered email addresses or phone numbers, so only enter contacts you control and consent to receive reminders. Reminder messages contain task titles, not task notes or attachments. This demo does **not** implement application-level encryption, team invitations, account recovery, or actual write/control integrations with third-party apps. Do not put highly sensitive information in it. Configure RDS backups and review AWS encryption/retention settings before using real customer data.

The personal/workspace selector separates task categories inside one user's account; it is not a shared team workspace. Due dates and reminders are separate: reminders depend on the app/server being available unless a complete push setup is configured.

## Other integrations

- Email, SMS, and WhatsApp reminders require Resend/Twilio credentials in the server environment and opt-in in Settings.
- Optional app file access uses the file picker; BOB does not scan folders.
- Figma Make remains a separate prototype. The deployable app in this folder is not automatically synchronized with the Figma project.
- The animated dashboard and sign-in mascot uses the original Figma reference, cropped into `frontend/assets/brain-mascot.png`.
