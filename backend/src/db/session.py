"""
Define PostgreSQL engine and request-scoped Sessions.
The Database URL is read from settings.database_url
"""

from collections.abc import Generator

from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from src.config.settings import settings

# Import the DB URL from the global settings object
DATABASE_URL = settings.database_url

# Create a SQLAlchemy Engine:
engine = create_engine(url=DATABASE_URL, hide_parameters=True)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def get_db() -> Generator[Session]:
    """
    Provide a request-scoped database session

    Yields:
        A SQLAlchemy `Session` bound to the application engine,
        closed when the caller finishes
    """
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
