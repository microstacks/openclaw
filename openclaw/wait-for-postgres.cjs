const fs = require("node:fs/promises");
const net = require("node:net");
const { setTimeout: sleep } = require("node:timers/promises");

const config = require("/home/node/.openclaw/openclaw.json");
const bundled = config.database?.postgres?.connection?.provider === "microstacks-postgres";
const wantsPostgres = config.database?.engine === "postgres" ||
  Object.values(config.database?.families ?? {}).some(({ engine }) => engine === "postgres");
if (!bundled || (!wantsPostgres && process.env.ASSISTANT_MIGRATE_POSTGRES !== "1")) process.exit(0);

const canConnect = () => new Promise((resolve) => {
  const socket = net.createConnection({ host: "127.0.0.1", port: 5432 });
  const finish = (connected) => { socket.destroy(); resolve(connected); };
  socket.once("connect", () => finish(true));
  socket.once("error", () => finish(false));
  socket.setTimeout(1000, () => finish(false));
});

(async () => {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (await fs.access("/database-credentials/dsn").then(() => true, () => false) && await canConnect()) return;
    await sleep(1000);
  }
  console.error("OpenClaw's private PostgreSQL dependency did not become ready.");
  process.exitCode = 1;
})();
