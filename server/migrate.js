import { MongoClient, ObjectId } from "mongodb";
import { collections } from "./auth.js";

export async function migrate({ users, applications }, id, confirmation) {
  if (!/^[0-9a-f]{24}$/.test(id)) throw Error("Provide an existing owner ObjectId.");
  const owner = await users.findOne({ _id: new ObjectId(id) });
  if (!owner) throw Error("Owner not found.");
  const unowned = { ownerId: null }; // Mongo matches null and missing fields.
  const count = await applications.countDocuments(unowned);
  if (confirmation === undefined) return { dryRun: true, email: owner.email, count };
  if (confirmation !== owner.email) throw Error("Confirmation must match the owner's normalized email.");
  const result = await applications.updateMany(unowned, { $set: { ownerId: owner._id } });
  return { dryRun: false, email: owner.email, assigned: result.modifiedCount };
}

if (import.meta.main) {
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane");
  try {
    const [id, flag, email, ...extra] = process.argv.slice(2);
    if (flag !== undefined && (flag !== "--confirm" || !email || extra.length))
      throw Error("Usage: npm run migrate -- OWNER_ID [--confirm EMAIL]");
    console.log(await migrate(collections(client.db()), id, email));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}
