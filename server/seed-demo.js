import { MongoClient } from "mongodb";
import { collections } from "./auth.js";
import { seedDemo } from "./demo.js";

const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane");
try {
  await client.connect();
  await seedDemo(collections(client.db()));
  console.log("Demo template ready. Open Campus Placements and start your private demo.");
} finally { await client.close(); }
