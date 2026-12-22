# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- `actions/bundle` (and so both bundling passes of `windows.yml`): the bundler's tools — NSIS and its plugins, which the
  bundler fetches from github.com without authentication — are kept in the Actions cache, keyed by the bundler version.
  A release no longer fetches them twice, and no longer stops when those unauthenticated requests time out.

### Added

- `macos-updater.yml`: a reusable workflow for apps on tauri-plugin-updater. After the signed macOS files are on the draft,
  it signs the update archive with the app's updater key, adds `darwin-aarch64` to the draft's `latest.json` — whichever
  tool made it — checks every platform the file names with the app's public key, and attaches both. `actions/updater`
  takes `platform` and `base`.
- `actions/macos-image`: the disk image opens in a small window without a toolbar or sidebar, with large icons, the app on
  the left and Applications on the right. Without a layout, Finder put the two in name order, so for most apps the drag
  ran from right to left. The layout is written as a file before the image is made: no Finder automation, and the same
  input still gives the same content.
- `macos-signed.yml`: a reusable workflow that hands a macOS bundle to the organization's signing Mac and waits for it — the
  caller builds the bundle without a credential, this starts the signing workflow (a private repository's, started with a
  short-lived GitHub App token) that signs, notarizes, packages, checks and attaches the files to the draft release. One
  signing repository serves every app; an app adds a job that calls this workflow.
- Repository, scope and license.
- `docs/design.md`: the design of the first workflow — signing only in code-sign's reusable workflow, the
  uninstaller signed between two bundling passes (measured), the stages and the inputs.
- `docs/design.md`: the macOS release, designed (not built) — an ad hoc bundle built without the credential, every
  Mach-O file re-signed deepest first in a signing job, notarized, stapled in the no-credential jobs, a disk image and
  an update archive, a verification of the stapled copies; the signing and notarizing stages skipped while their
  inputs are empty.
- `actions/macos-image` and `actions/macos-verify`: the macOS packaging (staple, disk image with `hdiutil`, update
  archive) and its check (the image's bundle equals the archive's, the signature holds strictly with nested code, and
  with a team ID a notarized, stapled Developer ID signature Gatekeeper accepts). `self-test.yml` runs both on an ad
  hoc bundle of the fixture, with a changed bundle and an unmet team refused.
- `.github/workflows/macos.yml`: the macOS release as a reusable workflow — the caller's ad hoc bundle (a tar archive in
  an artifact) packaged into the disk image and the update archive, checked, and optionally put in a draft (added to the
  tag's draft when the Windows call made it first), which says the files are not for distribution. The Developer ID
  signing and notarizing jobs are not in it yet. `self-test.yml` calls it on the fixture's bundle.
- `.github/workflows/windows.yml`: the Windows release as a reusable workflow — sign the built files,
  bundle, sign the uninstaller and NSIS plugins, bundle again with them, sign the installer, check the
  installed copy, and optionally draft a release.
- `actions/bundle` (bundle without re-patching; collect or substitute what only the bundle produces) and
  `actions/verify` (install and check every installed file's signature).
- `self-test.yml`: both actions end to end on `tests/fixture` with a certificate made for the test.
- The updater stage, for apps that update through tauri-plugin-updater (`updater: true`): `updater-sign`
  makes the updater signature over the signed installer, bound to the version, and writes `latest.json`
  pointing at the installer asset of the release — the updater key reaches that job only, as an explicit
  secret; `verify-updater` checks both with the public key the app carries, as the installed app will;
  the draft carries them and is checked to hold the asset `latest.json` points at. `actions/updater`
  (sign or verify — the check needs nothing installed). The bundling passes no longer make updater
  artifacts whatever the caller's overlays say: there is no key there, and the installer is signed later.
- `updater-environment`: the caller's environment holding the updater key, for a key kept as an
  environment secret — passed by name, such a secret resolves only in a job that names its environment,
  and was otherwise empty.

### Fixed

- With `updater` and `draft` together, the cleanup no longer removes the updater signature and `latest.json` before
  the draft takes them: it waits for the draft (the draft failed with the artifact not found).
- The draft's tag is made on the commit the run built (`--target`), not on the default branch's head at
  the time it is published.
