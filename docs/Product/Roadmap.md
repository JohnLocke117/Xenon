# Xenon Roadmap

This document serves as a RoadMap through the lifecycle of this project.

## Release Legend

### Major Release (v2.0)

- Breaking architectural changes
- Large feature sets

### Minor Release (v1.3)

- New backwards-compatible features

### Patch Release (v1.3.1)

- Bug fixes
- Performance improvements
- Documentation

## Product Roadmap

> *System Design*   
>
> Plan and Create Documentation. Includes:
>
> - ✅ Repository Structure
> - ✅ Finalise High Level Architecture
> - ✅ Finalise Coding Practices
> - ✅ Select and Finalise Tech Stack

---

> **v0.0.0**   
>
> *Project Bootstrap*   
>
> **Backend**
>
> - ✅ FastAPI project
> - ✅ Configuration system (Global YAML)
> - ✅ Logging Format
> - ✅ Exception handling + RFC 9457 API Error Details
> - ✅ Docstrings for all Files, Functions, Classes
> - ✅ Health endpoint (GET /health)
> - ✅ Dependency injection structure
>
> **Database**
>
> - ✅ PostgreSQL running
> - ✅ SQLAlchemy configured
> - ✅ Alembic configured
> - ✅ Initial migration working
> - ✅ Database connection established
>
> **Development**
>
> - ✅ Docker Compose
> - ✅ Ruff
> - ✅ mypy
> - ✅ GitHub Actions
>
> **Frontend**
>
> - ✅ NextJS project

---

> **v0.1.0**
>
> **Account management and authentication**
>
> - [x] Keycloak OIDC registration, login and logout with Auth.js
> - [x] Encrypted server-side credentials, refresh and session expiry
> - [x] Verified access JWTs and database-backed application roles
> - [x] Protected health, readiness and self-service profile endpoints
> - [x] Permanent account removal with retry handling
> - [x] Private FastAPI service and Nginx API gateway
> - [x] Development device login for direct API testing
> - [x] Authentication regression tests
>
> **Next pass**
>
> - [ ] Personal access token creation, listing, authentication and revocation
