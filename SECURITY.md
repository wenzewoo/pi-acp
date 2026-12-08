# Security

pi-acp runs agent sessions with the permissions of the Pi process it is embedded in, and it
can execute shell commands and edit files on your behalf.

## Reporting

Report vulnerabilities privately through GitHub Security Advisories:
https://github.com/wenzewoo/pi-acp/security/advisories/new

Please do not open a public issue for a vulnerability. Expect a first response within a week.

## Scope notes

- The approval policy (`approvals.json`, `readonly` mode) is a tool-level restriction, not an
  OS sandbox. It cannot contain a malicious extension or a compromised model.
- `YOLO` mode runs every tool call without asking. Use it only in throwaway workspaces.
- `install-dev.sh` installs a `pi-acp` launcher under `~/.local/bin`. Review the script before
  running it; `--dry-run` prints every action without touching the system.
- The plugin never writes `approvals.json` and does not persist "always allow" decisions beyond
  the current session.
