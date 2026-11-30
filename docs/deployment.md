# Deployment (Stage 10) — free

Live at **https://ict-trading-intelligence.onrender.com** (Render, Frankfurt).

Everything runs on free plans: no card, no subscription.

| Piece | Service | Free plan limits that matter |
| --- | --- | --- |
| App (API + web) | Render web service, free instance | 512 MB memory; sleeps after 15 min without requests (about a minute to wake); 750 instance hours a month **shared by all free services in the workspace** — going over suspends all of them for the rest of the month |
| Database | Neon Postgres, free project | 1 GB storage, 100 compute-hours a month, compute sleeps after 5 min idle; no time limit |
| Keep-awake | GitHub Actions (public repository) | Scheduled runs can be delayed by a few minutes; schedules pause after 60 days without repository activity |
| Market data | Deriv public WebSocket | No key |
| Calendar | Fed/ECB/BoE/BoJ schedules, BLS and BEA files, BLS API | No key; BLS API 25 requests a day |

Render's free Postgres is deleted 30 days after creation, which is why the database is on Neon.

## How it is put together

```
Browser ──HTTPS──▶ Render edge ──▶ web app (Next.js, public port)
                                      │  /api/* forwarded inside the service
                                      ▼
                                   API (Fastify, 127.0.0.1:4001) ──▶ Neon Postgres
                                      └──▶ Deriv WebSocket, official calendar files
```

- `scripts/start.mjs` starts both processes in one service (one free instance instead of two). If either stops, both stop and Render restarts the service.
- The API listens on localhost only. The browser only talks to the web app, so the session cookie is first-party and httpOnly.
- The API is bundled into one file (`apps/api/dist/server.mjs`) at build time.
- Measured memory under a 10,000-bar backtest: about 212 MB (API) + 113 MB (web), within 512 MB.

## Keeping the database asleep

Neon's free compute only costs nothing while it sleeps, and 100 compute-hours a month is about 400 hours awake at the smallest size. The API is built to let it sleep:

- reads (settings, risk profile, trades, validations, calendar, notifications) are cached in memory, with every write passing through, so the cache is always correct (single instance);
- bars for the "feed down" fallback are stored at most every 30 minutes per series;
- sessions are signed cookies, so there is no session table to check.

## Keep-awake schedule

`.github/workflows/keep-awake.yml` calls `/api/health` every 10 minutes from 07:00 to 22:50 Botswana time, Monday to Friday (about 350 hours a month). Outside those hours the service sleeps; the first visit then takes about a minute. Alerts only run while it is awake.

To change the hours, edit the `cron` line (it is in UTC). To stop it, disable the workflow in the repository's Actions tab.

## Settings (Render → service → Environment)

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Neon connection string. Without it the app runs on in-memory storage and loses data on every restart. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH` | Sign-in. A password changed in Settings overrides the hash. |
| `SESSION_SECRET` | Signs session cookies. Changing it signs everyone out. |
| `API_URL`, `API_PORT` | Internal address of the API (`http://127.0.0.1:4001`). |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Optional free Telegram alerts. |
| `ANTHROPIC_API_KEY` | Optional and paid. Without it the AI analyst gives the engine summary. |

## Security

- Content-Security-Policy (same-origin only), HSTS, X-Frame-Options DENY, nosniff, Referrer-Policy, Permissions-Policy.
- Argon2id password hashing; changing the password signs out every other session.
- Login limited to 5 attempts per 15 minutes per address; all routes limited to 600 requests a minute per address.
- Client addresses: only the local web app is a trusted proxy, so faked forwarding headers are ignored.
- Server errors return a generic message; details go to the logs, which leave out cookies and auth headers.
- `pnpm audit`: no known vulnerabilities at release.

## Redeploying

Every push to `main` builds and deploys automatically (a build takes a few minutes and counts toward Render's free build minutes).
