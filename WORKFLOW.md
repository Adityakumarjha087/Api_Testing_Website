# How Orbit works

Orbit is a single Next.js 16 (App Router, React 19) application. The browser UI and the API routes live in the
same project and are deployed together on Vercel. There is no database: request history lives in the browser
(`localStorage`), rate-limit counters live in server memory, and the only external service is the Groq API.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    WB[Workbench<br/>AgentPanel / Studio / HistoryRail]
    LS[(localStorage<br/>history + theme)]
  end

  subgraph "Next.js on Vercel"
    PAGE["/ (page.tsx)<br/>password gate"]
    AG["/api/agent<br/>NDJSON stream"]
    PX["/api/proxy"]
    HL["/api/health"]
    LI["/api/login, /api/logout"]
    LIB["lib: agent loop, http executor,<br/>SSRF guard, assertions, rate limits"]
  end

  GROQ[(Groq chat API)]
  TARGET[(Target API under test)]

  WB -- "goal + chat history" --> AG
  WB -- "single request" --> PX
  WB --> HL
  WB <--> LS
  PAGE --> WB
  AG --> LIB
  PX --> LIB
  LIB -- "tool-calling chat" --> GROQ
  LIB -- "real HTTP request" --> TARGET
  AG -- "step_start / step_result / message / done" --> WB
```

### Agent run, step by step

1. The user types a goal in the agent panel. `Workbench` POSTs the conversation to `/api/agent`.
2. The route checks the session (`requireAuth`) and the per-IP hourly limit, then calls `handleAgent`.
3. `runAgent` (`src/lib/agent.ts`) loops with Groq (at most 8 rounds / 12 requests). The model has one tool,
   `http_request`, whose arguments are validated with zod (`src/lib/schema.ts`).
4. For every tool call the server sends the request itself (`src/lib/http.ts`) after the SSRF check
   (`src/lib/ssrf.ts`), then evaluates the expectations in code (`src/lib/assertions.ts`). The model only gets
   the facts back; it never decides pass/fail.
5. Each event is written to the response as one JSON line (NDJSON). The browser reads it with `readNdjson`
   and renders a `StepCard` per request as it arrives.
6. Finished steps are saved to local history and can be opened in the Request Studio.

The Request Studio skips the model: it POSTs one request to `/api/proxy`, which runs the same executor and
SSRF guard.

## Main components

| Path | Responsibility |
| --- | --- |
| `src/app/page.tsx` | Server entry. Shows `LoginScreen` when `APP_PASSWORD` is set and the cookie is invalid, else `Workbench` |
| `src/app/layout.tsx` | Fonts, metadata, inline theme script (sets the theme before first paint) |
| `src/components/Workbench.tsx` | Client state: turns, studio draft, history, panel switching on mobile, theme toggle in the header |
| `src/components/AgentPanel.tsx`, `StepCard.tsx` | Chat input, suggestions, streamed steps |
| `src/components/Studio.tsx` | Manual request editor and response viewer |
| `src/components/HistoryRail.tsx` | Local request history |
| `src/components/Scene3D.tsx` | Decorative three.js backdrop that reacts to run state |
| `src/components/ThemeToggle.tsx`, `src/lib/theme.ts` | Light/dark theme, stored in `localStorage`, defaults to the OS preference |
| `src/lib/handlers.ts` | Request parsing and responses for the agent and proxy routes |
| `src/lib/agent.ts` | System prompt, tool definition, tool-calling loop |
| `src/lib/http.ts` | Sends a request with time (20 s) and size (2 MB) caps, re-checks every redirect |
| `src/lib/ssrf.ts` | Blocks link-local / metadata addresses always and private addresses in production |
| `src/lib/assertions.ts` | Status, timing and JSON-path checks |
| `src/lib/auth.ts` | Optional shared-password gate, signed session cookie, login failure limiter |
| `src/lib/ratelimit.ts` | In-memory per-IP limits for agent runs and proxy requests |
| `src/lib/history.ts` | `localStorage` history store used with `useSyncExternalStore` |

## Data

- No database. History (`orbit.history.v1`, max 60 entries) and the theme choice (`orbit.theme`) are stored in
  the visitor's browser.
- Rate-limit and login-failure counters are kept in memory per server instance and reset on cold start.

## External services

- **Groq** (`groq-sdk`) for the tool-calling model. Only the agent needs it; the studio works without a key.
- Whatever API the user tests: requests are made server-side from the Vercel function.

## Local setup

```bash
npm install
cp .env.example .env.local   # add GROQ_API_KEY
npm run dev                  # http://localhost:3000
```

## Tests and checks

```bash
npm test            # Vitest: assertions, SSRF guard, HTTP executor, agent loop, handlers, auth, rate limits, client libs
npm run typecheck   # tsc --noEmit
npm run lint        # ESLint (next config)
npm run build       # production build
```

The tests use fakes for Groq and for network calls, so they need no key and no network.

## Deployment

Vercel, Next.js preset, root directory `.`. Pushing to `main` triggers a production deployment. Two Vercel
projects are connected to this repository and both deploy on every push:

- `api-qa-bot` → https://api-qa-bot.vercel.app (the link used in the README and the repo About)
- `orbit-api-lab` → https://orbit-api-lab.vercel.app

`GET /api/health` reports whether a Groq key is configured, the model in use and whether private addresses are
allowed.

## Environment variables

Names only; see `.env.example` and the README for what each one does.

- `GROQ_API_KEY`
- `GROQ_MODEL`
- `APP_PASSWORD`
- `AGENT_RUNS_PER_HOUR`
- `PROXY_REQUESTS_PER_MINUTE`
- `ALLOW_PRIVATE_NETWORK`
