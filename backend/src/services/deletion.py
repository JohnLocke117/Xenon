"""Recoverable deletion using a transactionally recorded intent."""

import json
import logging
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from src.config.settings import settings
from src.db.session import SessionLocal
from src.exceptions.exceptions import ForbiddenError

cfg = settings.config.auth
logger = logging.getLogger(__name__)


def require_active(db: Session, user_id: str) -> None:
    """Apply the account barrier to both provisioning and business requests."""
    if db.scalar(text("SELECT 1 FROM account_deletion WHERE user_id=:id"), {"id": user_id}):
        raise ForbiddenError("Account deletion pending")


def remove_identity(subject: str) -> None:
    """Delete only the identity resolved from the stored local account."""
    realm = quote(cfg.realm, safe="")
    data = urlencode(
        dict(
            grant_type="client_credentials",
            client_id=cfg.management_client,
            client_secret=settings.secrets.KEYCLOAK_MANAGEMENT_CLIENT_SECRET,
        )
    ).encode()
    url = f"{cfg.internal_url}/realms/{realm}/protocol/openid-connect/token"
    with urlopen(url, data=data, timeout=cfg.timeout_seconds) as response:
        token = json.load(response)["access_token"]
    path = f"{cfg.internal_url}/admin/realms/{realm}/users/{quote(subject, safe='')}"
    request = Request(path, headers={"Authorization": f"Bearer {token}"}, method="DELETE")
    try:
        with urlopen(request, timeout=cfg.timeout_seconds) as result:
            if result.status != 204:
                raise ValueError("Unexpected management response")
    except HTTPError as exc:
        if exc.code != 404:
            raise


def complete(db: Session, user_id: str) -> bool:
    """Serialize retries and remove local data after remote confirmation."""
    params = {"id": user_id}
    row = db.execute(
        text("""SELECT u.keycloak_subject,d.attempts FROM account_deletion d
        JOIN users u ON d.user_id=u.user_id WHERE d.user_id=:id
        AND d.next_attempt_at<=now() FOR UPDATE OF d SKIP LOCKED"""),
        params,
    ).first()
    if row is None:
        return False
    try:
        remove_identity(row[0])
    except OSError, ValueError, KeyError, TimeoutError:
        logger.error("Identity removal failed, attempt %d", row[1] + 1)
        db.execute(
            text("""UPDATE account_deletion SET attempts=attempts+1, updated_at=now(),
            next_attempt_at=now()+ :delay * interval '1 second' WHERE user_id=:id"""),
            {**params, "delay": cfg.sweep_seconds * 2 ** min(row[1], 8)},
        )
        db.commit()
        return False
    db.execute(text("DELETE FROM users WHERE user_id=:id"), params)
    db.commit()
    return True


def request_deletion(db: Session, user_id: str) -> bool:
    """Commit session revocation before contacting Keycloak."""
    params = {"id": user_id}
    db.execute(text("SELECT user_id FROM users WHERE user_id=:id FOR UPDATE"), params)
    db.execute(
        text("""INSERT INTO account_deletion(user_id) VALUES (:id)
        ON CONFLICT DO NOTHING"""),
        params,
    )
    db.execute(
        text("""UPDATE bff.web_session SET revoked_at=now() WHERE keycloak_subject=
        (SELECT keycloak_subject FROM users WHERE user_id=:id)"""),
        params,
    )
    db.commit()
    return complete(db, user_id)


def retry_pending() -> None:
    """Process a batch of pending operations after failures or restarts."""
    try:
        with SessionLocal() as db:
            ids = db.scalars(
                text("""SELECT user_id FROM account_deletion
              WHERE next_attempt_at<=now() AND attempts<:limit"""),
                {"limit": cfg.retry_limit},
            ).all()
            for user_id in ids:
                complete(db, user_id)
    except SQLAlchemyError:
        logger.error("Deletion worker database unavailable")
