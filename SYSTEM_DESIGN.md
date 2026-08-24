# System Design: Production-Grade High-Concurrency Ticket Booking System

## 1. Concurrency Prevention & Atomic Seat Holding

Preventing double-booking under extreme concurrency (e.g., thousands of fans hitting "Hold Seat 14B" at the exact same millisecond) requires a defense-in-depth architectural strategy combining an ultra-low latency distributed cache with ACID relational guarantees.

### Fast-Path Defense: Atomic Redis Distributed Locking
When a customer attempts to select a seat, the system issues an atomic Redis command:
```redis
SET seat:lock:{showSeatId} {userId} NX PX {HOLD_TTL_MS}
```
Because Redis executes commands single-threaded with sub-millisecond execution times, only one incoming request receives `OK` (`NX = 1`). All remaining concurrent attempts immediately fail at the cache layer with `nil` and return an HTTP `409 Conflict`. This sheds 99% of contention load away from the primary database.

### Source-of-Truth Defense: Atomic Database Row Mutation
To guard against cache evictions, node failovers, or cold starts, the relational database (PostgreSQL) acts as the durable source of truth. Within a single transaction, the backend executes an atomic conditional update:
```sql
UPDATE show_seats 
SET status = 'HELD' 
WHERE id = :showSeatId AND status = 'AVAILABLE';
```
PostgreSQL row-level write locks ensure serial execution of updates on the exact same row. If the row was mutated by a concurrent transaction, `affected_rows` returns `0`, immediately aborting the transaction and rolling back any intermediate state.

---

## 2. Seat Hold & TTL Expiry Lifecycle

1. **Acquire & Persist**: Upon passing both locks, a `SeatHold` record is inserted with `expires_at = NOW() + HOLD_TTL_MS` (default 10 minutes) and the seat status becomes `HELD`.
2. **Job Scheduling (BullMQ)**: A delayed job (`expire-hold`) is scheduled in BullMQ with `delay = HOLD_TTL_MS`. BullMQ utilizes Redis sorted sets (`ZSET`) to efficiently manage millions of delayed timers with zero CPU polling overhead. The generated BullMQ `jobId` is stored in `SeatHold.bull_job_id`.
3. **Real-time Push**: A WebSocket event (`seat:status` = `HELD`) is broadcast to the show's Socket.IO room, transitioning the seat color in all connected browser sessions without requiring page refreshes.
4. **Hold Resolution**:
   - **Checkout Completion**: If the customer completes payment, the status atomically flips to `BOOKED`, the Redis hold key is deleted, and the pending BullMQ expiry job is removed via `job.remove()`.
   - **TTL Expiration**: If the timer runs out without payment, the BullMQ worker executes, marks the seat back to `AVAILABLE`, deletes the Redis key, emits a WebSocket broadcast, and triggers the waitlist cascade.

---

## 3. Waitlist Auto-Assignment & Cascade Mechanism

When a show category sells out, users can join a FIFO waitlist queue stored in Postgres ordered by `joined_at`.

1. **Triggering**: Upon booking cancellation or hold expiration in a sold-out show, the system queries the oldest active entry:
   ```sql
   SELECT * FROM waitlist_entries 
   WHERE show_id = :showId AND category = :category AND status = 'WAITING' 
   ORDER BY joined_at ASC LIMIT 1;
   ```
2. **Time-Limited Offer Generation**: The seat is temporarily locked (`HELD`) and a `WaitlistOffer` is generated with a dedicated 15-minute expiration timestamp (`expires_at`).
3. **Cryptographic Link Signing**: To prevent link spoofing and tampering, the claim link includes a HMAC-SHA256 signature:
   $$\text{token} = \text{HMAC-SHA256}(\text{QR\_SECRET}, \text{offerId} \parallel \text{expiresAtMs})$$
   Claim verification validates this signature using timing-safe comparison (`crypto.timingSafeEqual`).
4. **Decoupled Notification**: The email notification containing the signed claim URL is dispatched asynchronously through the `emailQueue` (BullMQ), preventing SMTP latencies from degrading API response times.
5. **Automated Cascade**: A BullMQ `offer-expiry` delayed job is scheduled for 15 minutes. If the customer does not claim or explicitly declines the offer, the job marks the offer as `EXPIRED` and recursively invokes the cascade function to offer the seat to the next person in line.

---

## 4. Ticket Security & Idempotency

- **Cryptographically Signed QR Tokens**: Tickets encode a signed JWT token containing `bookingRef`, `userId`, `showId`, issuer, and audience claims. Venue entry scanners verify the token signature using the secret key, rendering forged ticket IDs impossible.
- **Idempotent Bookings**: The booking endpoint accepts an `Idempotency-Key` HTTP header. Repeated submissions (such as rapid double-clicks or mobile network retries) detect existing matching keys, returning the original booking confirmation without charging or creating duplicate rows.
