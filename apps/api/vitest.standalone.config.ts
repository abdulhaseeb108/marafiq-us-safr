/**
 * The tests that need a database without transactions, on an in-memory standalone server:
 *
 *   npm run test:standalone -w @marafiq/api
 *
 * Only the file named here is run. It is a config file rather than a variable set in
 * package.json so that the command works in every shell.
 */
import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.config.js';

// A server named here would be used instead of the standalone one (global-setup.ts).
delete process.env.MONGODB_TEST_URI;
// Read by global-setup.ts, which runs in this process.
process.env.MONGODB_TEST_STANDALONE = '1';

export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: ['src/modules/rate-sheets/pack-transactions.standalone.test.ts'],
      // Read by the test file, which runs in a worker.
      env: { MONGODB_TEST_STANDALONE: '1' },
    },
  }),
);
