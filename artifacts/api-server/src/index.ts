import app from "./app.js";
import { initTelegramBot } from "./routes/telegram.js";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error("PORT environment variable is required but was not provided.");
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, () => {
  console.log(`🌸 Isha API Server listening on port ${port}`);
  initTelegramBot();
});
