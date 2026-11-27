import { loadConfig } from './config.js';
import { buildApp } from './server.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const { app } = await buildApp({ config, logger: true });

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: config.port, host: config.host });
}

main().catch((err) => {
  console.error('Failed to start OpenMechanic API:', err);
  process.exit(1);
});
