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
> - [x] Direct API access using personal access tokens
> - [x] Authentication regression tests
>
> - [x] Personal access token creation, listing, authentication and revocation

## K3s delivery roadmap

Deploy Xenon from GitHub `main` to the LAN cluster through Argo CD. Start with a manual sync of images published to GHCR, then automate promotion so each passing release from `main` rolls out both application images together.

### Milestone 1 — Verify the LAN cluster

**Verified on 18 December 2026**

- [x] The `project-halo` context reaches a single Ready K3s node at `192.168.50.102`, running `linux/amd64`. The node has 12 allocatable CPU cores and approximately 14.5 GiB of allocatable RAM.
- [x] CoreDNS, Metrics Server, the Local Path Provisioner, Traefik and ServiceLB are running. Traefik is the default ingress controller and its HTTP and HTTPS listeners are reachable on the LAN address.
- [x] The default storage class is `local-path`, with `WaitForFirstConsumer` binding and a `Delete` reclaim policy.
- [x] Confirm Argo CD is absent. No application workloads, persistent volumes or claims were present during the inspection.

**Still pending**

- [ ] Choose where PostgreSQL will run and where its backups will be stored.
- [ ] Create a test PVC and consuming pod. Verify the claim binds and storage supports read and write.
- [ ] Choose LAN DNS names for the UI, API and Keycloak. Point them at Traefik and configure certificates trusted by LAN clients and any pods that call those endpoints.
- [ ] Verify a LAN client can reach a test HTTPS ingress with certificate validation enabled.
- [ ] Verify outbound access from the cluster to GitHub, GHCR and the registries used by PostgreSQL, Keycloak and Nginx.
- [ ] Install Argo CD, verify it is healthy and confirm it can read the chosen GitOps repository.

**Decisions needed**

- [ ] Choose LAN hostnames and a certificate approach, such as an internal CA or certificates for a controlled domain using DNS validation.
- [ ] Choose PostgreSQL hosting and off-node backup storage. Node-local `local-path` is available for the initial single-node deployment.
- [ ] Choose the Argo CD installation and access model. A standard non-HA installation with initial port-forward access is one option.
- [ ] Choose the GitOps repository and its read and write access model.
- [ ] Choose SonarQube hosting, the Trivy failure threshold and GHCR package visibility for the later release pipeline.

Local image build verification is pending. The Mac uses ARM64, while the cluster requires `linux/amd64`; verify local ARM64 builds and build and test AMD64 images in CI.

**Checkpoint** — Kubernetes is reachable, a test PVC binds, a LAN client reaches a test HTTPS ingress, and Argo CD is ready to register the GitOps repository.

### Milestone 2 — Prepare Xenon for Kubernetes

- [ ] Add a Kustomize base and LAN overlay for the Next.js UI, FastAPI, Nginx gateway and Keycloak. Add persistent PostgreSQL and its bootstrap configuration if hosting it in the cluster.
- [ ] Mount the LAN `config.yaml` and inject credentials from Kubernetes Secrets. Replace Compose-only hostnames and the Nginx Docker resolver with Kubernetes Service addresses.
- [ ] Route LAN traffic to the UI, Nginx API gateway and Keycloak. Keep PostgreSQL, FastAPI and the Keycloak admin endpoint private.
- [ ] Configure Keycloak for the LAN with its exact HTTPS issuer, login and registration callbacks, logout URLs and production realm settings. Remove any obsolete development test client from existing realms. Verify the HTTPS endpoints required by Xenon's production settings.
- [ ] Configure PostgreSQL bootstrap ahead of Alembic, give migrations a single owner, and add private startup and readiness probes that need no user credentials.
- [ ] Render and validate the overlay against the cluster API.

**Checkpoint** — The overlay renders and passes server-side dry run. Service addresses, TLS settings, probe paths, Secret references and database startup order are accounted for.

### Milestone 3 — Publish the first images to GHCR

- [ ] Set up GHCR packages for FastAPI and Next.js and grant the publishing workflow `packages: write`.
- [ ] Add a manually dispatchable release workflow and run it against `main`. Run the existing backend checks, web checks and Compose authentication integration suite against the release commit.
- [ ] Configure SonarQube analysis for backend and web and make the quality gate fail the release when it fails.
- [ ] Build both Docker images for the cluster architecture. Scan the built images with Trivy and fail the release at the agreed severity threshold.
- [ ] Push the scanned images using commit-SHA tags and record both digests. Provision cluster pull credentials if the packages are private.

**Checkpoint** — One workflow run passes all gates, publishes both images from the same commit, and produces two immutable digests that K3s can pull.

### Milestone 4 — Deploy the first release through Argo CD

- [ ] Create the GitOps repository, grant Argo CD read access and register the Xenon Application against the LAN overlay.
- [ ] Commit both image digests to the LAN overlay and sync manually. Verify migrations complete and Argo CD reports `Synced` and `Healthy`.
- [ ] From a LAN client, verify HTTPS, registration, login and logout. Create a personal access token, use it against the API gateway, revoke it and verify the API rejects it.
- [ ] Verify data persists across pod restarts and test the backup and restore procedure for both databases.

**Checkpoint** — The first digest-pinned release serves real LAN traffic through the Argo CD Application and passes the smoke checks.

### Milestone 5 — Automate promotion from main

- [ ] Run the release workflow on every push to `main`, including merges. Keep pull-request checks and require the branch protection checks before merge.
- [ ] After both images publish, commit both digests in one GitOps update. Guard promotion so a slower, older run cannot supersede a newer release.
- [ ] Enable Argo CD automated sync for the LAN overlay.
- [ ] Verify a test merge runs the full pipeline, updates GitOps and reaches `Synced` and `Healthy` with the expected digests. Verify a failed gate leaves the deployed revision in place.
- [ ] Record and exercise rollback by reverting the GitOps commit with a schema-compatible image pair.

**Checkpoint** — A passing merge updates the running application without a manual sync. A failed release leaves the live revision in place, and a Git revert restores the previous compatible image pair.
