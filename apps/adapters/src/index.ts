import { pathToFileURL } from 'node:url';
import { buildAdaptersServer } from './server.js';

export * from './server.js';
export * from './providers/accounting.js';
export * from './providers/payments.js';
export * from './providers/sms.js';
export * from './providers/parts.js';
export * from './providers/labor-data.js';
export * from './providers/plate-to-vin.js';

const isDirectEntry =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntry) {
  const port = Number.parseInt(process.env.PORT ?? '4200', 10) || 4200;
  const host = process.env.HOST ?? '0.0.0.0';

  const app = await buildAdaptersServer({ logger: true });
  await app.listen({ port, host });
  console.log(
    JSON.stringify({
      service: '@openmechanic/adapters',
      license: 'Apache-2.0',
      listening: `http://${host}:${port}`,
    }),
  );

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}
