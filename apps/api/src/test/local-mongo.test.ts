/**
 * The test publisher uses a stand-in scanner, so it may only ever be pointed at the
 * in-memory test server. Strings only: nothing here opens a connection, and every other
 * host is a made-up one under the reserved ".invalid" name.
 */
import { describe, expect, it } from 'vitest';
import { isLocalTestMongoUri } from './local-mongo.js';

const HOST = 'mongodb://127.0.0.1:27017';
const DB = 'msf_test_0a1b2c3d';

describe('isLocalTestMongoUri', () => {
  it.each([
    ['a replica set test server', `${HOST}/${DB}?replicaSet=testset`],
    ['a standalone test server', `${HOST}/${DB}`],
    ['the lowest port', `mongodb://127.0.0.1:1/${DB}`],
    ['the highest port', `mongodb://127.0.0.1:65535/${DB}`],
  ])('accepts %s', (_name, uri) => {
    expect(isLocalTestMongoUri(uri)).toBe(true);
  });

  it.each([
    // Ways to reach another machine while still starting like a local address.
    ['the local address used as a user name', `mongodb://127.0.0.1:x@db.example.invalid/${DB}`],
    [
      'a numeric password before another host',
      `mongodb://127.0.0.1:27017@db.example.invalid/${DB}`,
    ],
    ['a second host', `${HOST},db.example.invalid:27017/${DB}`],
    ['a second host without a port', `${HOST},db.example.invalid/${DB}`],
    ['a proxy option', `${HOST}/${DB}?proxyHost=db.example.invalid`],
    [
      'a proxy option after the replica set',
      `${HOST}/${DB}?replicaSet=testset&proxyHost=db.example.invalid`,
    ],
    // Anything else that is not exactly what the test server gives out.
    ['login details for the local server', `mongodb://user:secret@127.0.0.1:27017/${DB}`],
    ['another host', `mongodb://db.example.invalid:27017/${DB}`],
    [
      'a host that only starts like the local one',
      `mongodb://127.0.0.1.example.invalid:27017/${DB}`,
    ],
    ['localhost by name', `mongodb://localhost:27017/${DB}`],
    ['an SRV address', `mongodb+srv://127.0.0.1/${DB}`],
    ['no port', `mongodb://127.0.0.1/${DB}`],
    ['port zero', `mongodb://127.0.0.1:0/${DB}`],
    ['a port out of range', `mongodb://127.0.0.1:65536/${DB}`],
    ['another database on the local machine', `${HOST}/marafiq`],
    ['a database that only starts like a test one', `${HOST}/${DB}_live`],
    ['no database', `${HOST}/`],
    ['another replica set', `${HOST}/${DB}?replicaSet=rs0`],
    ['another option', `${HOST}/${DB}?directConnection=true`],
    ['a fragment', `${HOST}/${DB}#x`],
    ['a leading space', ` ${HOST}/${DB}`],
    ['a trailing line', `${HOST}/${DB}\ndb.example.invalid`],
    ['a trailing newline', `${HOST}/${DB}\n`],
    ['nothing', ''],
  ])('rejects %s', (_name, uri) => {
    expect(isLocalTestMongoUri(uri)).toBe(false);
  });
});
