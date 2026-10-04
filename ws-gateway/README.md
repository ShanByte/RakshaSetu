# RakshaSetu WebSocket Gateway (`ws-gateway`)

The WebSocket Gateway is the real-time communications layer for RakshaSetu. It manages authenticated persistent WebSocket connections from mobile clients, coordinates end-to-end encrypted message relays, enforces strict replay defenses and rate limits, and persists delivery state in PostgreSQL using least-privilege database roles.

---

## 1. Architecture Overview

- **Protocol**: JSON-framed WebSockets over WebSocket RFC 6455 (`v: 1`).
- **Authentication**: JWT verification (HS256, issuer `raksha-setu`, audience `raksha-setu-api`). Tokens are issued by the backend REST API (`/login`).
- **Replay Defense**: Strictly monotonic per-sender sequence counters enforced in PostgreSQL via `ON CONFLICT (sender_id) DO UPDATE SET last_counter = EXCLUDED.last_counter WHERE sender_counters.last_counter < EXCLUDED.last_counter`.
- **Database Security**: Connects using the restricted `raksha_gateway` role with zero `DELETE` permissions, column-level `UPDATE` restrictions, and denied administrative tables.
- **Scale & Coordination**: PostgreSQL `LISTEN/NOTIFY` pub/sub (`gw_msg`, `gw_kick`) for cross-instance messaging and single-active-socket enforcement.
- **Backpressure & Reliability**: High-water mark buffer drops with `SLOW_CONSUMER` close frames (`4002`), token-bucket rate limiting (`4005`), and periodic undelivered backlog sweep.

---

## 2. macOS Local Setup & Quickstart

### Prerequisites
- **macOS**: macOS 13 (Ventura), 14 (Sonoma), or 15 (Sequoia) on Apple Silicon (M1/M2/M3/M4) or Intel.
- **Node.js**: Node.js >= 22 (LTS recommended, e.g. v22.13+). Check via `node -v`.
- **npm**: npm >= 10. Check via `npm -v`.
- **Docker Desktop**: Docker Desktop for Mac with Docker Engine running.

### Step 1: Environment Configuration
Copy the sample environment file and configure variables:
```bash
cp .env.example .env
```

Key environment variables in `.env`:
| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `3001` | Local port the WebSocket Gateway listens on |
| `NODE_ENV` | `development` | Runtime environment (`development`, `test`, `production`) |
| `DATABASE_URL` | `postgresql://...` | Runtime database connection (uses restricted role in prod) |
| `JWT_SECRET` | *(required)* | Shared HMAC-SHA256 secret (minimum 32 characters) |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated CORS allowed origins |
| `MAX_PAYLOAD_BYTES` | `65536` | Maximum allowed payload frame size (64 KB ceiling) |
| `LOG_LEVEL` | `info` | Logging verbosity (`fatal`, `error`, `warn`, `info`, `debug`, `trace`) |
| `PING_INTERVAL_MS` | `30000` | Heartbeat ping interval |
| `RATE_LIMIT_BURST` | `20` | Token bucket maximum capacity |
| `RATE_LIMIT_PER_SEC` | `10` | Token bucket refill rate |
| `PRE_AUTH_MAX_SOCKETS_PER_IP`| `5` | Maximum concurrent unauthenticated sockets per IP |
| `SWEEP_INTERVAL_MS` | `5000` | Undelivered backlog sweep interval |
| `REDELIVERY_MS` | `10000` | Minimum elapsed time before re-attempting undelivered messages |

### Step 2: PostgreSQL Database Setup
Launch PostgreSQL on loopback (`127.0.0.1`):
```bash
# Start container bound to loopback:
docker run -d \
  --name raksha-postgres \
  -p 127.0.0.1:5432:5432 \
  -e POSTGRES_DB=raksha_setu \
  -e POSTGRES_HOST_AUTH_METHOD=trust \
  postgres:16-alpine

# Apply schema migrations from repo root:
cat ../backend/prisma/migrations/*/*.sql | docker exec -i raksha-postgres psql -U postgres -d raksha_setu

# Provision the least-privilege gateway role:
docker exec -i raksha-postgres psql -U postgres -d raksha_setu < ../db/roles.sql
```

### Step 3: Install & Build
```bash
# Install dependencies
npm install

# Type-check and build TypeScript to dist/
npm run build
```

### Step 4: Run the Gateway
```bash
# Start the production bundle:
npm start

# Or run with tsx for live TypeScript execution:
npx tsx src/server/index.ts
```
The gateway will log:
```json
{"level":30,"port":3001,"msg":"WebSocket Gateway listening"}
```

---

## 3. Testing & Verification

```bash
# Run standard Vitest test suite (63 unit and integration tests; skips Stage 6 real auth when backend is offline):
npm test

# Run dedicated Stage 6 real-login integration against local backend source:
# Provide the backend's key strictly via protected process environment (never inline in command arguments):
REQUIRE_REAL_AUTH="true" npm test tests/stage6-real-login.test.ts

# Run repo-wide plaintext & credential leak scanner:
npm run check:plaintext

# Run dependency vulnerability audit:
npm audit
```

> **Secure Key Provisioning for Dedicated Integration**:
> When running dedicated real-login integration tests against a live local backend, ensure `JWT_SECRET` is set in the protected process environment of the launching shell (matching the backend process). Never pass raw secret values or placeholder strings as inline CLI arguments to avoid exposing credentials in shell history or process tables.
>
> **Target Scope & Verification Boundaries**:
> - **Local Integration (Verified)**: The Stage 6 real-login suite proves end-to-end integration against the checked-out backend source (`backend/`) running locally with zero hardcoded credentials or fallback secrets.
> - **Deployed Shantanu Service (Unverified)**: Deployed staging/production cloud or server instances hosted by Shantanu were not probed and remain **unverified** in this local offline environment.

---

## 4. Connecting via macOS WebSocket Client (`wscat`)

Install `wscat` globally or use `npx`:
```bash
npm install -g wscat
```

1. Connect to the local gateway:
   ```bash
   wscat -c ws://127.0.0.1:3001
   ```

2. Send the authentication handshake frame (obtain token from backend `POST /login`):
   ```json
   {"v":1,"event":"auth","id":"auth-1","payload":{"token":"<GENUINE_JWT_TOKEN>"}}
   ```

3. Gateway responds with acknowledgment:
   ```json
   {"v":1,"event":"auth:ok","id":"auth-1","payload":{"userId":"<USER_ID>"}}
   ```

4. Transmit an encrypted message frame:
   ```json
   {
     "v": 1,
     "event": "message:send",
     "id": "msg-uuid-0001",
     "payload": {
       "recipientId": "<RECIPIENT_USER_ID>",
       "counter": 1,
       "ciphertext": "<BASE64_CIPHERTEXT>",
       "ratchetHeader": "<BASE64_RATCHET_HEADER>"
     }
   }
   ```

---

## 5. Docker Compose Integration (Documentation Snippet)

For multi-container development, Shantanu can integrate `ws-gateway` into `docker-compose.yml` with the following service definition:

```yaml
  ws-gateway:
    build:
      context: ./ws-gateway
    env_file:
      - ./backend/.env
    environment:
      NODE_ENV: development
      PORT: "3001"
      DATABASE_URL: postgresql://raksha_gateway@db:5432/raksha_setu?schema=public
      ALLOWED_ORIGINS: http://localhost:5173
      LOG_LEVEL: info
    ports:
      - "127.0.0.1:3001:3001"
    depends_on:
      db:
        condition: service_healthy
```
*(Note: Do not edit root `docker-compose.yml` directly without Shantanu's review).*

---

## 6. Troubleshooting on macOS

- **Port Conflicts**: macOS AirPlay Receiver listens on port 5000 and 7000 by default. If port 3001 is already occupied, set `PORT=3002` in `.env`.
- **EPERM / Network Socket Sandbox**: In sandboxed agent environments, localhost network sockets require appropriate loopback bindings (`127.0.0.1` instead of `0.0.0.0` or `::1`).
- **PostgreSQL Connection**: Verify PostgreSQL is accepting connections on `127.0.0.1`:
  ```bash
  nc -zv 127.0.0.1 5432
  ```
