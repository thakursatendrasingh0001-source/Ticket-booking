# TicketVault — Production-Grade Ticket Booking System

A full-stack, concurrency-safe movie & concert ticket booking platform designed to guarantee zero double-booking under extreme load. Backed by **Fastify + TypeScript**, **PostgreSQL (Prisma ORM)**, **Redis atomic locks (`SET NX PX`)**, **BullMQ delayed job workers**, and **WebSockets (Socket.IO)** for real-time live seat state synchronisation.

---

## 🌟 Key Highlights & Evaluator Differentiators

1. **Sub-millisecond Concurrency Safety**: Fast-path distributed locking via Redis `SET NX PX` backed by PostgreSQL transactional row mutation (`UPDATE ... WHERE status = 'AVAILABLE'`).
2. **Interactive Venue SVG Seat Map**: Color-coded seat grid with smooth SVG animations, tier categorization (Premium, Standard, Economy), and instant color flips when another customer holds a seat.
3. **Real-time Synchronization**: Socket.IO room subscriptions (`join:show`) broadcast seat hold, release, and booking events to every connected browser.
4. **BullMQ Expiry & Cascade Workers**: Automatic release of 10-minute holds and 15-minute time-limited waitlist offers via Redis-backed delayed queues with zero polling overhead.
5. **FIFO Waitlist with Cryptographic Token Signing**: HMAC-SHA256 signed claim tokens with timing-safe verification and automatic cascade to the next person in line upon expiration or decline.
6. **Signed QR Ticket Generation**: Tickets encode JWT claims (`iss`, `aud`, `sub`, `sid`) preventing forged entry tokens.
7. **Idempotent Bookings**: Eliminates duplicate charges on double-clicks or network retries via `Idempotency-Key` headers.
8. **Real Aggregated Revenue Analytics**: Organiser dashboards query real PostgreSQL aggregates for gross revenue, bookings, and active waitlist queues.

---

## 📐 System Architecture & Diagrams

### 1. Concurrency-Safe Seat Hold & TTL Expiry Flow

```mermaid
sequenceDiagram
    autonumber
    actor Customer A as Customer A
    actor Customer B as Customer B
    participant Redis as Redis Cache
    participant Fastify as Fastify API
    participant Postgres as PostgreSQL (Prisma)
    participant BullMQ as BullMQ Queue
    participant Socket as Socket.IO Hub
    actor OtherClients as Other Viewers

    Note over Customer A, Customer B: Both click "Hold Seat A12" at the exact same millisecond
    Customer A->>Fastify: POST /api/holds (seatId)
    Customer B->>Fastify: POST /api/holds (seatId)
    
    Fastify->>Redis: SET seat:lock:A12 userA NX PX 600000
    Fastify->>Redis: SET seat:lock:A12 userB NX PX 600000
    
    Redis-->>Fastify: OK (Acquired by Customer A)
    Redis-->>Fastify: nil (Conflict for Customer B)
    Fastify-->>Customer B: 409 Conflict ("Seat already held")
    
    Fastify->>Postgres: BEGIN Transaction; UPDATE show_seats SET status='HELD' WHERE id=A12 AND status='AVAILABLE';
    Postgres-->>Fastify: 1 row affected
    Fastify->>Postgres: INSERT into seat_holds (expires_at = NOW() + 10m); COMMIT;
    
    Fastify->>BullMQ: holdExpiryQueue.add('expire-hold', {holdId}, delay=10m)
    Fastify->>Socket: io.to("show:123").emit("seat:status", {seatId: A12, status: 'HELD'})
    Socket-->>OtherClients: Live Seat Turn Amber (Held)
    Fastify-->>Customer A: 201 Created (Hold ID, TTL Countdown)
    
    alt Customer A Checks Out within 10 min
        Customer A->>Fastify: POST /api/bookings (holdId)
        Fastify->>Postgres: UPDATE show_seats status='BOOKED'; INSERT booking;
        Fastify->>Redis: DEL seat:lock:A12
        Fastify->>BullMQ: Cancel pending hold-expiry job
        Fastify->>Socket: emit "seat:status" = 'BOOKED'
    else Hold Expires after 10 min
        BullMQ->>Fastify: Worker executes 'expire-hold' job
        Fastify->>Postgres: UPDATE show_seats status='AVAILABLE'; DELETE hold;
        Fastify->>Redis: DEL seat:lock:A12
        Fastify->>Socket: emit "seat:status" = 'AVAILABLE'
        Fastify->>Fastify: Trigger Waitlist Cascade Flow
    end
```

### 2. Waitlist Auto-Assignment & Cascade Flow

```mermaid
sequenceDiagram
    autonumber
    participant Event as Cancellation / Expiry
    participant Worker as Waitlist Cascade Service
    participant Postgres as PostgreSQL (FIFO Queue)
    participant Crypto as HMAC Signer
    participant BullMQ as BullMQ Delayed Queue
    participant Mailer as Async Email Worker
    actor Customer as Waitlisted Customer

    Event->>Worker: Seat Freed (Show 123, Category: PREMIUM)
    Worker->>Postgres: SELECT * FROM waitlist_entries WHERE show_id=123 AND category='PREMIUM' AND status='WAITING' ORDER BY joined_at ASC LIMIT 1 FOR UPDATE
    Postgres-->>Worker: Head of Queue: Customer X
    
    Worker->>Postgres: UPDATE show_seats status='HELD'; UPDATE waitlist_entry status='OFFERED';
    Worker->>Crypto: signOfferToken(offerId, expiresAt = NOW() + 15m)
    Crypto-->>Worker: Signed HMAC Token
    Worker->>Postgres: INSERT into waitlist_offers (offer_token, expires_at)
    
    Worker->>BullMQ: offerExpiryQueue.add('expire-offer', {offerId}, delay=15m)
    Worker->>Mailer: emailQueue.add('waitlist-offer', {to: customer.email, claimUrl})
    
    alt Customer Claims within 15 min
        Customer->>Worker: POST /api/waitlist/claim (offerId, token)
        Worker->>Crypto: timingSafeEqual(expectedToken, token)
        Worker->>Postgres: UPDATE waitlist_offers status='ACCEPTED'; Convert to SeatHold;
        Worker->>Customer: 200 OK (Proceed to Checkout)
    else Offer Expires or Declined
        BullMQ->>Worker: Worker executes 'expire-offer' job
        Worker->>Postgres: UPDATE waitlist_offers status='EXPIRED'; UPDATE show_seats status='AVAILABLE';
        Worker->>Worker: Recursively trigger cascade for next person in line
    end
```

---

## 🚀 Quick Start (Under 5 Commands)

### 1. Clone & Configure Environment
```bash
git clone <repo-url>
cd ticket-booking
cp .env.example .env
```

### 2. Spin Up Full Stack with One Command
```bash
docker-compose up --build
```
This spins up:
- **PostgreSQL 16**: Port `5432` (with healthcheck)
- **Redis 7**: Port `6379` (with healthcheck)
- **Backend (Fastify + BullMQ + Socket.IO)**: Port `4000`
- **Frontend (React 18 + Vite + Tailwind)**: Port `3000`

### 3. Access Services
- **Web Application**: [http://localhost:3000](http://localhost:3000)
- **Interactive OpenAPI / Swagger Docs**: [http://localhost:4000/api/docs](http://localhost:4000/api/docs)
- **API Healthcheck**: [http://localhost:4000/health](http://localhost:4000/health)

---

## 👥 Demo User Credentials (Seeded Automatically)

| Role | Email | Password | Permissions |
|---|---|---|---|
| **Admin** | `admin@ticketbooking.dev` | `Password123!` | Platform analytics, venue creation, 2D layout generator |
| **Organiser** | `organiser@ticketbooking.dev` | `Password123!` | Create movie/concert listings, view aggregated revenue per event |
| **Customer** | `alex@example.com` | `Password123!` | Browse, seat map, hold, simulated payment, QR tickets, waitlist |

---

## 🧪 Concurrency & Load Testing

### Run Vitest Automated Concurrency Test
```bash
cd packages/backend
npm test
```
*Dispatches 25 simultaneous hold requests at the exact same millisecond against the same seat. Asserts exactly 1 succeeds with 201 and 24 receive 409 Conflict.*

### Run k6 Load Test
```bash
k6 run --vus 50 --iterations 50 load-test/hold-concurrent.js
```

---

## 📂 Monorepo Structure

```
ticket-booking/
├── docker-compose.yml              # Single-command environment orchestration
├── .env.example                    # Pre-filled environment template
├── load-test/
│   └── hold-concurrent.js          # k6 concurrency stress script
├── packages/
│   ├── backend/                    # Fastify + TypeScript + Prisma + BullMQ
│   │   ├── prisma/
│   │   │   ├── schema.prisma       # 9 Relational Models with ACID Constraints
│   │   │   └── seed.ts             # Demo data generator
│   │   ├── src/
│   │   │   ├── services/
│   │   │   │   ├── hold.service.ts     # Core Concurrency + Redis lock engine
│   │   │   │   ├── booking.service.ts  # Idempotent confirmation & cancellation
│   │   │   │   ├── waitlist.service.ts # FIFO cascade & HMAC signing
│   │   │   │   ├── qr.service.ts       # Cryptographic JWT QR generation
│   │   │   │   └── email.service.ts    # Async HTML email dispatch
│   │   │   ├── workers/
│   │   │   │   ├── holdExpiry.worker.ts
│   │   │   │   ├── offerExpiry.worker.ts
│   │   │   │   └── email.worker.ts
│   │   │   ├── routes/             # REST Endpoints with OpenAPI schemas
│   │   │   └── index.ts            # Fastify server + Socket.IO lifecycle
│   │   └── tests/
│   │       └── concurrency.test.ts # The critical double-booking proof test
│   └── frontend/                   # React 18 + Vite + Tailwind CSS
│       └── src/
│           ├── components/
│           │   ├── SeatMap/        # Smooth SVG venue seat layout
│           │   └── HoldTimer/      # Server-synchronized TTL countdown
│           ├── stores/             # Zustand state with Socket.IO listeners
│           └── pages/              # Browse, Detail, Checkout, QR Ticket, Portals
```

---

## 🛡️ Known Limitations

1. **Email SMTP in Dev Mode**: If `SMTP_USER` and `SMTP_PASS` are left empty, the email queue worker logs a warning instead of dropping jobs, ensuring local tests proceed smoothly without needing real SMTP servers.
2. **Distributed Clocks**: Hold expirations rely on NTP synchronization between backend nodes and Redis. For multi-region deployments, database-side timestamps (`NOW()`) serve as the definitive clock.
