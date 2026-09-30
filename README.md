# Raksha-Setu

Closed-group messaging for defence personnel with HQ-verified onboarding.

## Prerequisites (macOS)

- Node.js 22 LTS: `brew install node@22`
- Docker Desktop for Mac (Apple Silicon build), opened and running

## First-time setup

1. Copy the backend environment template and fill in local non-secret settings. Do **not** commit this file:

   ```sh
   cp backend/.env.example backend/.env
   ```

2. For local Docker development, no database password is required: Docker Compose provides an internal Postgres connection using local development trust authentication. Set `CORS_ORIGINS` in `backend/.env` to the frontend origin you will use, for example `http://localhost:5173`. Set `JWT_SECRET` and `JWT_REFRESH_SECRET` to distinct base64 values containing at least 32 random bytes. Generate each locally with `openssl rand -base64 32`; never commit either value.

3. Start PostgreSQL and the API:

   ```sh
   docker compose up --build
   ```

   Compose waits for Postgres to become healthy, runs Prisma migrations, then exposes the API at `http://localhost:3000`.

4. Verify the API:

   ```sh
   curl -i http://localhost:3000/health
   ```

   Expected response body:

   ```json
   {"status":"ok"}
   ```

5. Stop the stack when finished:

   ```sh
   docker compose down
   ```

   To also delete local database data, run `docker compose down -v`.

## Backend tests

```sh
cd backend
npm install
CORS_ORIGINS=http://localhost:5173 NODE_ENV=test npm test
```

## Security notes

- `.env` files are gitignored. `backend/.env.example` has names only—never place production secrets in tracked files.
- The required `JWT_SECRET` and `JWT_REFRESH_SECRET` are intentionally blank. Before authentication is enabled, fill them with independent values of at least 32 random bytes (for example: `openssl rand -base64 32`).
- The Compose Postgres configuration is development-only and intentionally has no committed password. Do not expose it publicly or reuse it in production.
