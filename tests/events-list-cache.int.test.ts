import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import { app } from "../src/app.ts";
import { prisma } from "../src/infra/db.ts";
import { redis } from "../src/infra/redis.ts";
import { resetDb, seedUserAndEvent, authHeader } from "./helpers.ts";

describe("Events list cache", () => {
  beforeEach(async () => {
    await resetDb();
    await redis.flushDb();
  });

  it("keeps filtered and unfiltered pages apart", async () => {
    const { organizer } = await seedUserAndEvent();
    await prisma.event.create({
      data: {
        title: "Other Venue Event",
        description: "lives somewhere else",
        venue: "Other Venue",
        startsAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
        capacity: 10,
        priceCents: 0,
        organizerId: organizer.id,
      },
    });

    // fill the cache with the unfiltered first page
    const all = await request(app).get("/v1/events").expect(200);
    expect(all.body.total).toBe(2);

    // same page number, but filtered - must not come back from the cache above
    const filtered = await request(app).get("/v1/events?venue=Other%20Venue").expect(200);
    expect(filtered.body.total).toBe(1);
    expect(filtered.body.data[0].venue).toBe("Other Venue");
  });

  it("shows a newly created event in a list that was already cached", async () => {
    const { organizer } = await seedUserAndEvent();

    const before = await request(app).get("/v1/events").expect(200);
    expect(before.body.total).toBe(1);

    await request(app)
      .post("/v1/events")
      .set(authHeader(organizer))
      .send({
        title: "Fresh Event",
        description: "created after the list was cached",
        startsAt: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
        capacity: 5,
        priceCents: 0,
      })
      .expect(201);

    const after = await request(app).get("/v1/events").expect(200);
    expect(after.body.total).toBe(2);
  });

  it("returns 409, not 500, when deleting an event that has bookings", async () => {
    const { organizer, user, event } = await seedUserAndEvent();

    await request(app)
      .post("/v1/bookings")
      .set(authHeader(user))
      .send({ eventId: event.id })
      .expect(201);

    await request(app)
      .delete(`/v1/events/${event.id}`)
      .set(authHeader(organizer))
      .expect(409);
  });
});
