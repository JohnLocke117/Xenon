# A-P1 — Context Engine

This plan defines A-P1 in the [Xenon roadmap](Roadmap.md). See the [implementation contract](../Engineering/Core-Chat-Workflow.md#context-budgets-and-custom-instructions) for the chosen budgets, settings endpoint and storage behavior.

## Baseline before A-P1

- [Run admission](../../backend/src/services/chat_runs.py) locks the active owner and chat, handles idempotency, chooses an input leaf and snapshots the effective provider configuration before streaming. Regeneration reuses the earlier user input and editing creates a new branch.
- `prepare_run` scans at most 80 ancestors from the input leaf, selects up to 40 eligible messages, skips incomplete assistant replies and persists selected IDs in chronological order. It joins text parts and applies a per-message character cap. Messages are stored as JSONB parts.
- [ChatRequest](../../backend/src/llm/provider.py) accepts user and assistant text. [OpenRouter](../../backend/src/llm/openrouter.py) takes the output cap from configuration. [Model metadata](../../backend/src/llm/metadata.py) exposes nullable context, input and output limits and distinguishes fresh, stale and unavailable catalog results.
- [Run records](../../backend/src/db/models/chat.py) already store effective configuration, selected message IDs, measured timings and provider usage or mock usage. The [generation service](../../backend/src/services/generation.py) executes within the request and persists terminal status for success, failure and cancellation.

## Proposed design

1. Add an account-owned optional instruction string using the existing authenticated settings boundary and owner-deletion lifecycle. Normalize blank values to no instruction and validate a bounded size. Keep saved instructions separate from the conversation tree. Construct system context server-side for both entry points. Resolve instruction settings consistently for each admitted run and preserve idempotent replay of that run. Keep a provenance slot for project instructions later.
2. Extend the internal provider request with system instructions, chronological conversation messages and the effective output budget. Update OpenRouter and mock together and test their mapping. Keep the existing public turn submission, idempotency and SSE contracts. Send a safe terminal problem for a generation rejected after acceptance. If an error can be detected before admission, use the existing HTTP problem format.
3. Resolve model limits for the run's frozen provider and model. Reserve output first using the configured cap or a documented default and the provider/model maximum when known. For a known window, cap input by the smaller of the advertised input limit and the remaining window after output reservation and framing overhead. Count or conservatively estimate instructions, text and adapter framing together. Keep bounded local request limits when metadata is absent or unsupported, record that fallback and preserve normalized provider rejection when the real limit is smaller.
4. Make assembly deterministic for the same branch, configuration and metadata. Reserve required instructions and the current user request, then fit eligible recent history on the selected path and serialize it oldest first. Exclude incomplete assistant replies and preserve coherent turns when dropping history. If the required content cannot fit, return an actionable problem before provider invocation. Retain scan and per-message safety bounds. Resolve catalog I/O outside locked database transactions and preserve cancellation checks and run deadlines.
5. Retain the existing selected-message IDs and add nullable, versioned context metadata for input/output budgets, model-limit source and freshness, counted or estimated input, bounded exclusion reasons and instruction presence or provenance. Keep reported usage in the existing usage fields. Store the minimum diagnostic data needed for A-P5, without credentials or duplicated prompts and transcript bodies. Leave extension points for project context, retrieval, attachments, memory and tools.

## Migration and compatibility

Use additive Alembic changes for optional account instructions and context metadata. Existing accounts should start with blank instructions and old runs should retain their selected IDs and usage with unknown values for the new fields. Review ownership, access, deletion and backup coverage. Keep public run responses compatible and document any new settings endpoint or machine-readable problem code. Plan rollback with both app versions against the additive schema.

## Tests and acceptance

- A long history with valid metadata fits its input and reserved output limits, accounts for system instructions and retains the latest user request. Exact counts and estimates are distinguishable from provider usage.
- The mock and OpenRouter adapters receive the same normalized instruction semantics and their effective output cap. Exercise model switches, missing and stale metadata, provider limits below a configured cap, unsupported instructions and oversized required content, including long Unicode and code inputs.
- Edits and regenerations assemble only their selected branch. Incomplete assistant replies are excluded. Repeated assembly is deterministic, and idempotent replay after a settings change creates no new attempt.
- Both authenticated entry points apply instructions from the correct account. Cover unauthorized settings reads and updates, account deletion, older run rows, credential redaction and the absence of duplicated instruction text in diagnostics.
- Over-budget failures, provider errors, cancellation and interruption reach a valid terminal state or the existing recovery path. Existing dashboard and public API integration tests continue to pass.

## Decisions considered

- Choose supported tokenizers and a fallback estimation method, including framing margins and metadata freshness policy.
- Set the default output reserve, unknown-model safety limits and how explicit caps above a known model limit are reported. Confirm the context policy for aliases and auto-routed models.
- Choose where account settings live, which authenticated clients can edit them and whether instruction version references provide enough reproducibility without retaining old instruction text.
- Decide how to group older turns when fitting history and how much exclusion detail to retain beyond the bounded scan.

Summarization, compression, manual selection and rich context inspection build on the validated budgeting contract. Projects, files and durable execution remain subsequent work.
