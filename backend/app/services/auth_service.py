import base64
import hashlib
import hmac
import json
import os
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from backend.app.config import settings
from backend.app.db.mongo import db

PBKDF2_ITERATIONS = 200_000
AUTH_COOKIE_NAME = "access_token"
_bearer_scheme = HTTPBearer(auto_error=False)


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def hash_password(password: str) -> str:
    """Hashes a plaintext password using PBKDF2-HMAC-SHA256 with a random 16-byte salt."""
    salt = os.urandom(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${_b64url_encode(salt)}${_b64url_encode(digest)}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verifies a plaintext password against a stored PBKDF2 hash in constant time."""
    try:
        scheme, iter_str, salt_b64, digest_b64 = stored_hash.split("$", 3)
        if scheme != "pbkdf2_sha256":
            return False
        iterations = int(iter_str)
        salt = _b64url_decode(salt_b64)
        expected_digest = _b64url_decode(digest_b64)
        candidate = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
        return hmac.compare_digest(candidate, expected_digest)
    except Exception:
        return False


def create_access_token(user_id: str, email: str) -> str:
    """Creates a signed HMAC-SHA256 session token for the authenticated user."""
    now = int(time.time())
    exp = now + max(1, settings.AUTH_TOKEN_EXPIRE_HOURS) * 3600
    payload = {
        "sub": user_id,
        "email": email,
        "iat": now,
        "exp": exp,
        "jti": uuid.uuid4().hex[:12],
    }
    payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(
        settings.AUTH_SECRET_KEY.encode("utf-8"),
        payload_b64.encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{payload_b64}.{_b64url_encode(sig)}"


def decode_access_token(token: str) -> Optional[Dict[str, Any]]:
    """Validates token signature and expiry; returns payload dict or None."""
    try:
        payload_b64, sig_b64 = token.split(".", 1)
        expected_sig = hmac.new(
            settings.AUTH_SECRET_KEY.encode("utf-8"),
            payload_b64.encode("ascii"),
            hashlib.sha256,
        ).digest()
        provided_sig = _b64url_decode(sig_b64)
        if not hmac.compare_digest(expected_sig, provided_sig):
            return None
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        if int(payload.get("exp", 0)) <= int(time.time()):
            return None
        return payload
    except Exception:
        return None


def sanitize_user(user_doc: Dict[str, Any]) -> Dict[str, Any]:
    """Returns safe public fields for a user document without password hashes."""
    return {
        "id": user_doc["id"],
        "full_name": user_doc.get("full_name", "User"),
        "email": user_doc["email"],
        "created_at": user_doc.get("created_at", datetime.now(timezone.utc).isoformat()),
    }


def register_user(full_name: str, email: str, password: str) -> Dict[str, Any]:
    """Creates a new user account; raises 409 if email already exists."""
    normalized_email = email.strip().lower()
    if db.users.find_one({"email": normalized_email}):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists.",
        )

    now_iso = datetime.now(timezone.utc).isoformat()
    user_doc = {
        "id": f"usr-{uuid.uuid4().hex[:10]}",
        "full_name": full_name.strip(),
        "email": normalized_email,
        "password_hash": hash_password(password),
        "created_at": now_iso,
        "updated_at": now_iso,
    }
    db.users.insert_one(user_doc)
    return sanitize_user(user_doc)


def authenticate_user(email: str, password: str) -> Dict[str, Any]:
    """Validates email & password; raises 401 on mismatch."""
    normalized_email = email.strip().lower()
    user_doc = db.users.find_one({"email": normalized_email})
    if not user_doc or not verify_password(password, user_doc.get("password_hash", "")):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return sanitize_user(user_doc)


def get_current_user(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_bearer_scheme),
) -> Dict[str, Any]:
    """FastAPI dependency that extracts and verifies the authenticated user."""
    token: Optional[str] = None
    if credentials and credentials.scheme.lower() == "bearer":
        token = credentials.credentials
    elif AUTH_COOKIE_NAME in request.cookies:
        token = request.cookies.get(AUTH_COOKIE_NAME)

    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    payload = decode_access_token(token)
    if not payload or not payload.get("sub"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired session token.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    user_doc = db.users.find_one({"id": payload["sub"]})
    if not user_doc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User account not found.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    return sanitize_user(user_doc)
