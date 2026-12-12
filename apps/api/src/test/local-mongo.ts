/**
 * The only database address a test process may be handed: exactly what the in-memory test
 * server gives out, with this run's own test database (see setup.ts). The whole string has
 * to match. A check of how it starts is not enough: in a connection string the real host
 * can follow an "@", further hosts can follow a comma, and options can name a proxy.
 */
const LOCAL_TEST_URI =
  /^mongodb:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/msf_test_[0-9a-f]{8}(\?replicaSet=testset)?$/;

export function isLocalTestMongoUri(uri: string): boolean {
  const port = LOCAL_TEST_URI.exec(uri)?.[1];
  return port !== undefined && Number(port) <= 65_535;
}
