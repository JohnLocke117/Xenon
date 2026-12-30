# Xenon Roadmap

Xenon starts with a daily-use LLM workspace and grows into a personal AI and knowledge environment. The [product vision](Vision.md) describes the long-term direction.

**Status.** Complete items are shipped or verified. In progress means a foundation is in use and the remaining work is listed explicitly. Planned work is queued. Exploratory work depends on what product needs and experiments justify.

| Stage | Product milestone | Status |
| --- | --- | --- |
| 0 | Application Foundations | Complete |
| A | Mature LLM Workspace | In progress |
| B | Knowledge Workspace | Planned |
| C | Intelligent Knowledge | Planned |
| D | Research Workspace | Planned |
| E | Memory & Personalization | Planned |
| F | Creation Workspace | Planned |
| G | Agent Platform | Planned |
| H | Advanced AI Infrastructure | Exploratory |

Stages can overlap. Files precede knowledge ingestion, project instructions precede advanced memory, and minimal tool execution and durable runs can land before the research features that depend on them.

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

**Stage 0 — Complete.** Project bootstrap, authentication, CI/CD, the initial Project Halo deployment and initial Compass Design Kit integration.

- [x] Integrate the published Compass UI library into Xenon’s chat, search, settings and authentication experience. The web app uses `@johnlocke117/compass-ui` 0.4.0. Subsequent design and accessibility work continues in A-P6 and A-P7.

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

**Status: Complete.** Project Halo setup, CI/CD and the initial Xenon deployment to K3s are complete. The milestones below preserve the delivery checklist.

### Milestone 1 — Verify the LAN cluster

**Verified on 18 December 2026**

- [x] The `project-halo` context reaches a single Ready K3s node at `192.168.50.102`, running `linux/amd64`. The node has 12 allocatable CPU cores and approximately 14.5 GiB of allocatable RAM.
- [x] CoreDNS, Metrics Server, the Local Path Provisioner, Traefik and ServiceLB are running. Traefik is the default ingress controller and its HTTP and HTTPS listeners are reachable on the LAN address.
- [x] The default storage class is `local-path`, with `WaitForFirstConsumer` binding and a `Delete` reclaim policy.
- [x] Confirm Argo CD is absent. No application workloads, persistent volumes or claims were present during the inspection.

**Cluster preparation**

- [x] Choose where PostgreSQL will run and where its backups will be stored.
- [x] Create a test PVC and consuming pod. Verify the claim binds and storage supports read and write.
- [x] Choose LAN DNS names for the UI, API and Keycloak. Point them at Traefik and configure certificates trusted by LAN clients and any pods that call those endpoints.
- [x] Verify a LAN client can reach a test HTTPS ingress with certificate validation enabled.
- [x] Verify outbound access from the cluster to GitHub, GHCR and the registries used by PostgreSQL, Keycloak and Nginx.
- [x] Install Argo CD, verify it is healthy and confirm it can read the chosen GitOps repository.

**Delivery decisions**

- [x] Choose LAN hostnames and a certificate approach, such as an internal CA or certificates for a controlled domain using DNS validation.
- [x] Choose PostgreSQL hosting and off-node backup storage. Node-local `local-path` is available for the initial single-node deployment.
- [x] Choose the Argo CD installation and access model. A standard non-HA installation with initial port-forward access is one option.
- [x] Choose the GitOps repository and its read and write access model.
- [x] Choose SonarQube hosting, the Trivy failure threshold and GHCR package visibility for the later release pipeline.

Local ARM64 and cluster-targeted `linux/amd64` image build verification is complete.

**Checkpoint** — Kubernetes is reachable, a test PVC binds, a LAN client reaches a test HTTPS ingress, and Argo CD is ready to register the GitOps repository.

### Milestone 2 — Prepare Xenon for Kubernetes

- [x] Add a Kustomize base and LAN overlay for the Next.js UI, FastAPI, Nginx gateway and Keycloak. Add persistent PostgreSQL and its bootstrap configuration if hosting it in the cluster.
- [x] Mount the LAN `config.yaml` and inject credentials from Kubernetes Secrets. Replace Compose-only hostnames and the Nginx Docker resolver with Kubernetes Service addresses.
- [x] Route LAN traffic to the UI, Nginx API gateway and Keycloak. Keep PostgreSQL, FastAPI and the Keycloak admin endpoint private.
- [x] Configure Keycloak for the LAN with its exact HTTPS issuer, login and registration callbacks, logout URLs and production realm settings. Remove any obsolete development test client from existing realms. Verify the HTTPS endpoints required by Xenon's production settings.
- [x] Configure PostgreSQL bootstrap ahead of Alembic, give migrations a single owner, and add private startup and readiness probes that need no user credentials.
- [x] Render and validate the overlay against the cluster API.

**Checkpoint** — The overlay renders and passes server-side dry run. Service addresses, TLS settings, probe paths, Secret references and database startup order are accounted for.

### Milestone 3 — Publish the first images to GHCR

- [x] Set up GHCR packages for FastAPI and Next.js and grant the publishing workflow `packages: write`.
- [x] Add a manually dispatchable release workflow and run it against `main`. Run the existing backend checks, web checks and Compose authentication integration suite against the release commit.
- [x] Configure SonarQube analysis for backend and web and make the quality gate fail the release when it fails.
- [x] Build both Docker images for the cluster architecture. Scan the built images with Trivy and fail the release at the agreed severity threshold.
- [x] Push the scanned images using commit-SHA tags and record both digests. Provision cluster pull credentials if the packages are private.

**Checkpoint** — One workflow run passes all gates, publishes both images from the same commit, and produces two immutable digests that K3s can pull.

### Milestone 4 — Deploy the first release through Argo CD

- [x] Create the GitOps repository, grant Argo CD read access and register the Xenon Application against the LAN overlay.
- [x] Commit both image digests to the LAN overlay and sync manually. Verify migrations complete and Argo CD reports `Synced` and `Healthy`.
- [x] From a LAN client, verify HTTPS, registration, login and logout. Create a personal access token, use it against the API gateway, revoke it and verify the API rejects it.
- [x] Verify data persists across pod restarts and test the backup and restore procedure for both databases.

**Checkpoint** — The first digest-pinned release serves real LAN traffic through the Argo CD Application and passes the smoke checks.

### Milestone 5 — Automate promotion from main

- [x] Run the release workflow on every push to `main`, including merges. Keep pull-request checks and require the branch protection checks before merge.
- [x] After both images publish, commit both digests in one GitOps update. Guard promotion so a slower, older run cannot supersede a newer release.
- [x] Enable Argo CD automated sync for the LAN overlay.
- [x] Verify a test merge runs the full pipeline, updates GitOps and reaches `Synced` and `Healthy` with the expected digests. Verify a failed gate leaves the deployed revision in place.
- [x] Record and exercise rollback by reverting the GitOps commit with a schema-compatible image pair.

**Checkpoint** — A passing merge updates the running application without a manual sync. A failed release leaves the live revision in place, and a Git revert restores the previous compatible image pair.


---

## Stage A — Mature LLM Workspace

The core chat workflow includes streaming, editing, regeneration, and branch switching. Chat runs use the account’s active LLM configuration in both the dashboard and the public API. OpenRouter powers cloud chat, and the mock adapter supports local development. [Core Chat Workflow](../Engineering/Core-Chat-Workflow.md)

### A.1 — Basic chat experience

- [x] Dashboard chat interface with saved conversations and paginated history.
- [x] SSE streaming through Next.js and FastAPI.
- [x] Markdown, code, mathematics and table rendering.
- [x] Persistent chats, messages and generation runs in PostgreSQL.
- [x] Typed UUIDv7 identifiers and a resource registry for chat ownership.
- [x] Conversation management with create, reopen, rename, archive, restore and permanent delete.
- [x] Stop generation, save partial replies and recover interrupted runs.
- [x] Retry an uncertain submission without creating a duplicate turn.
- [x] Create conversations and submit streaming turns programmatically through the public API with a personal access token.
- [x] Verify persistence, streaming, cancellation, branching, and deletion with PostgreSQL and end-to-end tests.
- [x] Regenerate a reply, including a failed or stopped reply, on a new branch.
- [x] Edit an earlier user message and stream a new reply while retaining the original conversation path.
- [x] Start rendering edited and regenerated replies from the visible shared history, then reload the saved path when streaming ends.

### A.2 — Model interoperability

- [x] OpenRouter cloud chat and a development-only mock adapter through a unified provider interface. Each run records its effective configuration.
- [x] Responsive configuration cards in Settings, an Add configuration action, a shared dialog for creating and editing, and confirmed deletion.
- [x] Show the active configuration in Settings, activate or deactivate it from its card, and switch configurations from the chat composer. Switching is paused while a response is in progress.
- [x] Search the OpenRouter model catalog or enter a model ID manually. Show available capabilities, context and output limits, and pricing in the form.
- [x] Configure temperature and maximum output tokens where supported.
- [x] Bring your own OpenRouter API key, test the connection, and replace saved keys. Xenon encrypts saved keys on the server.
- [ ] Additional cloud providers and local model support (A-P4).

### A.3 — Advanced conversations

- [x] Persist conversations as message trees with a selected leaf.
- [x] Switch versions beside a message and reopen the last viewed continuation after a reload.
- [x] Make branch switching safe to retry and restore keyboard focus after a switch.
- [x] Advance saved branch positions on ordinary sends through an index on chat and leaf.
- [x] Search titles and saved message text in PostgreSQL, with snippets and an option to include archived chats.
- [x] Jump to matching messages in read-only branch previews, with an explicit action to continue on that branch.
- [x] Bound search and preview work with candidate, page, concurrency, and database limits. Verify indexed search and broad-query handling on synthetic data.
- [x] Personal project CRUD, project chat navigation, moving chats between project and personal scope, and project instructions (A-P2).
- [ ] Evaluate additional organization through folders, tags or collections (A-P2).
- [ ] File and image attachments (A-P3).
- [x] Account custom instructions delivered as system instructions for dashboard and API runs (A-P1).
- [ ] Side-by-side model comparison (A-P6).
- [ ] Conversation import and export (A-P6).
- [ ] Reusable prompt library (A-P6).

### A.4 — Context management

- [x] Assemble bounded model context from the selected conversation path on the server.
- [x] Model-aware context windows and output reservations with explicit local fallbacks (A-P1).
- [x] Conservative input token estimation and budgeting, tracked separately from provider usage (A-P1).
- [x] Keep required inputs and fit recent eligible conversation turns within the estimated token budget (A-P1).
- [ ] Context compression and summarization (future refinement).
- [ ] Context inspection (A-P5).
- [ ] Manual context selection (future refinement).

### A.5 — Usage and observability

- [x] Store run outcomes, measured latency, simulated token counts and mock cost in PostgreSQL.
- [x] Store OpenRouter token usage and cost per run when the provider reports them.
- [x] Persist redacted budget diagnostics and exclusion counts with selected context IDs (A-P1).
- [ ] Surface response latency metrics (A-P5).
- [ ] Request history (A-P5).
- [ ] Usage budgets (A-P5).
- [ ] Developer mode for inspecting requests, responses and assembled context (A-P5).

### Remaining Stage A implementation passes

The existing A.1–A.5 checklist records product capabilities. Use these passes to sequence the remaining work.

| Pass | Status | Scope |
| --- | --- | --- |
| A-P1 — Context engine | Complete | Normalize requests and account system instructions, reserve output, fit recent turns, and record redacted estimates and selection. See the [Context Engine plan](Context-Engine-Plan.md). |
| A-P2 — Projects and organization | In progress | Personal projects, navigation, conversation moves and project instructions are implemented. Evaluate folders, tags or collections based on actual organization needs. Project files, notes, memory, research and artifacts build on this scope in later passes. |
| A-P3 — File infrastructure and attachments | Planned | Add typed owned file resources, metadata, a pluggable binary store and upload/download/list/delete workflows. Define validation, limits, access, preview and orphan cleanup. Add stable file and image parts, project files and capability-aware adapters. Choose storage against Halo capacity and backup constraints. Defer broad extraction and indexing to B/C. |
| A-P4 — Model interoperability | In progress. OpenRouter, mock and account-level configuration are complete. | Add practical direct cloud and local endpoints with encrypted BYOK. Normalize capabilities, parts, stream events, finish reasons, errors, usage and costs. Make unsupported capabilities visible, test provider contracts and evaluate per-chat defaults and overrides. Display provider-exposed reasoning summaries or supported response content where available. |
| A-P5 — Developer experience and usage | In progress. Run settings, selected message IDs and metrics are persisted. | Add run and context inspection, filterable request history, time to first token and throughput where measurable, model/project usage, budgets and alerts. Label missing or estimated usage and cost. Add redacted diagnostics, permission checks, lightweight tracing and evaluation fixtures. |
| A-P6 — Conversation utilities and polish | In progress. The initial Compass UI and selected responsive and accessibility improvements are complete. | Add prompts, branch-aware import/export, temporary chats with explicit retention and model comparisons. Improve keyboard, mobile and recovery flows. Feed reusable patterns back into Compass. Voice is a lower-priority enhancement. |
| A-P7 — Stage validation | Planned | Exercise complete journeys and verify authorization, migrations, retention, backup/restore, cancellation, retries and branches. Validate light and dark themes across viewports. Measure Halo resource usage and verify deployment and rollback compatibility. Update the docs and use Xenon for real tasks to identify remaining limitations. |

**Exit milestone** — Xenon is dependable enough to serve as a primary workspace for everyday conversations, technical exploration and project-specific work.

## Stage B — Knowledge Workspace

- Capture Markdown or rich-text notes, snippets, images, PDFs, papers, URLs, saved conversations and highlights. Keep resources accessible independently of chats.
- Organize a searchable library around projects and appropriate folders, tags, collections and favorites. Add version history, wikilinks, backlinks and explicit relationships.
- Import and export portable Markdown vaults. Introduce extraction and ingestion jobs with status, provenance and reprocessing.

## Stage C — Intelligent Knowledge

- Add chunking, embeddings, full-text and semantic retrieval, hybrid ranking and optional reranking.
- Scope retrieval to authorized resources. Ground answers in source spans with citations and integrate retrieval with the shared context engine.
- Explore related notes, entity extraction, tag suggestions, duplicates and contradictions. Build a knowledge graph from useful explicit and suggested relationships.
- Evaluate retrieval quality, index lifecycle and failure handling.

## Stage D — Research Workspace

- Start with web-assisted chat, safe fetching and extraction, source display and citations.
- Add research plans, iterative evidence gathering, source evaluation, contradiction checks and structured reports.
- Add persistent research sessions, source collections, continuation, topic monitoring and conversion into knowledge. Long-running work needs durable execution and reconnectable progress.

## Stage E — Memory & Personalization

- Start with explicit preferences and memories, then evaluate controlled extraction and suggestions. Make account and project scope, provenance, editing, deletion and retrieved memories visible.
- Provide temporary interactions and controls to disable memory. Keep intentionally captured knowledge distinct from personalization and treat retrieved content as data.
- Add goal tracking, review suggestions, quizzes, study paths and understanding-gap identification.

## Stage F — Creation Workspace

- Add independent artifacts for documents, code, diagrams, tables, structured data, reports and interactive visualizations.
- Link artifacts to chats, projects and knowledge. Support manual and AI-assisted editing, version history, diffs, previews and export.
- Sandbox interactive execution with clear permissions.

## Stage G — Agent Platform

- Start with single-agent tool calling and normalized tool and event contracts. Add built-in tools, MCP configuration and discovery, connectors and a registry. Integrate Grimoire skills.
- Enforce per-user and project permissions, secret isolation, approvals for sensitive actions and audit records.
- Add durable jobs, checkpoints, cancellation and reconnectable events. Build scheduled agents and workflows once those foundations work. Evaluate A2A and external agents later.

## Stage H — Advanced AI Infrastructure

- Explore capability-aware routing, local inference, model serving, prompt caching and performance optimization.
- Use evaluations, benchmarks and deeper observability to test quantization, batching, KV caching and distributed inference.
- Consider standalone Rust inference or runtime components when experiments demonstrate a need.

## Engineering principles

Keep the modular monolith and distinguish the application, shared LLM harness and inference layer at the module boundary. Reuse the resource registry, message parts, run records and adapters. Start with PostgreSQL and evaluate pgvector when semantic retrieval is introduced. Design durable execution before long-running product features need it.

Scope access and retrieval, bound requests, encrypt credentials, redact diagnostics and require approval for sensitive actions. Use Halo capacity and day-to-day product needs to guide infrastructure. Develop shared design patterns in Compass, using Penpot for substantial UX work when useful. Maintain Xenon’s own API, migration and release documentation alongside any Atlas or Grimoire integrations. See [High-Level Architecture](../Engineering/High-Level-Architecture.md).
