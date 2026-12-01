# Changelog

All notable changes to this project are documented here. Pi reads this file to show package
updates, so keep the version headings in the `## [x.y.z]` form.

## [0.1.0]

First public release.

- Pi plugin that serves Agent Client Protocol v1 on stdio as `pi acp`
- `install.sh` one-liner: clones the plugin, installs dependencies, and writes a `pi` wrapper,
  with backup, idempotency, `--uninstall`, and `--dry-run` support
- Launcher no longer depends on a fixed directory layout or on prebuilt `dist/` output: it
  locates the real Pi binary from `PI_REAL_PI`, a managed install, or `PATH` while skipping
  pi-acp wrappers
- Session config options: model, thinking, auto-compaction, approval policy
- Approval policy with `approvals.json` (`policy`, `yolo`, `readonly` modes)
- `ask` tool, plan tool and ACP `plan` updates, session titles, MCP servers, slash commands
- Package metadata: `@wenzewoo/pi-acp`, peer dependencies on the Pi SDK, repository, changelog
