# RakshaSetu WebSocket Gateway Merge-Readiness Checklist

This checklist documents the merge-readiness status of the WebSocket Gateway (`ws-gateway`) for integration into `main`.

---

## 1. Cross-Team Interface Alignment

- [x] **Mobile Client Integration (Smit)**:
  - [x] WebSocket handshake protocol (`auth`, `auth:ok`, `auth:error`) conforms to specification.
  - [x] Strict monotonic counter invariant per sender enforced in PostgreSQL (`COUNTER_REPLAY` rejection on stale counters).
  - [x] At-least-once delivery with client UUID deduplication requirement documented.
  - [x] Client display sorting policy documented (`seq` is not gap-free; sort by local arrival / `sent_at`).
  - [x] 64 KB payload ceiling enforced (`MAX_PAYLOAD_BYTES: 65536`).
  - [x] Standard close codes table implemented (`1001`, `4001`, `4002`, `4003`, `4004`, `4005`, `1006`).
  - [x] Delivery acknowledgment receipt flow (`message:delivered`) persisted.

- [x] **Cryptographic Layer Integration (Shravan)**:
  - [x] Single active device per user policy enforced with `4001 SESSION_SUPERSEDED`.
  - [x] Atomic sender counter scoping verified (`sender_counters` per `sender_id`); multi-device evolution path documented (`device_id` column provisioned).
  - [x] Prekey tables (`signed_prekeys`, `one_time_prekeys`) operational with cascading foreign keys.
  - [x] Cryptographic bytes handled strictly as opaque base64 buffers; zero plaintext inspection or decryption server-side.

- [x] **Backend REST API & Database Integration (Shantanu)**:
  - [x] Genuine JWT authentication verified: algorithm `HS256`, issuer `raksha-setu`, audience `raksha-setu-api`, secret passed as UTF-8 string.
  - [x] Merged Prisma schema migrations aligned through `20261003000000_gateway_additive`.
  - [x] Least-privilege runtime role `raksha_gateway` specified in `db/roles.sql` and verified.
  - [x] Local integration against checked-out backend source (`backend/`) verified via `stage6-real-login.test.ts`.
  - [ ] Deployed Shantanu staging/production REST service: **UNVERIFIED IN LOCAL ENVIRONMENT** (external staging infrastructure was not targeted; local testing only).
  - [x] Proposed Docker Compose service snippet provided in documentation (root `docker-compose.yml` remains untouched).

---

## 2. Security & Compliance Hardening

- [x] **Least-Privilege Database Role Boundaries**:
  - [x] `DELETE` operations strictly denied on all tables (`messages`, `message_deliveries`, `users`, `groups`, etc.).
  - [x] `UPDATE` restricted to operational columns: `messages(delivered_at)`, `message_deliveries(delivered_at)`, `sender_counters(last_counter)`.
  - [x] Protected columns (`ciphertext`, `ratchet_header`, `client_msg_id`, `sender_id`, `seq`) cannot be modified.
  - [x] Administrative tables (`verification_requests`, `refresh_tokens`, `audit_log`) denied to runtime gateway.
  - [x] DDL operations (`CREATE`, `ALTER`, `DROP`, `TRUNCATE`) strictly denied.

- [x] **Zero Plaintext & Data Protection**:
  - [x] Database schema contains zero plaintext message columns.
  - [x] Ciphertext statistical entropy verified at >= 7.9 bits/byte with >= 60% binary non-printable byte ratio.
  - [x] Automated scanner (`npm run check:plaintext`) verified zero plaintext leaks or credentials across 100+ project files.
  - [x] Redacted log outputs: payload leaks are masked (`[MATCH REDACTED]`).

- [x] **Safety & Operational Guardrails**:
  - [x] Gateway and database connections enforce loopback binding (`127.0.0.1` or `localhost`).
  - [x] Ephemeral containers bind exclusively to `127.0.0.1` on non-conflicting ports.
  - [x] Database restore and benchmark tools enforce fail-closed preflights and strictly refuse non-scratch targets.

---

## 3. Verification & Test Matrix

| Verification Target | Command | Result | Notes |
| :--- | :--- | :---: | :--- |
| **Unit & Integration Suite** | `npm test` | **63 / 63 PASS** (2 skipped) | Stages 2, 3, 4A, and Stage 5 role boundaries; Stage 6 real auth skipped when backend offline |
| **Stage 6 Real-Login (Local Source)** | `REQUIRE_REAL_AUTH="true" npm test tests/stage6-real-login.test.ts` | **PASS (2/2)** | Validates genuine token from checked-out `backend/` source; zero hard-coded secrets |
| **Deployed Shantanu Service** | N/A | **UNVERIFIED** | External staging/production service was not targeted in local offline testing |
| **TypeScript Build** | `npm run build` | **PASS (Exit 0)** | Zero compilation errors (`dist/` generated) |
| **Plaintext Scanner** | `npm run check:plaintext` | **PASS (Exit 0)** | 102 project files scanned; 0 violations |
| **Database Role Checks** | `psql -U raksha_gateway ...` | **PASS** | Least-privilege DML and DDL denials confirmed |
| **Benchmark Plans** | `./db/scripts/benchmark-explain.sh` | **PASS** | Fail-closed preflight, zero index collisions |
| **Backup & Restore Parity**| `./db/scripts/backup.sh` & `restore.sh` | **PASS** | Row counts identical; invalid archive handled |
| **Dependency Audit** | `npm audit` | **Audited** | 2 moderate devDependencies in vitest test runner (exit code 1) |

---

## 4. Pre-Merge Verification Command Reference

To reproduce full merge readiness in one command sequence:
```bash
# 1. Build and type-check:
npm --prefix ws-gateway run build

# 2. Run test suites with least-privilege role:
TEST_GATEWAY_ROLE="raksha_gateway" \
DATABASE_URL="postgresql://raksha_gateway@127.0.0.1:5432/raksha_setu_test" \
DATABASE_URL_TEST="postgresql://raksha_gateway@127.0.0.1:5432/raksha_setu_test" \
DATABASE_URL_OWNER="postgresql://postgres@127.0.0.1:5432/raksha_setu_test" \
npm --prefix ws-gateway test

# 3. Verify no plaintext or credential leaks:
npm --prefix ws-gateway run check:plaintext

# 4. Validate dependency audit status:
npm --prefix ws-gateway audit
```
