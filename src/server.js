'use strict';
const path = require('node:path');
const { createApp } = require('./app');

const PORT = Number(process.env.MONEI_PORT) || 8810;
const HOST = '127.0.0.1'; // local only: never listen on other interfaces
const dataDir = process.env.MONEI_DATA_DIR ? path.resolve(process.env.MONEI_DATA_DIR) : path.join(__dirname, '..', 'data');

const { app, close } = createApp({ dataDir, port: PORT });
const server = app.listen(PORT, HOST, () => {
  console.log(`Monei Finance is running at http://${HOST}:${PORT}`);
  console.log(`Data folder: ${dataDir}`);
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Is Monei Finance already running? Open http://${HOST}:${PORT}`);
  else console.error(e);
  process.exit(1);
});
let stopping = false;
async function stop() {
  if (stopping) return; stopping = true;
  server.close();
  try { await close(); } catch { /* ignore */ }
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
