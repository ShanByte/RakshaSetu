# RakshaSetu Stage 5 Database Query Plan Benchmarks & Raw Artifacts

This document contains the reproducible methodology, exact dataset parameters, and raw `EXPLAIN (ANALYZE, BUFFERS)` PostgreSQL execution plans for the Stage 5 database hardening evaluation.

---

## 1. Reproducible Benchmark Setup & Execution

### Safety Guardrails
- **Host Restriction**: The benchmark script strictly enforces `127.0.0.1` or `localhost`.
- **Target Restriction**: The target database name must contain `scratch` or `test` to prevent executing on production or non-test databases.
- **Non-Destructive Execution**: Benchmarks never execute `DROP DATABASE` or drop existing indexes. For repeat runs, always use a fresh scratch database name or ephemeral container.
- **Transactions**: All mutating fan-out DML measurements run inside an explicit `BEGIN ... ROLLBACK` transaction block.

### Reproduction Command
To reproduce these measurements on an isolated local scratch PostgreSQL instance:
```bash
# 1. Start an ephemeral PostgreSQL instance with a unique container name and unused port:
BENCH_CONTAINER="raksha-bench-$(date +%s)"
BENCH_PORT=5445
docker run -d --name "$BENCH_CONTAINER" -p 127.0.0.1:$BENCH_PORT:5432 -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16-alpine

# 2. Apply migrations to a scratch database (via docker exec or host psql):
docker exec -i "$BENCH_CONTAINER" createdb -U postgres raksha_setu_scratch
cat backend/prisma/migrations/*/*.sql | docker exec -i "$BENCH_CONTAINER" psql -U postgres -d raksha_setu_scratch

# 3. Execute the benchmark script:
DOCKER_CONTAINER="$BENCH_CONTAINER" PGPORT=$BENCH_PORT ./db/scripts/benchmark-explain.sh raksha_setu_scratch

# 4. Clean up the ephemeral container:
docker rm -f "$BENCH_CONTAINER"
```

### Representative Dataset Parameters
- **Users**: 10,000 rows (`id`, `service_ppo_id`, `name`, `phone`, `role`, `status`)
- **Groups**: 1,000 rows (`id`, `name`, `created_by`)
- **Group Memberships**: 100,000 rows (100 members per group, composite PK on `(group_id, user_id)`)
- **Messages**: 200,000 rows (`id`, `client_msg_id`, `sender_id`, `recipient_id`, `ciphertext`, `ratchet_header`, `sent_at`)
- **Message Deliveries**: 50,000 rows (49,000 delivered, 1,000 undelivered backlog, including 25 undelivered rows for test recipient `usr-42`)
- **Sender Counters**: 10,000 rows (1 per user)
- **Optimizer State**: `VACUUM ANALYZE` executed prior to query plan capture.

---

## 2. Summary Comparison Table

| Query / Operation | Index Evaluated | Execution Plan | Buffer Reads / Hits | Execution Time |
| :--- | :--- | :--- | :--- | :--- |
| **`messages(client_msg_id)`** (Before) | None (Seq Scan) | `Parallel Seq Scan` (2 workers) | 4,445 shared hit | **6.503 ms** |
| **`messages(client_msg_id)`** (After) | `messages_client_msg_id_idx` | `Index Scan` | 1 shared hit, 3 read | **0.038 ms** (>170x speedup) |
| **`group_members(user_id)`** (Before) | Composite PK `(group_id, user_id)` | `Seq Scan` (99,990 rows filtered) | 736 shared hit | **2.587 ms** |
| **`group_members(user_id)`** (After) | `group_members_user_id_idx` | `Bitmap Heap Scan` + `Bitmap Index Scan` | 8 shared hit, 2 read | **0.043 ms** (>60x speedup) |
| **Hot Path 1: Membership Check** | `group_members_pkey` | `Index Only Scan` (`Heap Fetches: 0`, 100 rows) | 5 shared hit | **0.041 ms** |
| **Hot Path 2: Backlog Drain Sweep** | `message_deliveries_undelivered_idx` + `messages_pkey` | `Index Only Scan` joined with `Index Scan` (25 rows) | 106 shared hit | **0.108 ms** |
| **Hot Path 3: Send & Fan-out DML** | Unique constraints & PKs | Insert on messages, monotonic counter update, deliveries | 123 shared hit, 1 read | **0.808 ms** total DML |

---

## 3. Raw PostgreSQL EXPLAIN (ANALYZE, BUFFERS) Plan Outputs

### Candidate Index 1: `messages(client_msg_id)`

#### [A] Before Index (Parallel Sequential Scan)
```
                                                     QUERY PLAN
---------------------------------------------------------------------------------------------------------------------
 Gather  (cost=1000.00..6486.77 rows=1 width=18) (actual time=0.141..6.483 rows=1 loops=1)
   Workers Planned: 2
   Workers Launched: 2
   Buffers: shared hit=4445
   ->  Parallel Seq Scan on messages  (cost=0.00..5486.67 rows=1 width=18) (actual time=2.459..4.129 rows=0 loops=3)
         Filter: (client_msg_id = 'f0e91538-5fe8-4cb8-98ba-47986b9868fa'::uuid)
         Rows Removed by Filter: 66666
         Buffers: shared hit=4445
 Planning:
   Buffers: shared hit=123
 Planning Time: 0.310 ms
 Execution Time: 6.503 ms
```

#### [B] After Index (`messages_client_msg_id_idx`)
```
                                                              QUERY PLAN
--------------------------------------------------------------------------------------------------------------------------------------
 Index Scan using messages_client_msg_id_idx on messages  (cost=0.42..8.44 rows=1 width=18) (actual time=0.018..0.018 rows=1 loops=1)
   Index Cond: (client_msg_id = 'f0e91538-5fe8-4cb8-98ba-47986b9868fa'::uuid)
   Buffers: shared hit=1 read=3
 Planning:
   Buffers: shared hit=137 read=1
 Planning Time: 0.350 ms
 Execution Time: 0.038 ms
```

---

### Candidate Index 2: `group_members(user_id)`

#### [A] Before Index (Sequential Scan Over Composite PK)
```
                                                 QUERY PLAN
------------------------------------------------------------------------------------------------------------
 Seq Scan on group_members  (cost=0.00..1986.00 rows=10 width=7) (actual time=1.036..2.570 rows=10 loops=1)
   Filter: (user_id = 'usr-42'::text)
   Rows Removed by Filter: 99990
   Buffers: shared hit=736
 Planning:
   Buffers: shared hit=70
 Planning Time: 0.193 ms
 Execution Time: 2.587 ms
```

#### [B] After Index (`group_members_user_id_idx`)
```
                                                              QUERY PLAN
------------------------------------------------------------------------------------------------------------------------------------
 Bitmap Heap Scan on group_members  (cost=4.37..41.00 rows=10 width=7) (actual time=0.020..0.025 rows=10 loops=1)
   Recheck Cond: (user_id = 'usr-42'::text)
   Heap Blocks: exact=8
   Buffers: shared hit=8 read=2
   ->  Bitmap Index Scan on group_members_user_id_idx  (cost=0.00..4.37 rows=10 width=0) (actual time=0.015..0.015 rows=10 loops=1)
         Index Cond: (user_id = 'usr-42'::text)
         Buffers: shared read=2
 Planning:
   Buffers: shared hit=82 read=1
 Planning Time: 0.221 ms
 Execution Time: 0.043 ms
```

---

### Hot Path 1: Membership Verification (`group_members WHERE group_id = $1`)
```
                                                                 QUERY PLAN
--------------------------------------------------------------------------------------------------------------------------------------------
 Index Only Scan using group_members_pkey on group_members  (cost=0.42..6.17 rows=100 width=15) (actual time=0.017..0.024 rows=100 loops=1)
   Index Cond: (group_id = 'grp-42'::text)
   Heap Fetches: 0
   Buffers: shared hit=5
 Planning:
   Buffers: shared hit=83
 Planning Time: 0.207 ms
 Execution Time: 0.041 ms
```

---

### Hot Path 2: Undelivered Backlog Drain & Sweep
```
                                                                                    QUERY PLAN
----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
 Limit  (cost=12.74..12.75 rows=1 width=166) (actual time=0.057..0.060 rows=25 loops=1)
   Buffers: shared hit=106
   ->  Sort  (cost=12.74..12.75 rows=1 width=166) (actual time=0.057..0.058 rows=25 loops=1)
         Sort Key: m.seq
         Sort Method: quicksort  Memory: 31kB
         Buffers: shared hit=106
         ->  Nested Loop  (cost=0.70..12.73 rows=1 width=166) (actual time=0.018..0.042 rows=25 loops=1)
               Buffers: shared hit=103
               ->  Index Only Scan using message_deliveries_undelivered_idx on message_deliveries md  (cost=0.28..4.29 rows=1 width=9) (actual time=0.008..0.009 rows=25 loops=1)
                     Index Cond: (recipient_id = 'usr-42'::text)
                     Heap Fetches: 0
                     Buffers: shared hit=3
               ->  Index Scan using messages_pkey on messages m  (cost=0.42..8.44 rows=1 width=166) (actual time=0.001..0.001 rows=1 loops=25)
                     Index Cond: (id = md.message_id)
                     Buffers: shared hit=100
 Planning:
   Buffers: shared hit=375
 Planning Time: 0.866 ms
 Execution Time: 0.108 ms
```

---

### Hot Path 3: Send & Delivery Fan-out DML (Inside Rolled Back Transaction)
```
BEGIN;

-- 1. Insert on messages with ON CONFLICT DO NOTHING
                                           QUERY PLAN
------------------------------------------------------------------------------------------------
 Insert on messages  (cost=0.00..0.02 rows=0 width=0) (actual time=0.202..0.202 rows=0 loops=1)
   Conflict Resolution: NOTHING
   Conflict Arbiter Indexes: messages_sender_id_client_msg_id_key
   Tuples Inserted: 1
   Conflicting Tuples: 0
   Buffers: shared hit=62 read=1 dirtied=1
   ->  Result  (cost=0.00..0.02 rows=1 width=274) (actual time=0.039..0.039 rows=1 loops=1)
         Buffers: shared hit=14
 Planning:
   Buffers: shared hit=100
 Planning Time: 0.241 ms
 Trigger for constraint messages_sender_id_fkey: time=0.316 calls=1
 Trigger for constraint messages_group_id_fkey: time=0.028 calls=1
 Trigger for constraint messages_recipient_id_fkey: time=0.032 calls=1
 Execution Time: 0.588 ms

-- 2. Monotonic counter assignment/update on sender_counters
                                               QUERY PLAN
--------------------------------------------------------------------------------------------------------
 Insert on sender_counters  (cost=0.00..0.01 rows=1 width=40) (actual time=0.032..0.033 rows=1 loops=1)
   Conflict Resolution: UPDATE
   Conflict Arbiter Indexes: sender_counters_pkey
   Conflict Filter: (sender_counters.last_counter < excluded.last_counter)
   Tuples Inserted: 0
   Conflicting Tuples: 1
   Buffers: shared hit=19
   ->  Result  (cost=0.00..0.01 rows=1 width=40) (actual time=0.000..0.000 rows=1 loops=1)
 Planning:
   Buffers: shared hit=13
 Planning Time: 0.028 ms
 Execution Time: 0.051 ms

-- 3. Delivery fan-out insert on message_deliveries
                                                QUERY PLAN
----------------------------------------------------------------------------------------------------------
 Insert on message_deliveries  (cost=0.00..0.01 rows=0 width=0) (actual time=0.085..0.085 rows=0 loops=1)
   Buffers: shared hit=42
   ->  Result  (cost=0.00..0.01 rows=1 width=72) (actual time=0.000..0.000 rows=1 loops=1)
 Planning Time: 0.002 ms
 Trigger for constraint message_deliveries_message_id_fkey: time=0.054 calls=1
 Trigger for constraint message_deliveries_recipient_id_fkey: time=0.028 calls=1
 Execution Time: 0.169 ms

ROLLBACK;
```
