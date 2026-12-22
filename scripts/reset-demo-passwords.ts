// Sets a new password on every account the seed script creates and signs
// them out everywhere. Run it once against a database that was seeded with
// the old hardcoded password:
//
//   DATABASE_URL=... SEED_PASSWORD=... node scripts/reset-demo-passwords.ts
import "dotenv/config";
import { prisma } from "../src/infra/db.ts";
import { hashPassword } from "../src/security/password.ts";

const newPassword = process.env.SEED_PASSWORD;
if (!newPassword || newPassword.length < 12) {
  throw new Error("SEED_PASSWORD must be set (12+ characters)");
}

const emails = [
  "organizer@example.com",
  "organizer2@example.com",
  "admin@example.com",
  ...Array.from({ length: 20 }, (_, i) => `attendee${i + 1}@example.com`),
];

const passwordHash = await hashPassword(newPassword);

const users = await prisma.user.findMany({
  where: { email: { in: emails } },
  select: { id: true },
});
const userIds = users.map((u) => u.id);

const updated = await prisma.user.updateMany({
  where: { id: { in: userIds } },
  data: { passwordHash },
});

// anyone who logged in with the old password keeps a refresh token for up
// to 7 days - revoke those so the old password stops working right away
const revoked = await prisma.refreshToken.updateMany({
  where: { userId: { in: userIds }, revokedAt: null },
  data: { revokedAt: new Date() },
});

console.log(`Updated ${updated.count} accounts, revoked ${revoked.count} refresh tokens.`);
await prisma.$disconnect();
