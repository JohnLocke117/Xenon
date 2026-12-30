"""Manage account-owned projects and their conversation membership."""

from uuid import UUID

from sqlalchemy import Select, select, update
from sqlalchemy.orm import Session

from src.api.models.project_model import (
    ProjectCreate,
    ProjectPage,
    ProjectPatch,
    ProjectSummary,
    ProjectView,
)
from src.db.models.chat import Chat, Project, Resource
from src.db.resource_id import format_resource_id, new_resource_id, parse_resource_id
from src.exceptions.exceptions import NotFoundError
from src.services.resources import lock_active_owner


def project_key(project_id: str) -> UUID:
    """Resolve a canonical project ID or return a resource-shaped error."""
    try:
        return parse_resource_id("proj", project_id)
    except ValueError as exc:
        raise NotFoundError("Project not found") from exc


def owned_projects(user_id: str) -> Select[tuple[Project]]:
    """Scope project queries through the resource registry."""
    return (
        select(Project)
        .join(Resource, Project.id == Resource.id)
        .where(Resource.owner_user_id == user_id, Resource.kind == "project")
    )


def owned_project(db: Session, user_id: str, project_id: UUID) -> Project:
    """Load only a project belonging to the authenticated account."""
    project = db.scalar(owned_projects(user_id).where(Project.id == project_id))
    if project is None:
        raise NotFoundError("Project not found")
    return project


def list_projects(db: Session, user_id: str, cursor: UUID | None, limit: int) -> ProjectPage:
    """Page in stable newest-first order."""
    query = owned_projects(user_id).order_by(Project.id.desc()).limit(limit + 1)
    if cursor is not None:
        query = query.where(Project.id < cursor)
    rows = list(db.scalars(query))
    items = [
        ProjectSummary(id=format_resource_id("proj", project.id), name=project.name)
        for project in rows[:limit]
    ]
    return ProjectPage(items=items, next_cursor=items[-1].id if len(rows) > limit else None)


def project_view(project: Project) -> ProjectView:
    """Project an owned row onto the API contract."""
    return ProjectView(
        id=format_resource_id("proj", project.id),
        name=project.name,
        instructions=project.instructions,
        created_at=project.created_at,
        updated_at=project.updated_at,
    )


def create_project(db: Session, user_id: str, body: ProjectCreate) -> ProjectView:
    """Create a registry entry and project in one transaction."""
    lock_active_owner(db, user_id, exclusive=True)
    project_id = new_resource_id()
    db.add(Resource(id=project_id, owner_user_id=user_id, kind="project"))
    db.flush()
    project = Project(
        id=project_id, name=body.name, instructions=(body.instructions or "").strip() or None
    )
    db.add(project)
    db.flush()
    return project_view(project)


def patch_project(db: Session, user_id: str, project_id: UUID, body: ProjectPatch) -> ProjectView:
    """Serialize settings changes with chat membership and generation admission."""
    lock_active_owner(db, user_id, exclusive=True)
    project = owned_project(db, user_id, project_id)
    if body.name is not None:
        project.name = body.name
    if "instructions" in body.model_fields_set:
        project.instructions = (body.instructions or "").strip() or None
    db.flush()
    return project_view(project)


def delete_project(db: Session, user_id: str, project_id: UUID) -> None:
    """Return conversations to personal scope and remove the project."""
    lock_active_owner(db, user_id, exclusive=True)
    project = owned_project(db, user_id, project_id)
    db.execute(
        update(Chat)
        .where(Chat.project_id == project.id)
        .values(project_id=None, revision=Chat.revision + 1)
    )
    db.delete(db.get_one(Resource, project.id))
