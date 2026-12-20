# Core Chat Workflow

This document records the architectural decisions made while building Xenon’s core chat experience.

## Request flow

The Next.js chat page posts a conversation snapshot to the same-origin `/api/chat` route. That route resolves the user’s session and forwards the request to the authenticated FastAPI endpoint at `/api/v1/chat`. FastAPI selects a provider on the server and streams newline-delimited JSON. The browser appends `delta` text as it arrives and handles `done` and `error` events. The same endpoint can also return a complete JSON response.

The transcript lives in the current browser page. **Stop** cancels the request and keeps the reply received so far. Conversation persistence is outside this slice.

## Architectural decisions

| Decision | Why and how |
| --- | --- |
| **shadcn for UI primitives** | Shared buttons, cards, and inputs give chat, settings, and account screens a consistent dark UI. Xenon owns the component source and Tailwind theme tokens. [UI primitives](../../web/src/components/ui) · [Theme](../../web/src/app/globals.css) |
| **Streamdown for assistant Markdown** | Streamdown renders Markdown as each reply accumulates, including unfinished blocks. Its code plugin highlights fenced code, its math plugin renders inline and display equations with KaTeX, and Streamdown renders tables directly. User messages remain plain text. [Chat UI](../../web/src/app/dashboard/chat.tsx) |
| **A backend provider contract** | The mock emits the same normalized events that real providers will implement. It supports deterministic fixtures, configurable streaming delays, and simulated failures without making model API calls. Register a real adapter behind the provider contract, then select it through backend configuration. The web client and streaming format stay the same. [Provider contract](../../backend/src/llm/provider.py) · [Provider selection](../../backend/src/llm/service.py) |

## Local verification

Set `LLM_PROVIDER=mock` and `MOCK_LLM_FIXTURE=mixed` in `backend/.env`, then restart the API. Send a message to verify that Markdown, highlighted code, tables, and equations render during streaming. Use **Stop** to verify that a partial reply stays visible. The mock is opt-in and blocked in production. [Mock configuration and scenarios](../../README.md#local-chat-generation)
