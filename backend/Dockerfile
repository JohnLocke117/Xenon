FROM python:3.14-slim-trixie AS build

COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /bin/

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential libpq-dev \
    && rm -rf /var/lib/apt/lists/*

COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

FROM python:3.14-slim-trixie

WORKDIR /app
ENV PATH="/app/.venv/bin:$PATH"

RUN apt-get update \
    && apt-get install -y --no-install-recommends libpq5 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/.venv ./.venv
COPY . .

RUN groupadd --gid 10001 xenon \
    && useradd --uid 10001 --gid 10001 --no-create-home --no-log-init xenon
USER 10001:10001

EXPOSE 8000
CMD ["python", "main.py"]
