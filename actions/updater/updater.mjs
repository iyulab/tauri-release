// The updater stage for apps that update through tauri-plugin-updater: write latest.json for a signed
// installer (or a macOS update archive), and check the file, its updater signature and latest.json the way
// the installed app will before it installs them. With --base, the platform is added to a latest.json
// another platform's build already made; `verify-release` then checks every platform the file names.
//
//   node updater.mjs manifest --installer <file> --sig <file.sig> --version <v> --url <url> [--notes <text>] --out <latest.json>
//                             [--platform <key>] [--base <latest.json>]
//   node updater.mjs verify   --installer <file> --sig <file.sig> --manifest <latest.json> --pubkey <base64> --version <v> --url <url>
//                             [--platform <key>]
//   node updater.mjs assets   --manifest <latest.json> --download <url prefix>
//   node updater.mjs verify-release --manifest <latest.json> --assets <dir> --download <url prefix> --pubkey <base64> --version <v> --platform <key>
//
// --platform is latest.json's key, windows-x86_64 unless given (macOS on Apple silicon: darwin-aarch64).
// `assets` prints the names of the release assets latest.json points at.
//
// The key and the signature are minisign's, as Tauri writes them: each is base64 of a text whose second
// line is base64 of the binary form — key: "Ed" · key id (8) · Ed25519 key (32); signature: algorithm (2)
// · key id (8) · signature (64). Algorithm `ED` signs the BLAKE2b-512 hash of the file, `Ed` the file
// itself. The third and fourth lines are the trusted comment and a signature over signature ‖ comment.
// The updater rejects a signature whose trusted comment names another version than latest.json's.
import { createHash, createPublicKey, verify } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const WINDOWS = 'windows-x86_64'
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex')

/** The lines of a base64-wrapped minisign text, and the binary form on its second line. */
export function unwrap(wrapped) {
  const lines = Buffer.from(wrapped.trim(), 'base64').toString('utf8').split('\n').map((l) => l.replace(/\r$/, ''))
  if (lines.length < 2 || !lines[1]) throw new Error('not a minisign key or signature')
  return { lines, bytes: Buffer.from(lines[1].trim(), 'base64') }
}

/** The name GitHub gives an uploaded asset: it turns spaces into dots. */
export function assetName(file) {
  return basename(file).replaceAll(' ', '.')
}

/**
 * Why `file` and `signature` do not verify against `pubkey` for `version` — or null when they do. With
 * `unboundOk`, a signature that names no version passes, as it does in the updater: what another tool
 * signed may not be bound to one.
 */
export function signatureProblem(file, signature, pubkey, version, { unboundOk = false } = {}) {
  const key = unwrap(pubkey).bytes
  const { bytes: sig, lines } = unwrap(signature)
  if (key.length !== 42 || key.subarray(0, 2).toString('latin1') !== 'Ed') return 'the public key is not a minisign Ed25519 key'
  if (sig.length !== 74) return 'the signature is not a minisign signature'
  if (!key.subarray(2, 10).equals(sig.subarray(2, 10))) return 'the signature was made with another key'
  const algorithm = sig.subarray(0, 2).toString('latin1')
  if (algorithm !== 'ED' && algorithm !== 'Ed') return `unknown signature algorithm '${algorithm}'`
  const publicKey = createPublicKey({ key: Buffer.concat([ED25519_SPKI, key.subarray(10)]), format: 'der', type: 'spki' })
  const message = algorithm === 'ED' ? createHash('blake2b512').update(file).digest() : file
  if (!verify(null, message, publicKey, sig.subarray(10))) return 'the signature does not match the file (it was made over other bytes)'
  const at = lines.findIndex((l) => l.startsWith('trusted comment: '))
  if (at < 0 || !lines[at + 1]) return 'the signature has no trusted comment'
  const comment = lines[at].slice('trusted comment: '.length)
  if (!verify(null, Buffer.concat([sig.subarray(10), Buffer.from(comment, 'utf8')]), publicKey, Buffer.from(lines[at + 1].trim(), 'base64'))) {
    return 'the trusted comment is not signed by the key'
  }
  const signed = comment.split('\t').find((f) => f.startsWith('version:'))?.slice('version:'.length)
  if (signed === undefined && unboundOk) return null
  if (signed !== version) return `the signature is bound to version '${signed ?? '(none)'}', not '${version}'`
  return null
}

/** Why `manifest` does not describe this installer and signature — or null when it does. */
export function manifestProblem(manifest, signature, version, url, platform = WINDOWS) {
  if (manifest.version !== version) return `latest.json says version '${manifest.version}', not '${version}'`
  const entry = manifest.platforms?.[platform]
  if (!entry) return `latest.json has no ${platform} entry`
  if (entry.signature !== signature.trim()) return 'latest.json carries another signature than the .sig file'
  if (entry.url !== url) return `latest.json points at ${entry.url}, not ${url}`
  if (Number.isNaN(Date.parse(manifest.pub_date))) return 'latest.json has no valid pub_date'
  return null
}

/** latest.json with `platform` pointing at `url`: a new one, or `base` with everything else as it was. */
export function manifestWith(base, { platform = WINDOWS, version, signature, url, notes }) {
  if (base && base.version !== version) throw new Error(`the latest.json to add to says version '${base.version}', not '${version}'`)
  const fresh = { version, ...(notes ? { notes } : {}), pub_date: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') }
  return { ...(base ?? fresh), platforms: { ...base?.platforms, [platform]: { signature: signature.trim(), url } } }
}

/** The release asset each platform of `manifest` points at — every URL must be `download` and one name. */
export function releaseAssets(manifest, download) {
  return Object.entries(manifest.platforms ?? {}).map(([platform, { url, signature }]) => {
    const name = url?.startsWith(download) ? decodeURIComponent(url.slice(download.length)) : ''
    if (!name || /[/\\]/.test(name) || name.startsWith('.')) throw new Error(`${platform} points outside this release: ${url}`)
    return { platform, name, signature }
  })
}

/** Why some platform of `manifest` would not update — or null when `platform` is there and every one would. `read` gives an asset's bytes. */
export function releaseProblem(manifest, { version, download, pubkey, platform, read }) {
  if (manifest.version !== version) return `latest.json says version '${manifest.version}', not '${version}'`
  if (Number.isNaN(Date.parse(manifest.pub_date))) return 'latest.json has no valid pub_date'
  if (!manifest.platforms?.[platform]) return `latest.json has no ${platform} entry`
  for (const asset of releaseAssets(manifest, download)) {
    const problem = signatureProblem(read(asset.name), asset.signature, pubkey, version, { unboundOk: asset.platform !== platform })
    if (problem) return `${asset.platform} (${asset.name}): ${problem}`
  }
  return null
}

function args(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw new Error(`expected --name value, got '${argv[i]}'`)
    out[argv[i].slice(2)] = argv[i + 1]
  }
  return out
}

function need(a, ...names) {
  for (const n of names) if (!a[n]) throw new Error(`--${n} is required`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...rest] = process.argv.slice(2)
  const a = args(rest)
  if (command === 'manifest') {
    need(a, 'installer', 'sig', 'version', 'url', 'out')
    const base = a.base ? JSON.parse(readFileSync(a.base, 'utf8')) : null
    const manifest = manifestWith(base, { platform: a.platform || WINDOWS, version: a.version, signature: readFileSync(a.sig, 'utf8'), url: a.url, notes: a.notes })
    writeFileSync(a.out, JSON.stringify(manifest, null, 2) + '\n')
    console.log(`${a.out}: version ${a.version} → ${a.url}`)
  } else if (command === 'verify') {
    need(a, 'installer', 'sig', 'manifest', 'pubkey', 'version', 'url')
    const signature = readFileSync(a.sig, 'utf8')
    const problem =
      signatureProblem(readFileSync(a.installer), signature, a.pubkey, a.version) ??
      manifestProblem(JSON.parse(readFileSync(a.manifest, 'utf8')), signature, a.version, a.url, a.platform || WINDOWS)
    if (problem) {
      console.error(`${basename(a.installer)}: ${problem}`)
      process.exit(1)
    }
    console.log(`${basename(a.installer)}: the updater signature verifies for ${a.version}, and latest.json points at it`)
  } else if (command === 'assets') {
    need(a, 'manifest', 'download')
    for (const name of new Set(releaseAssets(JSON.parse(readFileSync(a.manifest, 'utf8')), a.download).map((x) => x.name))) console.log(name)
  } else if (command === 'verify-release') {
    need(a, 'manifest', 'assets', 'download', 'pubkey', 'version', 'platform')
    const manifest = JSON.parse(readFileSync(a.manifest, 'utf8'))
    const problem = releaseProblem(manifest, { ...a, read: (name) => readFileSync(join(a.assets, name)) })
    if (problem) {
      console.error(problem)
      process.exit(1)
    }
    console.log(`latest.json for ${a.version}: ${Object.keys(manifest.platforms).join(', ')} — every updater signature verifies`)
  } else {
    console.error('usage: node updater.mjs manifest|verify|assets|verify-release --name value …')
    process.exit(2)
  }
}
