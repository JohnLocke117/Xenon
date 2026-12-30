"""Serve Xenon with migrations and account deletion retries."""

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from alembic.config import Config
from fastapi import APIRouter, Depends, FastAPI
from fastapi.exceptions import RequestValidationError
from sqlalchemy.exc import SQLAlchemyError

from alembic import command
from src.api.internal.routers.auth import router as auth_router
from src.api.internal.routers.pats import router as pats_router
from src.api.public.deps import get_principal
from src.api.public.routers.chat import router as chat_router
from src.api.public.routers.llm import router as llm_router
from src.api.public.routers.projects import router as projects_router
from src.api.public.routers.system import router as system_router
from src.api.public.routers.users import router as users_router
from src.config.settings import settings
from src.exceptions.base import AppException
from src.exceptions.handlers import (
    app_exception_handler,
    unhandled_exception_handler,
    validation_exception_handler,
)
from src.services.chat_runs import recover_expired_runs
from src.services.deletion import retry_pending
from src.utils.logging import setup_logging

logger = logging.getLogger(__name__)


async def generation_worker() -> None:
    """Release abandoned generation leases during FastAPI lifespan."""
    while True:
        try:
            await asyncio.to_thread(recover_expired_runs)
        except SQLAlchemyError:
            logger.exception("Could not recover expired generation runs")
        await asyncio.sleep(settings.llm.llm_checkpoint_seconds)


async def deletion_worker() -> None:
    """Retry pending account removals without blocking API requests."""
    while True:
        await asyncio.to_thread(retry_pending)
        await asyncio.sleep(settings.config.auth.sweep_seconds)


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    """Tie recovery tasks to the lifetime of the application."""
    async with asyncio.TaskGroup() as tasks:
        deletion = tasks.create_task(deletion_worker())
        generation = tasks.create_task(generation_worker())
        try:
            yield
        finally:
            deletion.cancel()
            generation.cancel()


app = FastAPI(openapi_url=None, lifespan=lifespan)

# Add the Exception Handlers (in order)
app.add_exception_handler(AppException, app_exception_handler)
app.add_exception_handler(RequestValidationError, validation_exception_handler)
app.add_exception_handler(Exception, unhandled_exception_handler)


app.include_router(auth_router, prefix="/auth")
app.include_router(pats_router, prefix="/auth")
business_router = APIRouter(prefix="/api/v1", dependencies=[Depends(get_principal)])

business_router.include_router(system_router)
business_router.include_router(users_router)
app.include_router(business_router)
app.include_router(chat_router)
app.include_router(llm_router)
app.include_router(projects_router)


def main() -> None:
    """Migrate the configured database before accepting requests."""
    command.upgrade(Config(str(Path(__file__).with_name("alembic.ini"))), "head")
    setup_logging("INFO")
    server = settings.config.server
    uvicorn.run(app, host=server.host, port=server.port, access_log=True, log_config=None)


if __name__ == "__main__":
    main()
