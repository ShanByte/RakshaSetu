# RakshaSetu Database Schema Specification

## 1. Domain Ownership & Consumers

| Table / Feature | Primary Consumer | Purpose |
|---|---|---|
| `users` | REST API (Shantanu), WS Gateway (Read-only) | User identity, verification status, roles, public identity key. |
| `verification_requests` | REST API (Shantanu) | Admin onboarding review queue and OTP validation state. |
| `refresh_tokens` | REST API (Shantanu) | Session refresh token rotation and revocation. |
| `audit_log` | REST API (Shantanu) | Security audit trail for admin actions. |
| `groups` | REST API (Shantanu), WS Gateway (Read-only) | Group metadata and legacy wrapped keys. |
| `group_members` | REST API (Shantanu), WS Gateway (Read-only) | Group membership verification and access control. |
| `messages` | WS Gateway (Pruthviraj) | E2EE opaque ciphertext messages, sequencing, replay protection. |
| `message_deliveries` | WS Gateway (Pruthviraj) | Per-recipient fanout delivery tracking and delivery receipts. |
| `sender_counters` | WS Gateway (Pruthviraj) | Monotonic sender counters for atomic replay prevention. |
| `signed_prekeys` | Crypto API (Shravan) / Gateway | Signal X3DH signed prekeys for initial key agreement. |
| `one_time_prekeys` | Crypto API (Shravan) / Gateway | Signal X3DH ephemeral one-time prekey pool. |

---

## 2. Enumerations

- **`UserStatus`**: `'PENDING'`, `'APPROVED'`, `'REJECTED'`
  - Used in `users.status`. The WebSocket Gateway permits connections ONLY for users with status `'APPROVED'`.
- **`UserRole`**: `'ADMIN'`, `'USER'`
  - Used in `users.role`. Embedded into JWT claims.
- **`VerificationDecision`**: `'APPROVE'`, `'REJECT'`
  - Used in `verification_requests.decision`.

---

## 3. Table Catalog & Physical Column Mappings

### `users` (Prisma Model: `User`, Table: `users`)
| Physical Column | Data Type | Nullable | Default | Prisma Mapping (`@map`) | Notes |
|---|---|---|---|---|---|
| `id` | `TEXT` | NOT NULL | None (DB) | — | Primary Key. Client-side CUID in Prisma. Gateway inserts use `gen_random_uuid()::text`. |
| `service_ppo_id` | `TEXT` | NOT NULL | None | `@map("service_ppo_id")` | UNIQUE. Defence identifier. |
| `name` | `TEXT` | NOT NULL | None | — | Display name. |
| `phone` | `TEXT` | NOT NULL | None | — | UNIQUE. E.164 phone number. |
| `status` | `"UserStatus"` | NOT NULL | `'PENDING'` | — | Enum: PENDING, APPROVED, REJECTED. |
| `role` | `"UserRole"` | NOT NULL | `'USER'` | — | Enum: ADMIN, USER. |
| `public_identity_key` | `BYTEA` | NULL | None | `@map("public_identity_key")` | Ed25519 identity key bytes. |
| `created_at` | `TIMESTAMP(3)` | NOT NULL | `CURRENT_TIMESTAMP` | `@map("created_at")` | Creation timestamp. |

---

### `groups` (Prisma Model: `Group`, Table: `groups`)
| Physical Column | Data Type | Nullable | Default | Prisma Mapping (`@map`) | Notes |
|---|---|---|---|---|---|
| `id` | `TEXT` | NOT NULL | None (DB) | — | Primary Key. Client-side CUID. |
| `name` | `TEXT` | NOT NULL | None | — | Group name. |
| `created_by` | `TEXT` | NOT NULL | None | `@map("created_by")` | FK -> `users(id)` ON DELETE RESTRICT. |
| `group_key_wrapped_default` | `BYTEA` | NULL | None | `@map("group_key_wrapped_default")` | Legacy wrapped key (owned by Shantanu). |
| `created_at` | `TIMESTAMP(3)` | NOT NULL | `CURRENT_TIMESTAMP` | `@map("created_at")` | Creation timestamp. |

---

### `group_members` (Prisma Model: `GroupMember`, Table: `group_members`)
| Physical Column | Data Type | Nullable | Default | Prisma Mapping (`@map`) | Notes |
|---|---|---|---|---|---|
| `group_id` | `TEXT` | NOT NULL | None | `@map("group_id")` | FK -> `groups(id)` ON DELETE CASCADE. |
| `user_id` | `TEXT` | NOT NULL | None | `@map("user_id")` | FK -> `users(id)` ON DELETE CASCADE. |
| `wrapped_group_key` | `BYTEA` | NOT NULL | None | `@map("wrapped_group_key")` | Legacy member wrapped key. |
| `joined_at` | `TIMESTAMP(3)` | NOT NULL | `CURRENT_TIMESTAMP` | `@map("joined_at")` | Membership join time. |

- **Primary Key**: `CONSTRAINT "group_members_pkey" PRIMARY KEY ("group_id", "user_id")`
- **Missing Index Finding**: The composite PK covers queries filtering by `(group_id)` or `(group_id, user_id)`. However, queries looking up "all groups a user belongs to" (used heavily during presence fanout) perform sequential scans on `user_id`.
- **Proposed Optimization (To Forward to Shantanu)**:
  ```sql
  CREATE INDEX "group_members_user_id_idx" ON "group_members"("user_id");
  ```

---

### `messages` (Prisma Model: `Message`, Table: `messages`)
| Physical Column | Data Type | Nullable | Default | Prisma Mapping (`@map`) | Notes |
|---|---|---|---|---|---|
| `id` | `TEXT` | NOT NULL | None (DB) | — | Primary Key. Gateway generates via `gen_random_uuid()::text`. |
| `client_msg_id` | `UUID` | NOT NULL | None (DB) | `@map("client_msg_id")` | Client correlation UUID. Backfilled on legacy rows during migration; default dropped so client must supply UUID. |
| `sender_id` | `TEXT` | NOT NULL | None | `@map("sender_id")` | FK -> `users(id)` ON DELETE RESTRICT. |
| `group_id` | `TEXT` | NULL | None | `@map("group_id")` | FK -> `groups(id)` ON DELETE SET NULL. Mutually exclusive with `recipient_id`. |
| `recipient_id` | `TEXT` | NULL | None | `@map("recipient_id")` | FK -> `users(id)` ON DELETE SET NULL. Mutually exclusive with `group_id`. |
| `msg_type` | `SMALLINT` | NOT NULL | `0` | `@map("msg_type")` | 0=Chat, 1=SenderKey distribution, etc. |
| `sender_counter` | `BIGINT` | NULL | None | `@map("sender_counter")` | Monotonic counter per sender for replay defense. |
| `seq` | `BIGINT` | NOT NULL | `nextval('messages_seq_seq')` | — | Monotonic message sequence. NOTE: `seq` is NOT commit-ordered or gap-free (due to concurrent transactions and rollbacks). Delivery tracking relies strictly on `message_deliveries.delivered_at IS NULL`, and Postgres LISTEN/NOTIFY payloads carry the message ID. |
| `device_id` | `TEXT` | NULL | None | `@map("device_id")` | Client device identifier for future multi-device. |
| `ciphertext` | `BYTEA` | NOT NULL | None | — | Signal Double Ratchet opaque ciphertext bytes. |
| `ratchet_header` | `BYTEA` | NOT NULL | None | `@map("ratchet_header")` | Signal ratchet header (ephemeral key, counter, prev length). |
| `sent_at` | `TIMESTAMP(3)` | NOT NULL | `CURRENT_TIMESTAMP` | `@map("sent_at")` | Server receipt timestamp (UTC). |
| `delivered_at` | `TIMESTAMP(3)` | NULL | None | `@map("delivered_at")` | 1:1 delivery receipt timestamp (UTC). |

- **Unique Constraints**:
  - `CONSTRAINT "messages_sender_id_client_msg_id_key" UNIQUE ("sender_id", "client_msg_id")`: Guarantees idempotency.
  - `CONSTRAINT "messages_seq_key" UNIQUE ("seq")`
- **Check Constraints**:
  - `CONSTRAINT "messages_target_check" CHECK (("group_id" IS NOT NULL AND "recipient_id" IS NULL) OR ("group_id" IS NULL AND "recipient_id" IS NOT NULL))`: Added as `NOT VALID` and validated to prevent long table locks.
- **Indexes**:
  - `CREATE INDEX "messages_seq_idx" ON "messages"("seq");`
  - `CREATE INDEX "messages_undelivered_idx" ON "messages" ("recipient_id", "seq") WHERE "delivered_at" IS NULL AND "recipient_id" IS NOT NULL;`

---

### `message_deliveries` (Prisma Model: `MessageDelivery`, Table: `message_deliveries`)
| Physical Column | Data Type | Nullable | Default | Prisma Mapping (`@map`) | Notes |
|---|---|---|---|---|---|
| `message_id` | `TEXT` | NOT NULL | None | `@map("message_id")` | FK -> `messages(id)` ON DELETE CASCADE. |
| `recipient_id` | `TEXT` | NOT NULL | None | `@map("recipient_id")` | FK -> `users(id)` ON DELETE CASCADE. |
| `delivered_at` | `TIMESTAMP(3)` | NULL | None | `@map("delivered_at")` | Recipient acknowledgment timestamp. |

- **Primary Key**: `CONSTRAINT "message_deliveries_pkey" PRIMARY KEY ("message_id", "recipient_id")`
- **Partial Index**:
  - `CREATE INDEX "message_deliveries_undelivered_idx" ON "message_deliveries" ("recipient_id", "message_id") WHERE "delivered_at" IS NULL;`

---

### `sender_counters` (Prisma Model: `SenderCounter`, Table: `sender_counters`)
| Physical Column | Data Type | Nullable | Default | Prisma Mapping (`@map`) | Notes |
|---|---|---|---|---|---|
| `sender_id` | `TEXT` | NOT NULL | None | `@map("sender_id")` | PK and FK -> `users(id)` ON DELETE CASCADE. |
| `last_counter` | `BIGINT` | NOT NULL | None | `@map("last_counter")` | Monotonic counter checkpoint. |

---

### `signed_prekeys` (Prisma Model: `SignedPrekey`, Table: `signed_prekeys`)
| Physical Column | Data Type | Nullable | Default | Prisma Mapping (`@map`) | Notes |
|---|---|---|---|---|---|
| `id` | `TEXT` | NOT NULL | None (DB) | — | Primary Key (`cuid`). |
| `user_id` | `TEXT` | NOT NULL | None | `@map("user_id")` | FK -> `users(id)` ON DELETE CASCADE. |
| `key_id` | `INTEGER` | NOT NULL | None | `@map("key_id")` | Prekey identifier. |
| `public_key` | `BYTEA` | NOT NULL | None | `@map("public_key")` | X25519 public key bytes. |
| `signature` | `BYTEA` | NOT NULL | None | — | Ed25519 signature over public key. |
| `created_at` | `TIMESTAMP(3)` | NOT NULL | `CURRENT_TIMESTAMP` | `@map("created_at")` | Creation timestamp. |

- **Unique Constraint**: `UNIQUE ("user_id", "key_id")`

---

### `one_time_prekeys` (Prisma Model: `OneTimePrekey`, Table: `one_time_prekeys`)
| Physical Column | Data Type | Nullable | Default | Prisma Mapping (`@map`) | Notes |
|---|---|---|---|---|---|
| `id` | `TEXT` | NOT NULL | None (DB) | — | Primary Key (`cuid`). |
| `user_id` | `TEXT` | NOT NULL | None | `@map("user_id")` | FK -> `users(id)` ON DELETE CASCADE. |
| `key_id` | `INTEGER` | NOT NULL | None | `@map("key_id")` | Ephemeral prekey identifier. |
| `public_key` | `BYTEA` | NOT NULL | None | `@map("public_key")` | X25519 public key bytes. |
| `created_at` | `TIMESTAMP(3)` | NOT NULL | `CURRENT_TIMESTAMP` | `@map("created_at")` | Creation timestamp. |

- **Unique Constraint**: `UNIQUE ("user_id", "key_id")`

---

## 4. Client-Side vs DB-Side Defaults

- **Prisma Client Defaults**: `@default(cuid())` and `@updatedAt` are generated solely inside the Node.js Prisma runtime; they do not exist as SQL defaults in PostgreSQL.
- **Gateway Inserts**: Since `ws-gateway` interacts directly via `pg` (parameterized queries) and not Prisma Client, all new primary keys must be supplied explicitly. Gateway uses:
  ```typescript
  import { randomUUID } from "node:crypto";
  const id = randomUUID(); // or gen_random_uuid()::text in SQL
  ```
- **Database-Side Defaults**:
  - `client_msg_id`: `DEFAULT gen_random_uuid()` (ensures safe backfill for existing rows)
  - `msg_type`: `DEFAULT 0`
  - `seq`: PostgreSQL `BIGSERIAL` / Sequence
  - `sent_at`: `DEFAULT CURRENT_TIMESTAMP`

---

## 5. UTC Timestamp Handling (OID 1114)

PostgreSQL stores `TIMESTAMP(3)` as `TIMESTAMP WITHOUT TIME ZONE`.
By default, the `node-pg` driver converts OID 1114 into a JavaScript `Date` interpreted in the local system timezone, which leads to timezone drift across servers and clients.

The WebSocket Gateway configures `node-pg` type parsers at initialization:
```typescript
import pg from "pg";

// OID 1114: TIMESTAMP without time zone
// Treat raw PostgreSQL timestamp string as UTC by appending 'Z'
pg.types.setTypeParser(1114, (stringValue: string) => {
  return new Date(`${stringValue.replace(" ", "T")}Z`);
});
```
This guarantees all timestamps (`sentAt`, `deliveredAt`) are consistently emitted as ISO UTC strings.
