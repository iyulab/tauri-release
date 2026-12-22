// node --test tests/updater.test.mjs — latest.json for more than one platform (actions/updater/updater.mjs).
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { test } from 'node:test'
import { manifestWith, releaseAssets, releaseProblem } from '../actions/updater/updater.mjs'

const wrap = (...lines) => Buffer.from(lines.join('\n') + '\n').toString('base64')

/** A minisign key pair as Tauri writes it: the wrapped public key, and what signs bytes (bound to a version, or not). */
function key() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const id = createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest().subarray(0, 8)
  return {
    pubkey: wrap('untrusted comment: key', Buffer.concat([Buffer.from('Ed'), id, publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)]).toString('base64')),
    sign(bytes, version) {
      const signature = sign(null, createHash('blake2b512').update(bytes).digest(), privateKey)
      const comment = version ? `timestamp:1\tfile:a\tversion:${version}` : 'timestamp:1\tfile:a'
      return wrap('untrusted comment: signature', Buffer.concat([Buffer.from('ED'), id, signature]).toString('base64'),
        `trusted comment: ${comment}`, sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey).toString('base64'))
    },
  }
}

const download = 'https://github.com/example/app/releases/download/v1.2.0/'
const files = { 'App_1.2.0_x64-setup.exe': Buffer.from('installer'), 'App.app.tar.gz': Buffer.from('archive') }
const mine = key()
const windows = (version) => ({
  version: '1.2.0', notes: 'What changed', pub_date: '2026-01-02T03:04:05Z',
  platforms: { 'windows-x86_64': { signature: mine.sign(files['App_1.2.0_x64-setup.exe'], version), url: `${download}App_1.2.0_x64-setup.exe` } },
})
const mac = (over = {}) => ({ platform: 'darwin-aarch64', version: '1.2.0', signature: mine.sign(files['App.app.tar.gz'], '1.2.0'), url: `${download}App.app.tar.gz`, ...over })
const check = (manifest, over = {}) => releaseProblem(manifest, { version: '1.2.0', download, pubkey: mine.pubkey, platform: 'darwin-aarch64', read: (n) => files[n], ...over })

test('a platform is added and the rest of latest.json stays as it was', () => {
  const base = windows('1.2.0')
  const both = manifestWith(base, mac({ notes: 'ignored' }))
  assert.deepEqual({ ...both, platforms: { 'windows-x86_64': both.platforms['windows-x86_64'] } }, base)
  assert.equal(both.platforms['darwin-aarch64'].url, `${download}App.app.tar.gz`)
  assert.equal(check(both), null)
  assert.equal(check(manifestWith(null, mac())), null)
  assert.throws(() => manifestWith({ ...base, version: '1.1.0' }, mac()), /says version '1\.1\.0'/)
})

test('every platform is checked, not only the one added', () => {
  assert.equal(check(manifestWith(windows(), mac())), null, 'another tool\'s signature may name no version')
  assert.match(check(manifestWith(windows('1.1.0'), mac())), /^windows-x86_64 .*bound to version '1\.1\.0'/)
  assert.match(check(manifestWith(windows('1.2.0'), mac({ signature: mine.sign(files['App.app.tar.gz']) }))), /^darwin-aarch64 .*\(none\)/)
  assert.match(check(manifestWith(windows('1.2.0'), mac()), { read: (n) => n.endsWith('.exe') ? Buffer.from('other') : files[n] }), /^windows-x86_64 .*other bytes/)
  assert.match(check(manifestWith(windows('1.2.0'), mac({ signature: key().sign(files['App.app.tar.gz'], '1.2.0') }))), /another key/)
  assert.match(check(windows('1.2.0')), /no darwin-aarch64 entry/)
})

test('an entry that points outside the release is refused', () => {
  for (const url of ['https://example.com/App.app.tar.gz', `${download}../v1.1.0/App.app.tar.gz`, `${download}..%2Fx`, download])
    assert.throws(() => releaseAssets(manifestWith(null, mac({ url })), download), /outside this release/)
})
