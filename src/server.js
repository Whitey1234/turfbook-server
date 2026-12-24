import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
const serverDirectory = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(serverDirectory, '../.env') });
const [{ default: app }, { connectDatabase, closeDatabase }] = await Promise.all([
  import('./app.js'),
  import('./config/db.js'),
]);
for (const key of ['MONGODB_URI', 'JWT_SECRET', 'CLIENT_URL'])
  if (!process.env[key]) throw new Error(`${key} is required`);
if (process.env.SSLCOMMERZ_IS_LIVE === 'true')
  throw new Error('Live SSLCommerz mode is disabled; use sandbox only');
try {
  await connectDatabase(process.env.MONGODB_URI);
} catch {
  console.error(
    'MongoDB connection or index initialization failed. Check Atlas network access and environment configuration.'
  );
  process.exit(1);
}
const port = Number(process.env.PORT) || 4000;
const server = app.listen(port, () => console.log(`TurfBook API listening on ${port}`));
async function shutdown(signal) {
  console.log(`${signal}: closing server`);
  server.close(async () => {
    await closeDatabase();
    process.exit(0);
  });
}
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
