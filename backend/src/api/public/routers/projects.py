"""Expose CRUD for authenticated personal projects."""

from typing import Annotated

from fastapi import APIRouter, Query, Response

from src.api.deps import DbSession
from src.api.models.chat_model import ProjectId
from src.api.models.project_model import ProjectCreate, ProjectPage, ProjectPatch, ProjectView
from src.api.public.deps import PrincipalDep
from src.db.resource_id import parse_resource_id
from src.services import projects

router = APIRouter(prefix="/api/v1/projects", tags=["projects"])


@router.get("")
def list_projects(
    principal: PrincipalDep,
    db: DbSession,
    response: Response,
    cursor: ProjectId | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
) -> ProjectPage:
    """List only the caller's projects."""
    response.headers["Cache-Control"] = "no-store"
    return projects.list_projects(
        db, principal.user_id, parse_resource_id("proj", cursor) if cursor else None, limit
    )


@router.post("", status_code=201)
def create_project(
    body: ProjectCreate, principal: PrincipalDep, db: DbSession, response: Response
) -> ProjectView:
    """Create a project within the caller's account."""
    result = projects.create_project(db, principal.user_id, body)
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    response.headers["Location"] = f"/api/v1/projects/{result.id}"
    return result


@router.get("/{project_id}")
def get_project(
    project_id: str, principal: PrincipalDep, db: DbSession, response: Response
) -> ProjectView:
    """Read project details by ID."""
    response.headers["Cache-Control"] = "no-store"
    return projects.project_view(
        projects.owned_project(db, principal.user_id, projects.project_key(project_id))
    )


@router.patch("/{project_id}")
def patch_project(
    project_id: str, body: ProjectPatch, principal: PrincipalDep, db: DbSession, response: Response
) -> ProjectView:
    """Rename a project or change its instructions."""
    result = projects.patch_project(db, principal.user_id, projects.project_key(project_id), body)
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return result


@router.delete("/{project_id}", status_code=204)
def delete_project(project_id: str, principal: PrincipalDep, db: DbSession) -> Response:
    """Delete a project and keep its conversations in personal scope."""
    projects.delete_project(db, principal.user_id, projects.project_key(project_id))
    db.commit()
    return Response(status_code=204, headers={"Cache-Control": "no-store"})
