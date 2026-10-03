# 🛡️ RakshaSetu

### Secure Closed-Group Communication Platform for Defence Communities

> **Protecting those who protect the nation — digitally.**

RakshaSetu is a **security-focused communication platform designed for defence personnel, veterans, and verified family members**.

The platform combines **HQ-controlled user verification, closed-group access, end-to-end encrypted messaging, secure network communication, and administrative oversight** to create a trusted communication environment for defence communities.

Unlike conventional messaging platforms, RakshaSetu is designed around a **verified defence-community trust model** — users are approved before gaining access to protected communication groups.

---

## 🎯 The Problem

Defence personnel and their families require communication systems where **identity, access control, and message confidentiality** are treated as core security requirements.

Conventional communication platforms can create challenges around:

* 🔓 Unverified users gaining access to groups
* 🕵️ Exposure of sensitive message content if a server is compromised
* 📱 Unauthorized screenshots and screen recording
* 👤 Weak control over who can join defence-related groups
* 🌐 Dependence on third-party communication infrastructure
* 📋 Lack of centralized administrative control and auditability

RakshaSetu addresses these challenges by combining **verified access + secure communication + administrative control** into a single platform.

---

# 💡 Our Solution

RakshaSetu follows a **closed-group, HQ-verified communication model**.

### 🔐 1. Verified Access

Users register using defence-related identification such as a **Service Number / PPO-style identifier**.

Their account enters a verification queue where an authorized administrator can:

* Review registration requests
* Approve or reject users
* Assign users to relevant groups
* Control group membership

Only approved users can access protected communication features.

---

### 🔒 2. End-to-End Encrypted Messaging

For **1-to-1 communication**, messages are encrypted on the user's device before being sent to the server.

RakshaSetu uses an established **Signal Protocol-based cryptographic approach**, including:

* X3DH key agreement
* Double Ratchet
* Client-side encryption/decryption
* Secure key storage

The server acts as a relay and stores **ciphertext rather than plaintext message content**.

This means the backend does not need access to the plaintext of 1-to-1 conversations.

> **We do not implement custom cryptography. Established cryptographic libraries are used instead.**

---

### 👥 3. Closed Defence Groups

Administrators can create protected communication groups and control membership.

Access control is enforced **server-side**, meaning a user cannot simply bypass the UI to access a group they do not belong to.

The MVP uses a simplified encrypted group-key model. Full Signal-style group Sender-Key ratcheting is planned for a future security-hardening phase.

---

### 🛡️ 4. Network Security with WireGuard

RakshaSetu includes a **WireGuard-based network security demonstration**.

The hackathon implementation demonstrates a WireGuard tunnel between the backend host and a demonstration device.

> ⚠️ **Important:** The current MVP does not route the mobile application's live traffic through the WireGuard tunnel. Full device/application-level VPN enforcement is part of the future production architecture.

---

### 📵 5. Screenshot & Screen Recording Protection

On Android, RakshaSetu uses the OS-level `FLAG_SECURE` mechanism to prevent screenshots and screen recording within protected screens.

Additional application-level controls are used to discourage:

* Copying messages
* Pasting sensitive content
* Forwarding messages through the application UI

iOS has platform limitations that prevent the same level of screenshot prevention, so the project does **not** claim cross-platform screenshot blocking.

---

### 👮 6. Administrative Dashboard

A dedicated **React-based administration dashboard** allows authorized administrators to manage the communication ecosystem.

Administrators can:

* 👤 View pending registrations
* ✅ Approve users
* ❌ Reject users
* 👥 Manage groups
* 🔗 Add users to groups
* 📋 Review administrative activity
* 🔐 Enforce access control

The dashboard communicates with the same backend API used by the mobile application.

---

# 🏗️ System Architecture

```text
                    ┌─────────────────────────┐
                    │     React Admin Panel   │
                    │                         │
                    │ User Verification       │
                    │ Group Management        │
                    │ Audit Management        │
                    └────────────┬────────────┘
                                 │ HTTPS
                                 │
                                 ▼
┌────────────────┐      ┌──────────────────────┐
│ Flutter Mobile │◄────►│ Node.js + TypeScript │
│     Client     │ HTTPS│   API + WebSocket    │
└───────┬────────┘ WSS  └──────────┬───────────┘
        │                          │
        │                          ▼
        │                 ┌─────────────────┐
        │                 │   PostgreSQL    │
        │                 │                 │
        │                 │ Users           │
        │                 │ Groups          │
        │                 │ Membership      │
        │                 │ Ciphertext      │
        │                 │ Audit Logs      │
        │                 └─────────────────┘
        │
        │ Client-side Encryption
        ▼
┌────────────────────┐
│ Signal Protocol    │
│ X3DH + Double      │
│ Ratchet (1:1)      │
└────────────────────┘

        ┌──────────────────────┐
        │      WireGuard       │
        │  Network Protection  │
        └──────────────────────┘
```

The architecture separates **client-side cryptography, backend services, persistent storage, administrative control, and network-layer protection**.

---

# 🛠️ Technology Stack

| Layer                      | Technology                                | Purpose                                           |
| -------------------------- | ----------------------------------------- | ------------------------------------------------- |
| 📱 Mobile Application      | **Flutter**                               | Defence-user mobile client                        |
| 🖥️ Admin Dashboard        | **React**                                 | User verification & administration                |
| ⚙️ Backend                 | **Node.js + TypeScript**                  | REST API & backend services                       |
| 💬 Real-Time Communication | **WebSocket**                             | Real-time message delivery                        |
| 🗄️ Database               | **PostgreSQL**                            | Users, groups, memberships, messages & audit logs |
| 🔐 Cryptography            | **Signal Protocol / established library** | 1-to-1 E2EE                                       |
| 🌐 Network Security        | **WireGuard**                             | Secure network tunnel demonstration               |
| 📹 Communication           | **WebRTC**                                | Planned / stretch 1-to-1 calling                  |
| 🔑 Authentication          | **JWT + approval-based access**           | Session & authorization control                   |

This stack follows the architecture defined for the hackathon MVP.

---

# 🔄 How RakshaSetu Works

### Step 1 — Registration

```text
User
  ↓
Enter Service/PPO-style ID + Details
  ↓
Registration Request
```

### Step 2 — Verification

```text
Registration Request
        ↓
React Admin Dashboard
        ↓
Administrator Review
      ↙     ↘
   APPROVE   REJECT
      ↓
   Account Activated
```

### Step 3 — Authentication

```text
Approved User
      ↓
Mock OTP Authentication
      ↓
JWT Issued
      ↓
Authenticated Session
```

### Step 4 — Secure Communication

```text
User A
  ↓
Encrypt on Device
  ↓
Ciphertext
  ↓
Node.js + WebSocket
  ↓
PostgreSQL / Recipient
  ↓
Decrypt on Recipient Device
  ↓
User B
```

For 1-to-1 messaging, the server only handles the encrypted payload and does not hold the ratchet keys required to decrypt the conversation.

---

# 📲 OTP Delivery

### Overview & Operational Mode

In this build, RakshaSetu deliberately utilizes **console OTP delivery** (`OTP_MODE=console` in `.env`). Commercial SMS transmission within India requires mandatory Telecom Commercial Communications Customer Preference Regulations (TCCCPR) DLT registration, principal entity registration, sender ID (header) binding, and pre-approved SMS content templates. To preserve frictionless testing without commercial gateway commitments during this phase, OTP delivery is handled locally while maintaining production-grade cryptographic separation and an enterprise-ready swappable interface.

### How to Read OTPs

OTPs are generated cryptographically (via `crypto.randomInt` for 6-digit numerical codes) and stored strictly as bcrypt hashes in PostgreSQL. In development, the active OTP code can be retrieved via:

1. **Backend Server Logs (stdout):**
   Whenever an OTP is generated during admin approval or via the `/request-otp` endpoint, the centralized `sendOtp(phone, code)` interface logs:
   ```text
   [DEV MODE — replace with real MSG91 SMS send before production] OTP for phone +919876543210: 123456
   ```
   Inspect live container logs with:
   ```bash
   docker compose logs -f backend
   ```

2. **Dashboard Dev Mode Banner:**
   When testing via the React Admin Dashboard in local development (`NODE_ENV === "development"` and Vite `import.meta.env.MODE !== 'production'`), a yellow **DEV MODE — OTP: XXXXXX** banner automatically appears on the OTP entry screen upon requesting an OTP.
   - **Production Safety:** The banner is structurally blocked in production: the backend controllers never return `devOtp` outside `NODE_ENV === "development"`, and Vite's build pipeline statically replaces `import.meta.env.MODE !== 'production'` with `false`, permanently eliminating the banner markup and code via dead-code elimination. No backdoor endpoints or bypass mechanisms exist.

---

### Swappable SMS Architecture (`sendOtp` Interface)

All OTP delivery is routed through a single, swappable function in `backend/src/utils/otp.ts`:

```typescript
export async function sendOtp(phone: string, code: string): Promise<void> {
  if (env.NODE_ENV !== "production") {
    console.info(
      `[DEV MODE — replace with real MSG91 SMS send before production] OTP for phone ${phone}: ${code}`
    );
  }
}
```

Neither `auth.controller.ts` nor `admin.controller.ts` contains inline logging or vendor-specific SMS logic. Swapping to an SMS gateway requires updating only this centralized function and configuring `.env`.

---

### Reference Code: MSG91 SMS Integration (Inactive / Documentation Only)

> ⚠️ **Reference Only:** The snippet below is NOT active code in this build. It serves as an architectural template for integrating MSG91 once DLT registration and template approvals are completed.

To switch to real SMS delivery in a future release:
1. Set `OTP_MODE=sms` in `.env`.
2. Add `MSG91_AUTH_KEY` and `MSG91_OTP_TEMPLATE_ID` to environment configuration.
3. Update `backend/src/utils/otp.ts` to branch on `env.OTP_MODE`:

```typescript
// REFERENCE IMPLEMENTATION ONLY — NOT ACTIVE IN CURRENT BUILD
// backend/src/utils/otp.ts (Future SMS Provider Integration)

interface Msg91OtpResponse {
  type: string;
  message: string;
}

export async function sendOtp(phone: string, code: string): Promise<void> {
  if (env.OTP_MODE === "sms") {
    const authKey = process.env.MSG91_AUTH_KEY;
    const templateId = process.env.MSG91_OTP_TEMPLATE_ID;

    if (!authKey || !templateId) {
      throw new Error("MSG91_AUTH_KEY and MSG91_OTP_TEMPLATE_ID must be set when OTP_MODE=sms");
    }

    // Format phone to standard E.164 without leading plus for MSG91 (e.g. 919876543210)
    const formattedMobile = phone.replace(/^\+/, "");

    const response = await fetch("https://control.msg91.com/api/v5/otp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        authkey: authKey
      },
      body: JSON.stringify({
        template_id: templateId,
        mobile: formattedMobile,
        otp: code
      })
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`MSG91 API error (${response.status}): ${errorText}`);
    }

    const data = (await response.json()) as Msg91OtpResponse;
    if (data.type === "error") {
      throw new Error(`MSG91 error: ${data.message}`);
    }
    return;
  }

  // Fallback / default: console output in non-production environments
  if (env.NODE_ENV !== "production") {
    console.info(
      `[DEV MODE — replace with real MSG91 SMS send before production] OTP for phone ${phone}: ${code}`
    );
  }
}
```

---

# 🔐 Security Model

RakshaSetu is built around several layers of security:

### Identity Security

* HQ/admin approval before access
* Role-based authorization
* JWT authentication
* Server-side group membership verification

### Message Security

* Client-side encryption
* Signal Protocol-based 1-to-1 E2EE
* Double Ratchet for 1-to-1 conversations
* Ciphertext-only storage for protected messages

### Network Security

* HTTPS / WSS
* WireGuard demonstration tunnel
* Separation between application-layer encryption and network-layer protection

### Device Security

* Android `FLAG_SECURE`
* Clipboard/paste restrictions
* Secure storage for cryptographic key material

### Auditability

* Administrative audit logs
* User approval/rejection records
* Group membership changes

The MVP security design explicitly distinguishes implemented protections from future production controls such as MFA, device attestation, full VPN enforcement, and formal security audits.

---

# 👥 User Roles

## 🪖 Defence User

A verified defence-community member can:

* Register for access
* Complete authentication
* Access approved groups
* Send and receive secure messages
* Communicate with other verified members

## 👨‍💼 Administrator

Authorized administrators can:

* Review registration requests
* Approve / reject users
* Create communication groups
* Manage group membership
* Monitor administrative activity
* Enforce server-side access control

---

# 📊 MVP Scope

### ✅ Implemented / Core MVP

* User registration
* Admin approval workflow
* Authentication with mock OTP
* JWT-based authorization
* React admin dashboard
* Real-time 1-to-1 messaging
* 1-to-1 E2EE using an established Signal-protocol implementation
* PostgreSQL persistence
* Server-side group authorization
* Simplified encrypted group messaging
* Android screenshot/screen-recording protection
* Clipboard/paste restrictions
* WireGuard demonstration
* Basic audit logging
* Rate limiting and input validation

The project strategy defines these as the core hackathon implementation targets.

---

# 🚧 Future Roadmap

RakshaSetu is designed to evolve beyond the hackathon MVP.

### Phase 1 — Hackathon MVP

* Secure authentication
* HQ verification
* 1-to-1 E2EE
* Closed groups
* Admin dashboard
* Android DLP controls
* WireGuard demonstration

### Phase 2 — Security Hardening

* Full Signal-style group Sender Keys
* Multi-factor authentication
* Safety-number identity verification
* Real SMS OTP
* Improved replay/nonce protection
* Secret management
* Dependency and security scanning

### Phase 3 — Scalability & Reliability

* Scalable WebSocket infrastructure
* TURN server for WebRTC
* Reliable offline message delivery
* Load testing
* Horizontal backend scaling

### Phase 4 — Production Architecture

* Production-grade India-hosted/on-premise deployment
* Device-level VPN enforcement
* MDM integration
* Formal penetration testing
* Security audit
* Compliance review

### Phase 5 — Operational Security

* Real-time anomaly detection
* Incident-response procedures
* Key rotation
* Device revocation
* Continuous red-team testing

These roadmap stages are based on the project's documented post-hackathon architecture rather than features claimed as already completed.

---

# ⚠️ Security Transparency

RakshaSetu intentionally avoids making security claims that the current MVP cannot demonstrate.

### We do NOT claim:

❌ 100% protection against screenshots                                                       
❌ Full device-level VPN enforcement in the MVP                                              
❌ Production military/on-premise infrastructure                                             
❌ Full Signal group Sender-Key ratcheting                                                   
❌ Protection against fully compromised/rooted devices                                       
❌ Production-grade MFA                                                                      
❌ Formal third-party penetration-testing results                                            

Instead, each security feature is clearly scoped to what is **actually implemented and demonstrable**.

This transparency is a core part of the project's security philosophy.

---

# 🚀 Why RakshaSetu?

RakshaSetu brings together:

**Verified Identity**
+
**Closed Communication Groups**
+
**Client-Side Encryption**
+
**Network Security**
+
**Administrative Control**

into a single defence-focused communication architecture.

The goal is not simply to build another messaging application.

The goal is to build a **trusted communication environment where access, confidentiality, and security are designed into the system from the beginning.**

---

## Repo map

Run `git config core.hooksPath .githooks` once per clone to enable the pre-push hook that ensures `repo-map/index.html` stays in sync with repository changes.

---

# 👨‍💻 Team

### Team CodeCrafters

* **Shantanu Kakad**
* **Smit Kamble**
* **Shravan Kedari**
* **Pruthviraj Kharade**

**Domain:** Cybersecurity
**Project:** RakshaSetu

---

# 🇮🇳 RakshaSetu

### *Protecting those who protect the nation — digitally.*
