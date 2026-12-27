import { startInboxChecks } from "./inbox.js";
import { createServer } from "node:http";
import { collections, ensureIndexes } from "./auth.js";
import { MongoClient } from "mongodb";
import { createApp } from "./app.js";
const client = new MongoClient(
  process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane",
  { serverSelectionTimeoutMS: 5000, maxPoolSize: 40, minPoolSize: 0, maxIdleTimeMS: 60000, waitQueueTimeoutMS: 5000 },
);
const port = Number(process.env.PORT || 3000);
try {
  await client.connect();
  const db = collections(client.db());
  const app = createApp(db);
  await ensureIndexes(db);
  const stopWorker = app.locals.calendarWorker();
  const server = createServer(app);
  server.headersTimeout = 30000;
  server.requestTimeout = 120000;
  server.keepAliveTimeout = 5000;
  const sockets = app.locals.attachSockets(server);
  const stopInbox = startInboxChecks(db,app.locals.notifications);
  server.listen(port, "127.0.0.1", () =>
    console.log("Open http://127.0.0.1:" + port),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
      stopInbox();
      stopWorker();
      sockets.close().finally(() => server.close(() => client.close()));
    });
} catch (err) {
  console.error(
    "Startup failed. Check JWT_SECRET (32+ characters), SMTP settings, MongoDB and indexes.",
    err.name,
  );
  console.error(err.message);
  await client.close();
  process.exitCode = 1;
}
