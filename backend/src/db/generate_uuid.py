"""Generate string IDs for tables that predate native UUID storage."""

from src.db.resource_id import ResourcePrefix, format_resource_id, new_resource_id


def new_uuid(prefix: ResourcePrefix) -> str:
    """Generate a canonical typed UUIDv7 for a legacy string column."""
    return format_resource_id(prefix, new_resource_id())
