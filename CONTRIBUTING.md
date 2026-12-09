# Contributing

## Requirements

- Node >= 22.19
- A Pi installation for manual testing (`npm run build && node dist/bin.js --version` should work)

## Setup

```bash
npm install
npm run typecheck
npm run build
```

`npm run build` produces the `dist/` entry points the npm package ships; `bin` runs
`dist/bin.js`. To run the TypeScript sources directly, use
`node --experimental-transform-types src/bin.ts`.

## Layout

| Path | Purpose |
| --- | --- |
| `src/acp/` | Protocol agent, sessions, translation, approvals, plans |
| `src/pi/` | Pi SDK resolution and host glue |

## Before opening a pull request

```bash
npm test        # typecheck + format check + build
node dist/bin.js --version
```

Format with `npm run format`. Do not commit `dist/` or `node_modules/`.

## ACP protocol changes

Keep to ACP stable v1. If a client capability is optional, gate the corresponding session
update on the negotiated capability instead of sending it unconditionally; a rejected update
can break the whole `session/update` stream.

## Releasing

`npm publish` runs from CI. Bump `version` in `package.json`, add the matching
`## [x.y.z]` entry to `CHANGELOG.md`, then push a `v<version>` tag — the tag name must be
exactly `v` plus the version, otherwise the release job stops before publishing:

```bash
git tag v0.3.3 && git push origin v0.3.3
```

Publishing needs the `NPM_TOKEN` repository secret, an npm automation (or granular
read-and-write) token for `@wenzewoo/pi-acp`.

## Commit messages

Conventional commits, for example `fix(approvals): ...`, `feat(session): ...`,
`docs(readme): ...`.
