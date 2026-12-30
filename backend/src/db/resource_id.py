"""Convert typed Xenon resource identifiers to and from native UUIDs."""

from typing import Literal
from uuid import RFC_4122, UUID, uuid7

type ResourcePrefix = Literal["chat", "msg", "run", "user", "pat", "llmc", "cred", "proj"]


def new_resource_id() -> UUID:
    """Generate a UUIDv7 for a new database row."""
    return uuid7()


def format_resource_id(prefix: ResourcePrefix, value: UUID) -> str:
    """Format a native UUID for use at an API boundary."""
    return f"{prefix}_{value.hex}"


def parse_resource_id(prefix: ResourcePrefix, value: str) -> UUID:
    """Require the expected prefix and canonical lowercase UUIDv7 representation."""
    kind, _, suffix = value.partition("_")
    if kind != prefix or len(suffix) != 32:
        raise ValueError(f"Expected a {prefix} resource ID")
    result = UUID(hex=suffix)
    if result.hex != suffix or result.variant != RFC_4122 or result.version != 7:
        raise ValueError(f"Expected a canonical {prefix} UUIDv7")
    return result
