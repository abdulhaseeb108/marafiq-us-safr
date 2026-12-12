import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Unit tests for the Durable Object logic run in plain Node with the repository's own vitest
// (this folder is not an npm workspace). `cloudflare:workers` only exists inside workerd, so
// the tests use a small stand-in for it.
export default defineConfig({
  resolve: {
    alias: {
      'cloudflare:workers': fileURLToPath(
        new URL('./src/test/cloudflare-workers.stub.ts', import.meta.url),
      ),
    },
  },
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
});
