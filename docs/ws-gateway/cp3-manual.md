# Checkpoint 3 (CP3) — Two-Client WebSocket Gateway Demo

## 15-Line Manual Verification with wscat

```bash
# 1. Start gateway (PORT=3001)
npm run start --prefix ws-gateway

# 2. Terminal 1 (Client A - Major Sharma)
wscat -c ws://localhost:3001
> {"v":1,"event":"auth","payload":{"token":"<JWT_FOR_USER_A>"}}
< {"v":1,"event":"auth:ok","payload":{"userId":"user_a"}}
> {"v":1,"event":"message:send","id":"a0000000-0000-0000-0000-000000000001","payload":{"id":"a0000000-0000-0000-0000-000000000001","recipientId":"user_b","msgType":0,"counter":1,"ciphertext":"SGVsbG8gUHJpeWE=","ratchetHeader":"aGVhZGVyMQ=="}}
< {"v":1,"event":"message:ack","id":"a0000000-0000-0000-0000-000000000001","payload":{"id":"a0000000-0000-0000-0000-000000000001","status":"stored","seq":1,"sentAt":"..."}}

# 3. Terminal 2 (Client B - Major Priya)
wscat -c ws://localhost:3001
> {"v":1,"event":"auth","payload":{"token":"<JWT_FOR_USER_B>"}}
< {"v":1,"event":"auth:ok","payload":{"userId":"user_b"}}
< {"v":1,"event":"message:receive","payload":{"id":"a0000000-0000-0000-0000-000000000001","senderId":"user_a","groupId":null,"msgType":0,"counter":1,"ciphertext":"SGVsbG8gUHJpeWE=","ratchetHeader":"aGVhZGVyMQ==","sentAt":"...","seq":1}}
> {"v":1,"event":"message:delivered","payload":{"id":"a0000000-0000-0000-0000-000000000001"}}
```
