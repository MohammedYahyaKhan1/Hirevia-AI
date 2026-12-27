import { MongoClient, ObjectId } from "mongodb";
import { collections, ensureIndexes } from "./auth.js";
import { normalize } from "./challenges.js";

const BOOTSTRAP_LOCK_ID = "bootstrap-admin-v1";

export async function bootstrapAdmin(db, rawEmail, confirmation) {
  const email = normalize(rawEmail);
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw Error("Provide a valid user email address.");
  }
  const existingAdmin = await db.memberships.findOne({ role: "admin", status: "active" });
  const lockExists = await db.campusAuditLogs.findOne({ _id: BOOTSTRAP_LOCK_ID });
  if (existingAdmin || lockExists) {
    throw Error("Bootstrap has already been completed or an active admin already exists.");
  }
  const user = await db.users.findOne({ email });
  if (!user) {
    throw Error("User account not found. Register and verify the email first.");
  }
  if (user.emailVerified !== true) {
    throw Error("User email must be verified before bootstrapping admin access.");
  }
  if (confirmation === undefined) {
    return { dryRun: true, email: user.email, userId: String(user._id), role: "admin" };
  }
  if (normalize(confirmation) !== user.email) {
    throw Error("Confirmation must match the normalized user email.");
  }

  const now = new Date();
  // Atomic one-time lock via unique _id in campusAuditLogs.
  try {
    await db.campusAuditLogs.insertOne({
      _id: BOOTSTRAP_LOCK_ID,
      actorId: user._id,
      actorEmail: user.email,
      actorRole: "admin",
      action: "admin.bootstrap",
      targetType: "membership",
      targetId: String(user._id),
      institutionId: null,
      details: { oneTime: true },
      createdAt: now,
    });
  } catch (err) {
    if (err.code === 11000) {
      throw Error("Bootstrap has already been completed.");
    }
    throw err;
  }

  try {
    const membership = await db.memberships.findOneAndUpdate(
      { userId: user._id, institutionId: null },
      {
        $set: {
          institutionName: "Platform",
          role: "admin",
          status: "active",
          sharingApproved: false,
          approvedBy: user._id,
          updatedAt: now,
        },
        $setOnInsert: {
          _id: new ObjectId(),
          createdAt: now,
        },
      },
      { upsert: true, returnDocument: "after" },
    );
    return {
      dryRun: false,
      email: user.email,
      userId: String(user._id),
      membershipId: String(membership._id),
      role: "admin",
    };
  } catch (err) {
    // Roll back the lock only if membership upsert failed unexpectedly.
    await db.campusAuditLogs.deleteOne({ _id: BOOTSTRAP_LOCK_ID }).catch(() => {});
    throw err;
  }
}

if (import.meta.main) {
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane");
  try {
    const args = process.argv.slice(2);
    const emailIdx = args.indexOf("--email");
    const confirmIdx = args.indexOf("--confirm");
    const email = emailIdx >= 0 ? args[emailIdx + 1] : undefined;
    const confirm = confirmIdx >= 0 ? args[confirmIdx + 1] : undefined;
    if (!email || args.length < 2 || (confirmIdx >= 0 && !confirm)) {
      throw Error("Usage: npm run bootstrap-admin -- --email USER_EMAIL [--confirm USER_EMAIL]");
    }
    await client.connect();
    const db = collections(client.db());
    await ensureIndexes(db);
    console.log(await bootstrapAdmin(db, email, confirm));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}
