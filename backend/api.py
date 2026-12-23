"""FastAPI application for BOB — Brain On Brief."""

import base64
import binascii
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse

import server as core


logger = logging.getLogger("bob.api")
app = FastAPI(title="BOB — Brain On Brief", version="1.0.0")


@app.exception_handler(HTTPException)
async def api_error_response(_request: Request, error: HTTPException):
    return JSONResponse(
        {"error": error.detail},
        status_code=error.status_code,
        headers=error.headers,
    )


def account_for(request: Request):
    protected = auth_required()
    identity = core.session_identity(request) if protected else None
    if protected and identity is None:
        raise HTTPException(status_code=401, detail="Sign in to continue.")
    return identity


async def read_json(request: Request, max_size=core.MAX_REQUEST_SIZE):
    try:
        length = int(request.headers.get("content-length", "0"))
    except ValueError as error:
        raise HTTPException(status_code=400, detail="Invalid request length.") from error
    if length < 1 or length > max_size:
        raise HTTPException(status_code=413, detail=f"Request body must be between 1 byte and {max_size // 1000} KB.")
    try:
        payload = json.loads(await request.body())
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise HTTPException(status_code=400, detail="Request body must be valid UTF-8 JSON.") from error
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Request body must be a JSON object.")
    return payload


def stored_list(loader, account_id, lock):
    with lock:
        return loader(account_id)


def auth_required():
    return core.accounts_enabled() or bool(os.environ.get("SECONDBRAIN_ACCESS_TOKEN"))


def set_session_cookie(response, session):
    response.set_cookie(
        "sb_session",
        session,
        path="/",
        httponly=True,
        secure=core.secure_cookie_enabled(),
        samesite="lax",
        max_age=60 * 60 * 24 * 30,
    )


def client_address(request: Request):
    # Render's edge sets CF-Connecting-IP; elsewhere the header could be forged, so it is ignored.
    if os.environ.get("RENDER") and request.headers.get("cf-connecting-ip"):
        return request.headers["cf-connecting-ip"]
    return request.client.host if request.client else "unknown"


def enforce_rate_limit(key, limit, window, message):
    wait = core.rate_limit_wait(key, limit, window)
    if wait:
        minutes = max(1, -(-wait // 60))
        raise HTTPException(
            status_code=429,
            detail=f"{message} Try again in {minutes} minute{'s' if minutes != 1 else ''}.",
            headers={"Retry-After": str(wait)},
        )


def sign_in_failure(reason):
    response = RedirectResponse(f"/?signin_error={reason}", status_code=303)
    response.delete_cookie("sb_oauth_state", path="/api/auth", httponly=True, secure=core.secure_cookie_enabled(), samesite="lax")
    return response


def create_oauth_redirect():
    state = secrets.token_urlsafe(32)
    nonce = secrets.token_urlsafe(32)
    with core.OAUTH_STATES_LOCK:
        now = time.time()
        for old_state, value in list(core.OAUTH_STATES.items()):
            if value["expires_at"] <= now:
                core.OAUTH_STATES.pop(old_state, None)
        core.OAUTH_STATES[state] = {"nonce": nonce, "expires_at": now + 600}
    params = urllib.parse.urlencode({
        "client_id": os.environ["GOOGLE_CLIENT_ID"],
        "redirect_uri": os.environ["GOOGLE_REDIRECT_URI"],
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "nonce": nonce,
        "prompt": "select_account",
    })
    response = RedirectResponse(f"https://accounts.google.com/o/oauth2/v2/auth?{params}")
    response.set_cookie(
        "sb_oauth_state",
        state,
        path="/api/auth",
        httponly=True,
        secure=core.secure_cookie_enabled(),
        samesite="lax",
        max_age=600,
    )
    return response


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    if request.url.path == "/service-worker.js":
        response.headers["Service-Worker-Allowed"] = "/"
        response.headers["Cache-Control"] = "no-cache"
    return response


@app.on_event("startup")
async def initialize_services():
    oauth_keys = ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI")
    missing = [key for key in oauth_keys if not os.environ.get(key)]
    if missing and len(missing) < len(oauth_keys):
        message = f"Google Sign-In is only partly configured. Missing or empty: {', '.join(missing)}."
        if not core.password_login_enabled():
            raise RuntimeError(message)
        logger.warning("%s Continuing with email sign-in only.", message)
    if (os.environ.get("RENDER") or os.environ.get("REQUIRE_GOOGLE_AUTH") == "1") and not core.accounts_enabled():
        raise RuntimeError("Set DATABASE_URL to enable accounts before exposing this service publicly.")
    if core.google_oauth_enabled() and not core.database_enabled():
        raise RuntimeError("DATABASE_URL is required when Google Sign-In is enabled.")
    if core.database_enabled():
        core.initialize_database()
    if os.environ.get("ENABLE_REMINDER_SCHEDULER", "1") == "1":
        import threading
        threading.Thread(target=core.reminder_loop, name="bob-reminders", daemon=True).start()


@app.on_event("shutdown")
async def close_services():
    core.close_chroma_stores()


@app.get("/health")
async def health():
    return {"ok": True, "service": "bob-api"}


@app.get("/api/auth/google")
async def google_login():
    if not core.google_oauth_enabled():
        raise HTTPException(status_code=404, detail="Google sign-in is not configured.")
    return create_oauth_redirect()


@app.get("/api/auth/callback")
async def google_callback(request: Request):
    if not core.google_oauth_enabled():
        raise HTTPException(status_code=404, detail="Google sign-in is not configured.")
    state = request.query_params.get("state", "")
    code = request.query_params.get("code", "")
    with core.OAUTH_STATES_LOCK:
        pending = core.OAUTH_STATES.pop(state, None)
    if (not state or not code or state != core.cookie_value(request, "sb_oauth_state")
            or not pending or pending["expires_at"] <= time.time()):
        return sign_in_failure("expired")
    try:
        token_request = urllib.request.Request(
            "https://oauth2.googleapis.com/token",
            data=urllib.parse.urlencode({
                "code": code,
                "client_id": os.environ["GOOGLE_CLIENT_ID"],
                "client_secret": os.environ["GOOGLE_CLIENT_SECRET"].strip(),
                "redirect_uri": os.environ["GOOGLE_REDIRECT_URI"],
                "grant_type": "authorization_code",
            }).encode("utf-8"),
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            method="POST",
        )
        with urllib.request.urlopen(token_request, timeout=15) as result:
            token_payload = json.loads(result.read().decode("utf-8"))
        id_token = token_payload.get("id_token")
        if not isinstance(id_token, str):
            raise ValueError("Google did not return an ID token.")
        claims = core.verify_google_id_token(id_token, pending["nonce"])
        session = core.create_user_session(core.create_google_user(claims))
    except urllib.error.HTTPError as error:
        try:
            reason = json.loads(error.read().decode("utf-8")).get("error", "unknown")
        except (OSError, ValueError, AttributeError):
            reason = "unknown"
        logger.error("Google token exchange failed: HTTP %s, %s", error.code, reason)
        if error.code == 401 or reason == "invalid_client":
            logger.error("Check GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET: Google does not accept this pair.")
            return sign_in_failure("google_unavailable")
        return sign_in_failure("google_failed")
    except (OSError, ValueError, RuntimeError, urllib.error.URLError, json.JSONDecodeError):
        logger.exception("Google sign-in failed")
        return sign_in_failure("google_failed")
    except ImportError as error:
        raise HTTPException(status_code=500, detail="Install the Google authentication dependency from requirements.txt.") from error
    response = RedirectResponse("/")
    set_session_cookie(response, session)
    response.delete_cookie("sb_oauth_state", path="/api/auth", httponly=True, secure=core.secure_cookie_enabled(), samesite="lax")
    return response


@app.post("/api/auth/signup", status_code=201)
async def sign_up(request: Request):
    if not core.password_login_enabled():
        raise HTTPException(status_code=404, detail="Email sign-up is not available.")
    limit_key = ("signup", client_address(request))
    enforce_rate_limit(limit_key, 10, 3600, "Too many sign-up attempts.")
    payload = await read_json(request)
    try:
        email, password = core.validate_credentials(payload)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    name = payload.get("display_name", "")
    if not isinstance(name, str) or len(name.strip()) > 60:
        raise HTTPException(status_code=400, detail="Your name must be at most 60 characters.")
    core.record_rate_event(limit_key)
    user_id = await run_in_threadpool(core.create_password_user, email, password, name.strip() or email.split("@")[0])
    if user_id is None:
        raise HTTPException(status_code=409, detail="This email already has an account. Sign in instead.")
    response = JSONResponse({"authenticated": True}, status_code=201)
    set_session_cookie(response, await run_in_threadpool(core.create_user_session, user_id))
    return response


@app.post("/api/auth/signin")
async def sign_in(request: Request):
    if not core.password_login_enabled():
        raise HTTPException(status_code=404, detail="Email sign-in is not available.")
    payload = await read_json(request)
    try:
        email, password = core.validate_credentials(payload)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    address = client_address(request)
    limits = (
        (("signin", address, email), core.LOGIN_MAX_ATTEMPTS),
        (("signin", address), 40),
    )
    for key, limit in limits:
        enforce_rate_limit(key, limit, core.LOGIN_LOCKOUT_SECONDS, "Too many sign-in attempts.")
    user_id = await run_in_threadpool(core.authenticate_password_user, email, password)
    if user_id is None:
        for key, _limit in limits:
            core.record_rate_event(key)
        raise HTTPException(status_code=401, detail="That email or password isn't correct.")
    response = JSONResponse({"authenticated": True})
    set_session_cookie(response, await run_in_threadpool(core.create_user_session, user_id))
    return response


@app.get("/api/auth/status")
async def auth_status(request: Request):
    identity = core.session_identity(request) if auth_required() else None
    return {
        "required": auth_required(),
        "authenticated": identity is not None if auth_required() else True,
        "provider": "account" if core.accounts_enabled() else "access_code" if auth_required() else "local",
        "google": core.google_oauth_enabled(),
        "password": core.password_login_enabled(),
        "guest_chat": core.guest_chat_enabled(),
    }


@app.post("/api/auth/login")
async def login(request: Request):
    secret = os.environ.get("SECONDBRAIN_ACCESS_TOKEN", "")
    if not secret:
        return {"authenticated": True}
    client_ip = request.client.host if request.client else "unknown"
    now = time.time()
    attempts, last_attempt = core.LOGIN_ATTEMPTS.get(client_ip, (0, 0))
    elapsed = now - last_attempt
    if attempts >= core.LOGIN_MAX_ATTEMPTS and elapsed < core.LOGIN_LOCKOUT_SECONDS:
        retry_after = max(1, int(core.LOGIN_LOCKOUT_SECONDS - elapsed))
        raise HTTPException(
            status_code=429,
            detail="Too many sign-in attempts. Your workspace is temporarily locked.",
            headers={"Retry-After": str(retry_after)},
        )
    payload = await read_json(request)
    supplied = payload.get("access_token")
    if not isinstance(supplied, str) or not hmac.compare_digest(supplied, secret):
        core.LOGIN_ATTEMPTS[client_ip] = (
            attempts + 1 if now - last_attempt < core.LOGIN_LOCKOUT_SECONDS else 1,
            now,
        )
        raise HTTPException(status_code=401, detail="That access code isn't correct.")
    core.LOGIN_ATTEMPTS.pop(client_ip, None)
    token = secrets.token_urlsafe(32)
    with core.SESSIONS_LOCK:
        core.SESSIONS[token] = now + 60 * 60 * 24 * 30
    response = JSONResponse({"authenticated": True})
    response.set_cookie(
        "sb_session",
        token,
        path="/",
        httponly=True,
        secure=core.secure_cookie_enabled(),
        samesite="strict",
        max_age=60 * 60 * 24 * 30,
    )
    return response


@app.post("/api/auth/logout")
async def logout(request: Request):
    token = core.session_cookie(request)
    if core.accounts_enabled() and token:
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        with core.db_connect() as connection:
            connection.execute("DELETE FROM bob_sessions WHERE token_hash = %s", (token_hash,))
    else:
        with core.SESSIONS_LOCK:
            core.SESSIONS.pop(token, None)
    response = JSONResponse({"logged_out": True})
    response.delete_cookie("sb_session", path="/", httponly=True, secure=core.secure_cookie_enabled(), samesite="lax")
    return response


@app.get("/api/config")
async def get_config(request: Request):
    if not core.guest_chat_enabled():
        account_for(request)
    return {
        "model_enabled": bool(os.environ.get("OPENAI_API_KEY")),
        "push_ready": core.push_ready(),
        "vapid_public_key": core.vapid_public_key(),
        "email_ready": core.email_ready(),
        "sms_ready": core.sms_ready(),
        "whatsapp_ready": core.whatsapp_ready(),
    }


@app.get("/api/apps")
async def get_app_catalog(request: Request):
    if not core.guest_chat_enabled():
        account_for(request)
    return {"apps": core.APP_CATALOG}


@app.get("/api/profile")
async def get_profile(request: Request):
    account_id = account_for(request)
    return core.load_profile(account_id) or {
        "display_name": "", "email": "", "notification_email": "", "phone_number": "",
        "messaging_consent": False,
        "notifications": {"push": True, "email": False, "sms": False, "whatsapp": False},
        "google_connected": False,
    }


@app.post("/api/profile")
async def update_profile(request: Request):
    account_id = account_for(request)
    if not account_id or not core.database_enabled():
        raise HTTPException(status_code=400, detail="Profile updates require a signed-in account.")
    payload = await read_json(request)
    try:
        profile = core.validate_profile_update(payload, core.load_profile(account_id))
        return core.save_profile(account_id, profile)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except RuntimeError as error:
        logger.exception("Could not save profile")
        raise HTTPException(status_code=500, detail=str(error)) from error


@app.get("/api/notes")
async def get_notes(request: Request):
    account_id = account_for(request)
    try:
        return {"notes": stored_list(core.load_notes, account_id, core.NOTES_LOCK)}
    except (OSError, RuntimeError) as error:
        logger.exception("Could not load notes")
        raise HTTPException(status_code=500, detail=str(error)) from error


@app.post("/api/notes", status_code=201)
async def create_note(request: Request):
    account_id = account_for(request)
    payload = await read_json(request)
    title, content = payload.get("title"), payload.get("content")
    space, source = payload.get("space", "Personal"), payload.get("source", "manual")
    if not isinstance(title, str) or not title.strip() or len(title) > 120:
        raise HTTPException(status_code=400, detail="Title must be between 1 and 120 characters.")
    if not isinstance(content, str) or not content.strip() or len(content) > 500_000:
        raise HTTPException(status_code=400, detail="Note content must be between 1 and 500,000 characters.")
    if not isinstance(space, str) or len(space) > 80:
        raise HTTPException(status_code=400, detail="Space must be a string of at most 80 characters.")
    if not isinstance(source, str) or len(source) > 255:
        raise HTTPException(status_code=400, detail="Source must be a string of at most 255 characters.")
    note = {
        "id": str(uuid4()), "title": title.strip(), "content": content.strip(),
        "space": space.strip() or "Personal", "source": source.strip() or "manual",
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    try:
        with core.NOTES_LOCK:
            notes = core.load_notes(account_id)
            notes.insert(0, note)
            core.save_workspace_list(account_id, "notes", core.NOTES_FILE, notes)
    except (OSError, RuntimeError) as error:
        logger.exception("Could not save note")
        raise HTTPException(status_code=500, detail=str(error)) from error
    return note


@app.get("/api/tasks")
async def get_tasks(request: Request):
    account_id = account_for(request)
    try:
        return {"tasks": stored_list(core.load_tasks, account_id, core.TASKS_LOCK)}
    except (OSError, RuntimeError) as error:
        logger.exception("Could not load tasks")
        raise HTTPException(status_code=500, detail=str(error)) from error


@app.post("/api/tasks", status_code=201)
async def create_task(request: Request):
    account_id = account_for(request)
    payload = await read_json(request)
    title = payload.get("title")
    space = payload.get("space", "Personal")
    notes = payload.get("notes", "")
    estimate = payload.get("estimated_minutes")
    domain = payload.get("domain", "personal")
    priority = payload.get("priority", "normal")
    if not isinstance(title, str) or not title.strip() or len(title) > 180:
        raise HTTPException(status_code=400, detail="Task must have a title of 1 to 180 characters.")
    if not isinstance(space, str) or len(space) > 80:
        raise HTTPException(status_code=400, detail="Space must be a string of at most 80 characters.")
    if not isinstance(notes, str) or len(notes) > 20_000:
        raise HTTPException(status_code=400, detail="Task notes must be at most 20,000 characters.")
    if domain not in ("personal", "workspace"):
        raise HTTPException(status_code=400, detail="Task domain must be personal or workspace.")
    if priority not in ("low", "normal", "high", "urgent"):
        raise HTTPException(status_code=400, detail="Task priority must be low, normal, high, or urgent.")
    if estimate is not None and (isinstance(estimate, bool) or not isinstance(estimate, int) or not 1 <= estimate <= 1440):
        raise HTTPException(status_code=400, detail="Estimated minutes must be between 1 and 1,440.")
    try:
        task = {
            "id": str(uuid4()), "title": title.strip(), "space": space.strip() or "Personal",
            "domain": domain, "notes": notes.strip(),
            "remind_at": core.parse_reminder(payload.get("remind_at")),
            "due_at": core.parse_reminder(payload.get("due_at")),
            "priority": priority, "estimated_minutes": estimate, "reminder_sent": False,
            "reminder_sent_channels": [],
            "done": False, "subtasks": [], "attachments": [],
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
        with core.TASKS_LOCK:
            tasks = core.load_tasks(account_id)
            tasks.insert(0, task)
            core.save_workspace_list(account_id, "tasks", core.TASKS_FILE, tasks)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except (OSError, RuntimeError) as error:
        logger.exception("Could not save task")
        raise HTTPException(status_code=500, detail=str(error)) from error
    return task


def validate_subtasks(subtasks):
    if not isinstance(subtasks, list) or len(subtasks) > 100:
        raise ValueError("A task can have up to 100 subtasks.")
    for subtask in subtasks:
        if not isinstance(subtask, dict) or not isinstance(subtask.get("title"), str) or not subtask["title"].strip() or len(subtask["title"]) > 180:
            raise ValueError("Each subtask must have a title of 1 to 180 characters.")
        for key, maximum in (("notes", 20_000), ("app_name", 80), ("app_url", 2048)):
            value = subtask.get(key, "")
            if not isinstance(value, str) or len(value) > maximum:
                raise ValueError("Subtask notes or app details are too long.")
        if "done" in subtask and not isinstance(subtask["done"], bool):
            raise ValueError("Subtask completion must be true or false.")
        if subtask.get("app_url") and not subtask["app_url"].startswith(("https://", "http://")):
            raise ValueError("Subtask app links must use http or https.")


@app.patch("/api/tasks/{task_id}")
async def update_task(task_id: str, request: Request):
    account_id = account_for(request)
    if not re.fullmatch(r"[a-f0-9-]{36}", task_id):
        raise HTTPException(status_code=404, detail="Task route not found.")
    payload = await read_json(request)
    allowed = {"title", "space", "domain", "priority", "notes", "remind_at", "due_at", "done", "subtasks", "estimated_minutes"}
    if not payload or set(payload) - allowed:
        raise HTTPException(status_code=400, detail="Task update contains unsupported fields.")
    if "title" in payload and (not isinstance(payload["title"], str) or not payload["title"].strip() or len(payload["title"]) > 180):
        raise HTTPException(status_code=400, detail="Task title must be between 1 and 180 characters.")
    if "space" in payload and (not isinstance(payload["space"], str) or len(payload["space"]) > 80):
        raise HTTPException(status_code=400, detail="Space must be a string of at most 80 characters.")
    if "domain" in payload and payload["domain"] not in ("personal", "workspace"):
        raise HTTPException(status_code=400, detail="Task domain must be personal or workspace.")
    if "priority" in payload and payload["priority"] not in ("low", "normal", "high", "urgent"):
        raise HTTPException(status_code=400, detail="Task priority must be low, normal, high, or urgent.")
    if "notes" in payload and (not isinstance(payload["notes"], str) or len(payload["notes"]) > 20_000):
        raise HTTPException(status_code=400, detail="Task notes must be at most 20,000 characters.")
    if "done" in payload and not isinstance(payload["done"], bool):
        raise HTTPException(status_code=400, detail="Task completion must be true or false.")
    if "estimated_minutes" in payload and payload["estimated_minutes"] is not None and (
        isinstance(payload["estimated_minutes"], bool) or not isinstance(payload["estimated_minutes"], int)
        or not 1 <= payload["estimated_minutes"] <= 1440
    ):
        raise HTTPException(status_code=400, detail="Estimated minutes must be between 1 and 1,440.")
    try:
        if "subtasks" in payload:
            validate_subtasks(payload["subtasks"])
        if "remind_at" in payload:
            payload["remind_at"] = core.parse_reminder(payload["remind_at"])
        if "due_at" in payload:
            payload["due_at"] = core.parse_reminder(payload["due_at"])
        with core.TASKS_LOCK:
            tasks = core.load_tasks(account_id)
            task = next((item for item in tasks if item.get("id") == task_id), None)
            if task is None:
                raise HTTPException(status_code=404, detail="Task not found.")
            if "remind_at" in payload and payload["remind_at"] != task.get("remind_at"):
                task["reminder_sent"] = False
                task["reminder_sent_channels"] = []
            task.update(payload)
            core.save_workspace_list(account_id, "tasks", core.TASKS_FILE, tasks)
        return task
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except (OSError, RuntimeError) as error:
        logger.exception("Could not update task")
        raise HTTPException(status_code=500, detail=str(error)) from error


def attachment_in_tasks(tasks, attachment_id):
    for task in tasks:
        attachment = next((item for item in task.get("attachments", []) if item.get("id") == attachment_id), None)
        if attachment:
            return task, attachment
    return None, None


@app.post("/api/tasks/{task_id}/attachments", status_code=201)
async def upload_attachment(task_id: str, request: Request):
    account_id = account_for(request)
    if not re.fullmatch(r"[a-f0-9-]{36}", task_id):
        raise HTTPException(status_code=404, detail="Task not found.")
    payload = await read_json(request, core.MAX_ATTACHMENT_REQUEST_SIZE)
    name, encoded = payload.get("name"), payload.get("content_base64")
    content_type = payload.get("content_type", "application/octet-stream")
    if not isinstance(name, str) or not name.strip() or len(name) > 255:
        raise HTTPException(status_code=400, detail="File name must be between 1 and 255 characters.")
    safe_name = re.sub(r"[\x00-\x1f<>:\"/\\|?*]", "_", Path(name).name).strip(" .")
    if not safe_name:
        raise HTTPException(status_code=400, detail="File name is not valid.")
    if not isinstance(encoded, str) or len(encoded) > ((core.MAX_ATTACHMENT_SIZE + 2) // 3) * 4:
        raise HTTPException(status_code=413, detail="Files must be 5 MB or smaller.")
    try:
        file_bytes = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as error:
        raise HTTPException(status_code=400, detail="File data must be valid base64.") from error
    if not file_bytes or len(file_bytes) > core.MAX_ATTACHMENT_SIZE:
        raise HTTPException(status_code=413, detail="Files must be between 1 byte and 5 MB.")
    if not isinstance(content_type, str) or not re.fullmatch(r"[A-Za-z0-9!#$&^_.+-]+/[A-Za-z0-9!#$&^_.+-]+", content_type):
        content_type = "application/octet-stream"
    attachment = {
        "id": str(uuid4()), "name": safe_name[:180], "content_type": content_type,
        "size": len(file_bytes), "created_at": datetime.now(timezone.utc).isoformat(),
        "stored_name": f"{uuid4()}{Path(safe_name).suffix[:20]}",
    }
    try:
        with core.TASKS_LOCK:
            tasks = core.load_tasks(account_id)
            task = next((item for item in tasks if item.get("id") == task_id), None)
            if task is None:
                raise HTTPException(status_code=404, detail="Task not found.")
            core.store_attachment(account_id, task_id, attachment["stored_name"], file_bytes, content_type)
            task.setdefault("attachments", []).append(attachment)
            try:
                core.save_workspace_list(account_id, "tasks", core.TASKS_FILE, tasks)
            except (OSError, RuntimeError):
                core.remove_attachment(account_id, task_id, attachment["stored_name"])
                raise
    except (OSError, RuntimeError, ValueError) as error:
        logger.exception("Could not save task attachment")
        raise HTTPException(status_code=500, detail=str(error)) from error
    return attachment


@app.get("/api/attachments/{attachment_id}")
async def download_attachment(attachment_id: str, request: Request):
    account_id = account_for(request)
    if not re.fullmatch(r"[a-f0-9-]{36}", attachment_id):
        raise HTTPException(status_code=404, detail="Attachment not found.")
    try:
        tasks = stored_list(core.load_tasks, account_id, core.TASKS_LOCK)
        task, attachment = attachment_in_tasks(tasks, attachment_id)
        if not attachment:
            raise HTTPException(status_code=404, detail="Attachment not found.")
        body = core.read_attachment(account_id, task["id"], attachment["stored_name"])
        fallback = re.sub(r"[^A-Za-z0-9._ -]", "_", attachment["name"]).strip() or "attachment"
        disposition = f"attachment; filename=\"{fallback}\"; filename*=UTF-8''{urllib.parse.quote(attachment['name'])}"
        return Response(body, media_type=attachment["content_type"], headers={"Content-Disposition": disposition, "Cache-Control": "no-store"})
    except FileNotFoundError as error:
        raise HTTPException(status_code=404, detail="Attachment file not found.") from error
    except (OSError, RuntimeError, ValueError) as error:
        logger.exception("Could not read task attachment")
        raise HTTPException(status_code=500, detail=str(error)) from error


@app.delete("/api/attachments/{attachment_id}")
async def delete_attachment(attachment_id: str, request: Request):
    account_id = account_for(request)
    if not re.fullmatch(r"[a-f0-9-]{36}", attachment_id):
        raise HTTPException(status_code=404, detail="Attachment not found.")
    try:
        with core.TASKS_LOCK:
            tasks = core.load_tasks(account_id)
            task, attachment = attachment_in_tasks(tasks, attachment_id)
            if not attachment:
                raise HTTPException(status_code=404, detail="Attachment not found.")
            task["attachments"] = [item for item in task.get("attachments", []) if item.get("id") != attachment_id]
            core.save_workspace_list(account_id, "tasks", core.TASKS_FILE, tasks)
            core.remove_attachment(account_id, task["id"], attachment["stored_name"])
    except (OSError, RuntimeError, ValueError) as error:
        logger.exception("Could not delete task attachment")
        raise HTTPException(status_code=500, detail=str(error)) from error
    return {"deleted": True}


@app.delete("/api/tasks/{task_id}")
async def delete_task(task_id: str, request: Request):
    account_id = account_for(request)
    if not re.fullmatch(r"[a-f0-9-]{36}", task_id):
        raise HTTPException(status_code=404, detail="Task route not found.")
    try:
        with core.TASKS_LOCK:
            tasks = core.load_tasks(account_id)
            remaining = [task for task in tasks if task.get("id") != task_id]
            if len(remaining) == len(tasks):
                raise HTTPException(status_code=404, detail="Task not found.")
            core.save_workspace_list(account_id, "tasks", core.TASKS_FILE, remaining)
    except (OSError, RuntimeError) as error:
        logger.exception("Could not delete task")
        raise HTTPException(status_code=500, detail=str(error)) from error
    return {"deleted": True}


@app.post("/api/push/subscribe", status_code=201)
async def subscribe_push(request: Request):
    account_id = account_for(request)
    payload = await read_json(request)
    endpoint, keys = payload.get("endpoint"), payload.get("keys")
    if not isinstance(endpoint, str) or not endpoint.startswith("https://") or len(endpoint) > 4096:
        raise HTTPException(status_code=400, detail="Push subscription endpoint must be a valid HTTPS URL.")
    if not isinstance(keys, dict) or not all(isinstance(keys.get(key), str) and keys[key] for key in ("p256dh", "auth")):
        raise HTTPException(status_code=400, detail="Push subscription is missing encryption keys.")
    try:
        with core.SUBSCRIPTIONS_LOCK:
            subscriptions = core.load_subscriptions(account_id)
            subscriptions = [item for item in subscriptions if item.get("endpoint") != endpoint]
            subscriptions.append({"endpoint": endpoint, "keys": {"p256dh": keys["p256dh"], "auth": keys["auth"]}})
            core.save_workspace_list(account_id, "subscriptions", core.SUBSCRIPTIONS_FILE, subscriptions)
    except (OSError, RuntimeError) as error:
        logger.exception("Could not save push subscription")
        raise HTTPException(status_code=500, detail=str(error)) from error
    return {"subscribed": True}


@app.post("/api/chat")
async def chat(request: Request):
    account_id = core.session_identity(request) if core.guest_chat_enabled() else account_for(request)
    guest = core.guest_chat_enabled() and account_id is None
    if guest:
        for key, limit in ((("guest-chat", client_address(request)), 30), (("guest-chat",), 400)):
            enforce_rate_limit(key, limit, 600, "Guest chat is busy. Sign in to keep chatting.")
            core.record_rate_event(key)
    payload = await read_json(request)
    query = payload.get("query")
    space = payload.get("space")
    if not isinstance(query, str) or not query.strip() or len(query) > 2000:
        raise HTTPException(status_code=400, detail="Question must be between 1 and 2,000 characters.")
    if space is not None and (not isinstance(space, str) or len(space) > 80):
        raise HTTPException(status_code=400, detail="Space must be a string of at most 80 characters.")
    query = query.strip()
    try:
        history = core.validate_chat_history(payload.get("history", []))
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    try:
        if core.is_current_affairs_query(query):
            answer, sources = core.search_current_affairs(query)
            return {"answer": answer, "sources": sources, "mode": "Recent headlines · Google News"}
        # Guests have no workspace, so nothing saved is ever loaded for them.
        notes = [] if guest else stored_list(core.load_notes, account_id, core.NOTES_LOCK)
        tasks = [] if guest else stored_list(core.load_tasks, account_id, core.TASKS_LOCK)
        task_notes = core.task_note_records(tasks)
        matches = core.retrieve(
            query,
            notes + task_notes + core.app_guide_notes_for_query(query),
            space=space,
            user_id="guest" if guest else account_id,
        )
        answer, mode = core.generate_answer(query, matches, history)
        if mode == "Local app guidance":
            matches = core.app_guidance_matches_for_query(query, matches)
        sources = core.source_references(matches)
        return {"answer": answer, "sources": sources, "mode": mode}
    except (OSError, RuntimeError) as error:
        logger.exception("Chat request failed")
        raise HTTPException(status_code=502, detail=str(error)) from error


@app.get("/{asset_path:path}")
async def static_file(asset_path: str):
    route = "/" + asset_path if asset_path else "/"
    entry = core.STATIC_FILES.get(route)
    if not entry:
        raise HTTPException(status_code=404, detail="Not found.")
    relative, media_type = entry
    path = (core.FRONTEND_DIR / relative).resolve()
    if core.FRONTEND_DIR not in path.parents or not path.is_file():
        raise HTTPException(status_code=404, detail="Not found.")
    return FileResponse(path, media_type=media_type)
