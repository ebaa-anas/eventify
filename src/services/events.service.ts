import { prisma } from "../infra/db.ts";
import { HttpError } from "../errors/HttpError.ts";
import { redis } from "../infra/redis.ts";
import { eventRepository } from "../repositories/events.repository.ts";
import type { CreateEventInput, EventsQuery, UpdateEventInput } from "../schemas/events.schema.ts";

const DETAIL_TTL = 60;

// --- cache metrics ---
let hits = 0;
let misses = 0;
let lookups = 0;

function recordHit() {
  hits++;
  lookups++;
  maybeLog();
}

function recordMiss() {
  misses++;
  lookups++;
  maybeLog();
}

function maybeLog() {
  if (lookups % 100 === 0) {
    logMetrics();
  }
}

function logMetrics() {
  const ratio = hits + misses === 0 ? 0 : hits / (hits + misses);
  console.log(JSON.stringify({ hits, misses, ratio: Number(ratio.toFixed(2)) }));
}

setInterval(logMetrics, 60_000);

// --- cache-aside ---

export async function getEvent(id: string) {
  const key = `event:${id}`;
  const cached = await redis.get(key);
  if (cached) {
    recordHit();
    return JSON.parse(cached);
  }
  recordMiss();

  const event = await eventRepository.findById(id);
  if (!event) return null; // TODO: negative caching later

  const jitter = Math.floor(Math.random() * 15);
  await redis.set(key, JSON.stringify(event), { EX: DETAIL_TTL + jitter });
  return event;
}

// every query param changes the result, so all of them go into the key -
// otherwise ?venue=x could be served the unfiltered page from the cache
function listCacheKey(version: string, params: EventsQuery) {
  const parts = [
    `page=${params.page}`,
    `limit=${params.limit}`,
    `venue=${params.venue ?? ""}`,
    `from=${params.from?.toISOString() ?? ""}`,
    `to=${params.to?.toISOString() ?? ""}`,
    `sort=${params.sort ?? ""}`,
  ];
  return `events:list:${version}:${parts.join("&")}`;
}

export async function listEvents(params: EventsQuery) {
  const v = (await redis.get("events:list:v")) ?? "0";
  const key = listCacheKey(v, params);

  const cached = await redis.get(key);
  if (cached) {
    recordHit();
    return JSON.parse(cached);
  }
  recordMiss();

  const [data, total] = await eventRepository.list(params);
  const result = { data, total };

  const jitter = Math.floor(Math.random() * 15);
  await redis.set(key, JSON.stringify(result), { EX: DETAIL_TTL + jitter });
  return result;
}

// bumping the version makes every cached list page stale at once
async function invalidateLists() {
  await redis.incr("events:list:v");
}

export async function createEvent(organizerId: string, data: CreateEventInput) {
  const created = await eventRepository.create(organizerId, data);
  await invalidateLists();
  return created;
}

export async function updateEvent(id: string, data: UpdateEventInput) {
  const updated = await eventRepository.update(id, data);
  await redis.del(`event:${id}`);
  await invalidateLists();
  return updated;
}

export async function deleteEvent(id: string) {
  // bookings still point at this event (foreign key) - that's the caller's
  // problem to sort out, not a server error. Checked up front because the
  // error code Postgres raises for this differs between versions.
  const bookings = await prisma.booking.count({ where: { eventId: id } });
  if (bookings > 0) {
    throw HttpError.conflict("Event has bookings and can't be deleted");
  }
  await eventRepository.remove(id);
  await redis.del(`event:${id}`);
  await invalidateLists();
}