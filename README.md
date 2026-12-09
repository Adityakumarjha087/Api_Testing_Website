<!-- Project overview and setup instructions for Orbit API lab. -->
# Orbit — AI API test lab

**Live:** https://api-qa-bot.vercel.app

Describe an API test in plain language. A Groq-hosted model plans the requests, the app
sends them for real, checks the responses itself and reports what passed.

## Screenshots

| Light | Dark |
| --- | --- |
| ![Orbit in the light theme](docs/screenshots/desktop-light.png) | ![Orbit in the dark theme](docs/screenshots/desktop-dark.png) |

| Request Studio with a response | Mobile (390 px) |
| --- | --- |
| ![Request Studio showing a 200 response](docs/screenshots/studio-light.png) | <img src="docs/screenshots/mobile-light.png" alt="Orbit on a phone" width="260"> |

The header has a sun/moon button to switch themes; the first visit follows the OS setting.

See [WORKFLOW.md](WORKFLOW.md) for the architecture, request flow diagram, deployment and environment variables.

## Setup

```bash
npm install
cp .env.example .env.local   # then put your Groq key in it
npm run dev                  # http://localhost:3000
```

| Variable | Required | Meaning |
| --- | --- | --- |
| `GROQ_API_KEY` | yes (for the agent) | Key from https://console.groq.com/keys |
| `GROQ_MODEL` | no | Any Groq chat model with tool use. Default `openai/gpt-oss-120b` |
| `APP_PASSWORD` | no | Shared password. When set, the page and every API route require it (7-day session cookie) |
| `AGENT_RUNS_PER_HOUR` | no | Agent runs per visitor (IP) per hour. Default 10 in production, off in dev; `0` disables |
| `PROXY_REQUESTS_PER_MINUTE` | no | Studio requests per visitor per minute. Default 30 in production, off in dev; `0` disables |
| `ALLOW_PRIVATE_NETWORK` | no | Allow requests to localhost / private IPs. Default: on in dev, off in production |

The Request Studio works without a key; only the agent needs one.

## How it works

1. You type a goal ("check that GET /users/1 returns 200 and has an email").
2. `/api/agent` runs a tool-calling loop with Groq. The model calls one tool, `http_request`,
   with the request and optional expectations (status, timing, JSON path checks).
3. The server sends the request (`src/lib/http.ts`), evaluates the expectations in code
   (`src/lib/assertions.ts`) and hands the facts back to the model. Pass/fail is never decided by the model.
4. Progress streams to the browser as NDJSON, so each step appears while it runs.
5. Any step can be opened in the Request Studio to edit and resend by hand. Every request is kept in
   local history (browser storage).

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server |
| `npm run build` / `npm start` | Production build / serve |
| `npm test` | Unit and handler tests (Vitest) |
| `npm run typecheck` | TypeScript |
| `npm run lint` | ESLint |

## Layout

```
src/app/api/agent    streaming agent endpoint
src/app/api/proxy    single request for the studio
src/app/api/health   reports whether a key is configured
src/lib              agent loop, HTTP executor, SSRF guard, assertions, history, helpers
src/components       Workbench, AgentPanel, StepCard, Studio, HistoryRail, Scene3D (three.js)
tests                Vitest suites
```

## Safety notes

The server fetches URLs on the user's behalf, so it blocks link-local/metadata addresses always and
private addresses in production, re-checks every redirect hop, caps response size (2 MB) and time (20 s).
Visitors are rate limited per IP address. The counters are kept in server memory, so on a platform that runs several
instances each instance counts separately; use a shared store (e.g. Redis) if you need a hard cap.
If you deploy this publicly and want it private, set `APP_PASSWORD`: without it anyone who can reach the site can spend your Groq quota.
