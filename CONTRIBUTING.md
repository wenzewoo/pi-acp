# Contributing

## Requirements

- Node >= 22.19
- A Pi installation for manual testing (`bin/pi-acp --version` should work)

## Setup

```bash
npm install
npm run typecheck
npm run build
```

The plugin loads from source: `bin/pi-acp` runs `src/bin.ts` with Node's type transform
loader, so a local checkout needs no build step. `npm run build` produces the `dist/` entry
points the npm package ships.

## Layout

| Path | Purpose |
| --- | --- |
| `src/acp/` | Protocol agent, sessions, translation, approvals, plans |
| `src/pi/` | Pi SDK resolution and host glue |
| `bin/pi-acp` | Standalone launcher installed as `pi-acp` |
| `install-dev.sh` | Development installer and uninstaller |

## Before opening a pull request

```bash
npm test        # typecheck + format check + build
shellcheck install-dev.sh bin/pi-acp
./install-dev.sh --dry-run --prefix /tmp/prefix
```

Format with `npm run format`. Do not commit `dist/` or `node_modules/`.

## ACP protocol changes

Keep to ACP stable v1. If a client capability is optional, gate the corresponding session
update on the negotiated capability instead of sending it unconditionally; a rejected update
can break the whole `session/update` stream.

## Commit messages

Conventional commits, for example `fix(approvals): ...`, `feat(session): ...`,
`docs(readme): ...`.
