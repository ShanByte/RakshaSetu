# RakshaSetu Cross-Team Integration Guide

## 1. Flutter Client Integration (Smit)

### Message Ordering & Counter Invariant
- **Strict FIFO Resend**: The mobile client **MUST resend any unacknowledged messages in ascending order before transmitting new messages**.
  - The gateway enforces a strictly monotonic counter per sender in PostgreSQL (`WHERE last_counter < EXCLUDED.last_counter`).
  - If the client transmits message $N+1$ and then attempts to retry message $N$, the server will reject message $N$ with `COUNTER_REPLAY`.
- **Client-Side Deduplication**: The client **MUST deduplicate incoming messages by `id` (UUID)**.
  - On connection or reconnect, the server replays all undelivered rows (`delivered_at IS NULL`). If an acknowledgment was in flight during disconnection, duplicate delivery is possible.
- **Envelope & Binary Fields**:
  - Transmit all frames as JSON: `{"v":1,"event":"...","id":"...","payload":{...}}`.
  - Cryptographic fields (`ciphertext`, `ratchetHeader`) **MUST** be standard base64 strings (`RFC 4648`).
- **Delivery Receipts**:
  - Immediately upon persisting received ciphertext locally, send `message:delivered` with payload `{"id": "<uuid>"}`.

---

## 2. Cryptographic Layer Integration (Shravan)

### Replay Defense & Device Scope
- **Current Architecture**: The atomic counter in `sender_counters` is currently scoped **per sender** (`sender_id`).
- **Multi-Device Flag**: This model assumes one active device per user. If multi-device support is implemented, counter scoping must be extended to `(sender_id, device_id)`. The column `device_id` is already provisioned on the `messages` table.
- **Prekey Tables**:
  - Tables `signed_prekeys` and `one_time_prekeys` are defined in the schema and indexed on `(user_id, key_id)` with CASCADE deletes on `user_id`.
  - The gateway treats all cryptographic bytes as opaque buffers; no key parsing or ratchet state inspection is performed server-side.

---

## 3. Backend REST API Integration (Shantanu)

### JWT Authentication Alignment
- Verified algorithm: `HS256`.
- Verified issuer: `"raksha-setu"`.
- Verified audience: `"raksha-setu-api"`.
- Verified secret handling: `JWT_SECRET` is passed **directly as a UTF-8 string** to `jwt.verify` (matching `backend/src/middleware/auth.ts`).

### Proposed Docker Compose Snippet
*(For Shantanu's review; do not edit root docker-compose.yml directly)*
```yaml
  ws-gateway:
    build:
      context: ./ws-gateway
    environment:
      NODE_ENV: development
      PORT: "3001"
      DATABASE_URL: postgresql://postgres@db:5432/raksha_setu?schema=public
      JWT_SECRET: ${JWT_SECRET}
      ALLOWED_ORIGINS: http://localhost:5173
      LOG_LEVEL: info
    ports:
      - "3001:3001"
    depends_on:
      db:
        condition: service_healthy
```
