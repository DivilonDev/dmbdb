# Security Policy

## Supported versions

| Version or branch | Supported |
| --- | --- |
| Latest release on `main` | Yes |
| `dev` | Best effort |
| Older branches and releases | No |

## Reporting a vulnerability

Do not open a public issue, discussion, or Discord thread for a suspected
vulnerability.

Use GitHub's private vulnerability reporting flow:

1. Open the repository's **Security** tab.
2. Select **Report a vulnerability**.
3. Include reproduction steps, impact, the affected version or commit, and any
   suggested mitigation.

If private reporting is unavailable, contact a maintainer directly and share
the details privately.

## Response targets

- Initial triage response: within 7 days.
- Status update after validation: within 14 days.
- Fix and disclosure timing depends on severity, exploitability, and release
  risk.

## Scope

This policy covers the dmbdb frontend, its Nuxt server middleware, embedded
service proxying, WebSocket routing, authentication-related browser behavior,
dependencies, and repository workflows.

Reports that originate in the DUMB backend should follow the
[DUMB security policy](https://github.com/I-am-PUID-0/DUMB/security/policy).
Vulnerabilities in an upstream application embedded by dmbdb should normally
be reported to that application's maintainers unless dmbdb introduces or
amplifies the issue.

## Dependency advisory follow-up

- `domutils@3.2.2` remains in the `nuxt-svgo` → SVGO 4.1.0 → `css-select` 6
  chain and is covered by six open
  [Dependabot advisories](https://github.com/DivilonDev/dmbdb/security/dependabot).
  The patched `domutils` 4.1.0 requires the `domhandler` 6 dependency stack,
  while SVGO 4.1.0 currently declares `css-select@^6`; forcing the incompatible
  major stack is deferred until SVGO supports it.
- `koa@2.16.4` is pulled in by the development-only `tailwind-config-viewer`.
  The [upstream advisory](https://github.com/advisories/GHSA-hmmp-q352-cg4j)
  currently lists no patched version, so this dependency remains pending an
  upstream fix.

## Safe handling

Do not include live credentials, tokens, cookies, API keys, personal data, or
private deployment details in a report unless they are essential and have been
redacted as far as possible.
