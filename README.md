# Eventify

A REST API for publishing events and booking seats, built with Node.js, TypeScript, Express, PostgreSQL and Redis.

Organizers publish events and attendees book them. When an event fills up, new bookings join a waitlist, and a background worker promotes the next person automatically when someone cancels.

## Highlights

- **No overselling:** every booking runs in a Serializable Postgres transaction that checks capacity.
- **Automatic waitlist:** cancelling a seat queues a job that promotes the oldest waitlisted booking.
- **Solid auth:** argon2id passwords, 15-minute JWTs, rotating refresh tokens in httpOnly cookies, plus role and ownership checks.
- **Redis:** cache-aside caching for events and rate limiting on login.
- **One source of truth for validation:** the same Zod schemas validate requests and generate the OpenAPI 3.1 spec.
- **Tested:** integration tests against a real database, run by GitHub Actions on every pull request.

## Tech stack

| Area | Tools |
| --- | --- |
| Runtime | Node.js 24, TypeScript (strict, ESM), run directly with Node's built-in type stripping |
| API | Express 5, Zod 4 |
| Database | PostgreSQL, Prisma 7 |
| Cache, rate limits, jobs | Redis, BullMQ |
| Auth | argon2id, JWT, rotating refresh tokens |
| API docs | OpenAPI 3.1 with zod-openapi |
| Testing | Vitest, Supertest |
| CI and hosting | GitHub Actions, Render, Neon (Postgres), Upstash (Redis) |

## Architecture

```
Client
  |
  v
Express routes
  |   middleware: auth, roles, Zod validation, rate limiting
  v
Controllers --> Services --> Repositories (Prisma) --> PostgreSQL
                   |
                   +--> Redis (cache, rate-limit counters)
                   |
                   +--> BullMQ queues --> Worker process
                                          (confirmation emails, waitlist promotion)
```

Each layer has one job: routes wire up middleware, controllers handle HTTP, services hold the business rules, and repositories talk to the database. Errors are thrown as `HttpError` anywhere in the stack and turned into a consistent JSON response by a single error middleware. The worker runs as its own process, so slow jobs like sending email never hold up an API request.

## Features

- **Events:** anyone can browse. `GET /v1/events` supports `page`, `limit`, `venue`, `from`, `to` and `sort=startsAt:asc|desc`. Organizers and admins create, update and delete events, and an organizer can only change the events they own.
- **Bookings:** one booking per user per event (a duplicate returns 409). When an event is full, the booking is saved as `WAITLISTED`. Cancelling marks a booking `CANCELLED`, and booking the same event again reuses that row.
- **Waitlist promotion:** the worker promotes the oldest waitlisted booking inside its own transaction, and running the same job twice is safe.
- **Confirmation emails:** sent from a background job (an Ethereal test inbox in development), with 5 attempts, exponential backoff with jitter, and failed jobs kept as a dead-letter queue.
- **Caching:** event details and lists are cached in Redis with a TTL plus random jitter. List keys include every query parameter. Creating, updating or deleting an event clears its cached copy and bumps a version number used in the list keys. The hit/miss ratio is logged every 100 lookups and every 60 seconds.
- **Authentication:** login returns a 15-minute access token and sets a refresh token in an httpOnly, SameSite=strict cookie that only `/v1/auth/refresh` receives. Refresh tokens are stored as SHA-256 hashes, rotated on every use, and can't be used twice. An unknown email and a wrong password get the same error.
- **Authorization:** `requireAuth` and `requireRole` middleware, plus ownership checks on events and bookings, so a user can't read or change someone else's data by guessing an id.
- **Rate limiting:** 5 login attempts per minute per client IP, counted in Redis.
- **Config:** environment variables are validated with Zod at startup, so a missing secret stops the app before it serves anything.

## API

| Method | Path | Access |
| --- | --- | --- |
| GET | `/health` | Public |
| GET | `/openapi.json` | Public |
| POST | `/v1/auth/signup` | Public |
| POST | `/v1/auth/login` | Public, rate limited |
| POST | `/v1/auth/refresh` | Refresh cookie |
| GET | `/v1/events` | Public |
| GET | `/v1/events/:id` | Public |
| POST | `/v1/events` | Organizer or admin |
| PATCH | `/v1/events/:id` | Event owner or admin |
| DELETE | `/v1/events/:id` | Event owner or admin |
| POST | `/v1/bookings` | Logged in |
| GET | `/v1/bookings/:id` | Booking owner |
| DELETE | `/v1/bookings/:id` | Booking owner |
| GET, POST | `/v1/venues` | Public |
| GET, PATCH, DELETE | `/v1/venues/:id` | Public |

The request and response schemas are in `/openapi.json`.

## Project structure

```
src/
  routes/         Express routers
  controllers/    request and response handling
  services/       business logic (bookings, event caching, auth)
  repositories/   Prisma data access
  schemas/        Zod schemas, also used for the OpenAPI spec
  middleware/     auth, roles, validation, rate limiting, errors
  security/       password hashing, JWT, refresh tokens
  jobs/           BullMQ queues
  infra/          Postgres, Redis and mailer clients
  app.ts          Express app
  server.ts       API entry point
  worker.ts       background worker
prisma/           schema, migrations, seed script
tests/            integration tests
```

## Running it locally

You'll need Node.js 24 or later and Docker.

```bash
git clone https://github.com/ebaa-anas/eventify.git
cd eventify
npm install

# Postgres on port 5433 and Redis on port 6379
docker compose up -d

# then set JWT_ACCESS_SECRET (32+ random characters) and SEED_PASSWORD
cp .env.example .env

npx prisma migrate deploy
npx prisma generate
npx prisma db seed

npm run dev   # API on http://localhost:3000
```

To process emails and waitlist promotions, start the worker in a second terminal:

```bash
npm run worker
```

The seed script creates two organizers, an admin, 20 attendees and a handful of events. Every seeded account uses the password you set in `SEED_PASSWORD`.

## Tests

The integration tests call the API through Supertest against a real Postgres database. They cover signup, login and refresh-token rotation, the organizer-only rule on creating events, duplicate bookings, cancel then rebook, and cache invalidation after an update.

The tests use a separate `eventify_test` database, so create it once and apply the migrations:

```bash
docker compose exec postgres createdb -U eventify eventify_test
DATABASE_URL=postgresql://eventify:eventify@localhost:5433/eventify_test npx prisma migrate deploy

npm run typecheck
npm test
```

## Deployment

The API is hosted on Render, with Neon for Postgres and Upstash for Redis. `start.sh` applies pending migrations with `prisma migrate deploy` and then starts the server, which listens on `PORT` (3000 by default).

## What I'd add next

- Move venues from the in-memory store into Postgres and put them behind auth
- Add CORS and security headers with helmet
- Rate limit bookings per user, not only login
