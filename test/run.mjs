// node test/run.mjs — unit tests with fake data only.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { readExport, parseCSV } from '../lib/csv.js';
import { buildQueue, siteKey, registrable, hostMatches, changePasswordUrl } from '../lib/sites.js';
import * as V from '../lib/vault.js';
import { parseOtpauth, totp } from '../lib/totp.js';

let n = 0; const t = async (name, fn) => { await fn(); n++; console.log('ok -', name); };
const fx = f => readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8');

await t('csv: quotes, commas, newlines, BOM', () => {
  const r = parseCSV('﻿a,b\n"x,1","he said ""hi"""\n"multi\nline",z\n');
  assert.deepEqual(r, [['a', 'b'], ['x,1', 'he said "hi"'], ['multi\nline', 'z']]);
});
await t('csv: detects formats', () => {
  assert.equal(readExport(fx('google-1.csv'), 'g1').kind, 'Chrome / Google');
  assert.equal(readExport(fx('apple.csv'), 'apple').kind, 'Apple Passwords');
  assert.throws(() => readExport('foo,bar\n1,2', 'x'));
});
await t('sites: keys', () => {
  assert.equal(siteKey('https://accounts.evernote.com/login'), 'evernote.com');
  assert.equal(siteKey('https://login.example.co.uk/'), 'example.co.uk');
  assert.equal(siteKey('android://abc==@com.spotify.music/'), 'spotify.com');
  assert.equal(siteKey('https://www.icloud.com/'), 'apple.com');
  assert.equal(siteKey('', 'aa.com (W500XL9)'), 'aa.com');
  assert.equal(registrable('a.b.gmail.com'), 'google.com');
  assert.ok(hostMatches('accounts.binance.com', ['binance.com']));
  assert.ok(!hostMatches('binance.com.evil.io', ['binance.com']));
  assert.ok(!hostMatches('notbinance.com', ['binance.com']));
});
const entries = ['google-1.csv', 'google-2.csv', 'apple.csv'].flatMap(f => readExport(fx(f), f).entries);
const { sites, stats } = buildQueue(entries);
const S = k => sites.find(s => s.key === k);
await t('queue: email providers first, then alphabetical', () => {
  assert.deepEqual(sites.slice(0, 2).map(s => s.key), ['google.com', 'apple.com']);
  const rest = sites.slice(2).map(s => s.key);
  assert.deepEqual(rest, [...rest].sort());
});
await t('queue: grouped by username, identical passwords merged, distinct kept', () => {
  const ev = S('evernote.com');
  assert.equal(ev.users.length, 2);
  const me = ev.users.find(u => u.u.toLowerCase() === 'jdemo@gmail.com');
  assert.deepEqual(me.olds.map(o => o.p).sort(), ['Ev3rn0te-demo', 'summer2019']);
  assert.deepEqual(me.olds.find(o => o.p === 'Ev3rn0te-demo').src.sort(), ['apple.csv', 'google-1.csv']);
  assert.ok(me.otp.startsWith('otpauth://'));
  assert.equal(S('binance.com').users[0].olds.length, 1);
  assert.equal(S('binance.com').users[0].olds[0].src.length, 2);
  assert.equal(S('example.co.uk').users[0].olds[0].p, 'has,comma "quoted"');
  assert.ok(!S('neverpw.com'));
  assert.equal(stats.skippedNoPassword, 1);
  assert.equal(stats.duplicates, 3);
});
await t('queue: login and change-password URLs', () => {
  assert.match(S('evernote.com').loginUrl, /login/i);
  assert.equal(changePasswordUrl(S('binance.com')), 'https://accounts.binance.com/.well-known/change-password');
  assert.equal(S('aa.com').loginUrl, 'https://aa.com/');
});
await t('vault: round trip, wrong passphrase rejected', async () => {
  const { key, blob } = await V.create('correct horse battery', { sites });
  assert.ok(!JSON.stringify(blob).includes('summer2019'));
  const { data } = await V.unlock('correct horse battery', blob);
  assert.equal(data.sites.length, sites.length);
  await assert.rejects(V.unlock('wrong passphrase!!', blob));
  const k2 = await V.importKey(await V.exportKey(key));
  assert.equal((await V.open(k2, blob)).sites.length, sites.length);
  const big = { s: 'x'.repeat(500000) };
  assert.equal((await V.open(key, await V.seal(key, V.unb64(blob.salt), big))).s.length, 500000);
});
await t('totp: RFC 6238 vectors', async () => {
  const p = parseOtpauth('otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8');
  assert.equal(await totp(p, 59000), '94287082');
  assert.equal(await totp(p, 1111111109000), '07081804');
  assert.equal(parseOtpauth('https://nope'), null);
});
console.log(`\n${n} passed`);
