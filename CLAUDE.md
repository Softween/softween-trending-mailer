# CLAUDE.md

## Project Overview

Automated daily GitHub Trending email digest. Cloudflare Worker with Cron Trigger sends a daily email with AI-powered summaries of all trending repos (daily/weekly/monthly) and stores them in the D1 database that softween-trending-web reads.

## Commands

```bash
npm install          # Install dependencies
npm run dev          # Local dev with wrangler
npm run deploy       # Deploy to Cloudflare Workers
npm run typecheck    # TypeScript check
npm run test         # Run tests with Vitest
```

## Tech Stack

- Runtime: Cloudflare Workers
- Framework: Hono v4
- AI: Cloudflare Workers AI (Llama 4 Scout - @cf/meta/llama-4-scout-17b-16e-instruct)
- Email: Gmail REST API (service account, domain-wide delegation)
- Testing: Vitest

## Architecture

Cron (04:00 UTC / 07:00 TR) -> Scrape GitHub Trending (3 pages) -> Fetch READMEs -> AI Summarize -> Save snapshot and daily blog post to D1 -> Executive Summary -> Build ONE combined HTML Email -> Send via Gmail to `RECIPIENT_EMAIL`, then to every active subscriber with a personal unsubscribe link

One email per recipient and run (not one per period). Daily repos get full AI cards; weekly and
monthly render as compact rows capped at `COMPACT_LIMIT` so the message stays
under Gmail's ~102KB clipping threshold; if it is still over `MAX_HTML_BYTES`, fewer
daily repos get a full card. A size-guard test enforces this.

HTTP routes:

- 🔴 `GET /trigger` (Bearer `TRIGGER_SECRET`) runs the whole digest. On the deployed Worker it mails every subscriber, so it is not a test call.
- `POST /send-confirm` (Bearer `CONFIRM_SECRET`) mails the opt-in link; softween-trending-web calls it.

## Deploy

A push to `main` typechecks, tests and deploys (`.github/workflows/deploy.yml`); a pull request only runs the checks. CI applies no D1 migrations (`migrations/`).

## Secrets (via wrangler secret put)

GMAIL_CLIENT_EMAIL  - Google service account email
GMAIL_PRIVATE_KEY   - RSA private key
GMAIL_SENDER_EMAIL  - alerts@yourdomain.com
RECIPIENT_EMAIL     - you@example.com (digest recipient)
GITHUB_TOKEN        - GitHub PAT (read-only, public repos)
TRIGGER_SECRET      - Bearer token for GET /trigger
CONFIRM_SECRET      - Bearer token for POST /send-confirm (shared with softween-trending-web)

Optional: PRIORITY_KEYWORDS (repo ranking), PORTFOLIO_PROJECTS (one `id: description` per line, source Doppler `softween-trending/prd`; this repo is public, so never put the list in the source), UNSUBSCRIBE_BASE_URL (default https://trends.softween.com)

## Cloudflare Bindings

AI - Workers AI - Repo summaries
DB - D1 `github-trending-db` - Snapshots, blog posts, subscribers
