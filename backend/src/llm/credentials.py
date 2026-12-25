"""Encrypt and authorize LLM credentials before use by a provider."""

from __future__ import annotations

import base64
import secrets
from typing import TYPE_CHECKING, Protocol
from uuid import UUID

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.orm import Session, undefer

from src.db.models.llm import LLMCredential
from src.db.resource_id import new_resource_id
from src.llm.provider import ProviderError

if TYPE_CHECKING:
    from src.config.settings import Secrets


def key_unavailable() -> ProviderError:
    """Avoid surfacing encryption or secret details in an API response."""
    return ProviderError(503, "credential_unavailable", "The saved API key could not be used.")


def storage_unavailable() -> ProviderError:
    """Report a server setup issue without exposing the encryption setting."""
    return ProviderError(
        503,
        "credential_unavailable",
        "Xenon’s API key storage is not configured. Ask your administrator to check the backend.",
    )


def validate_api_key(key: SecretStr) -> None:
    """Only accept a bounded, printable ASCII bearer token."""
    value = key.get_secret_value()
    if not value or len(value) > 512 or any(not 33 <= ord(char) <= 126 for char in value):
        raise ProviderError(422, "invalid_api_key", "Enter a valid API key without spaces.")


class CredentialStore(Protocol):
    """Keep the physical credential store out of provider adapters."""

    def create(self, owner: str, name: str, provider: str, key: SecretStr) -> UUID: ...
    def resolve(self, owner: str, provider: str, credential_id: UUID) -> tuple[SecretStr, int]: ...
    def replace(self, owner: str, provider: str, credential_id: UUID, key: SecretStr) -> None: ...
    def delete(self, owner: str, provider: str, credential_id: UUID) -> None: ...


class PostgresCredentialStore:
    """Read and write encrypted credentials in the caller's transaction."""

    def __init__(self, db: Session, settings: Secrets) -> None:
        self.db = db
        self.settings = settings

    def cipher(self) -> AESGCM:
        key = self.settings.LLM_CREDENTIAL_KEY
        if key is None:
            raise storage_unavailable()
        try:
            raw = base64.b64decode(key.get_secret_value(), validate=True)
            if len(raw) != 32:
                raise ValueError
            return AESGCM(raw)
        except ValueError:
            raise storage_unavailable() from None

    @staticmethod
    def aad(row: LLMCredential) -> bytes:
        return f"xenon:llm:{row.id.hex}:{row.owner_id}:{row.provider}".encode()

    def seal(self, row: LLMCredential, key: SecretStr) -> None:
        validate_api_key(key)
        nonce = secrets.token_bytes(12)
        ciphertext = self.cipher().encrypt(
            nonce, key.get_secret_value().encode("ascii"), self.aad(row)
        )
        row.nonce = nonce
        row.ciphertext = ciphertext
        row.key_version = self.settings.LLM_CREDENTIAL_KEY_VERSION

    def create(self, owner: str, name: str, provider: str, key: SecretStr) -> UUID:
        row = LLMCredential(id=new_resource_id(), owner_id=owner, name=name, provider=provider)
        self.seal(row, key)
        self.db.add(row)
        return row.id

    def lookup(
        self, owner: str, provider: str, credential_id: UUID, *, encrypted: bool = False
    ) -> LLMCredential:
        query = select(LLMCredential).where(
            LLMCredential.id == credential_id,
            LLMCredential.owner_id == owner,
            LLMCredential.provider == provider,
        )
        if encrypted:
            query = query.options(undefer(LLMCredential.ciphertext), undefer(LLMCredential.nonce))
        row = self.db.scalar(query)
        if row is None:
            raise key_unavailable()
        return row

    def resolve(self, owner: str, provider: str, credential_id: UUID) -> tuple[SecretStr, int]:
        row = self.lookup(owner, provider, credential_id, encrypted=True)
        if row.key_version != self.settings.LLM_CREDENTIAL_KEY_VERSION:
            raise key_unavailable()
        try:
            clear = self.cipher().decrypt(row.nonce, row.ciphertext, self.aad(row)).decode("ascii")
        except InvalidTag, ValueError:
            raise key_unavailable() from None
        return SecretStr(clear), row.version

    def replace(self, owner: str, provider: str, credential_id: UUID, key: SecretStr) -> None:
        row = self.lookup(owner, provider, credential_id)
        self.seal(row, key)
        row.version += 1

    def delete(self, owner: str, provider: str, credential_id: UUID) -> None:
        self.db.delete(self.lookup(owner, provider, credential_id))
