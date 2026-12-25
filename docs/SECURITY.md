# Security notes

The app is a single-user, **read-only** tool that listens on `127.0.0.1` only and has no login. This page lists
what protects it, and what does not.

## Threat model

| Threat | Handling |
|---|---|
| A web page the user has open attacks the local service (CSRF, DNS rebinding) | Host header must be a loopback name (`400` otherwise); a foreign or `null` `Origin` is refused (`403`); every non-GET request to `/api` must carry `X-Requested-With: wm-explorer` (a cross-origin page cannot send it without a CORS preflight, which is never answered); no CORS headers; `Content-Security-Policy` (own scripts + the hashed theme boot script only), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`; `/docs` and `/redoc` (CDN scripts) are not served. |
| Untrusted package content in the scanned folder | XML with DOCTYPE/ENTITY refused; max file size 50 MB; XML deeper than 100 levels or with more than 3 M elements refused; symlinks, FIFOs, devices not read (O_NOFOLLOW, O_NONBLOCK, regular files only), bounded reads; IRTNODE decoding bounded (1 MB decoded, 200 values per file); all text scanners (name search, Java tokenizer, IRTNODE payload search) run in linear time. |
| Secrets in scanned files | Values whose key looks like a secret (`pass`, `pwd`, `secret`, `token`, `credential`, `api key`, `private key`, `auth`) are stored as `[redacted]`; the opaque `IRTNODE_PROPERTY` blob and values over 4096 characters are not stored (the blob is still searched for asset names while scanning). Older databases are scrubbed by migration 0004 (the `pre-migration-*` copy taken before that upgrade is not: delete it once the upgrade has worked), and the API redacts on output as well. No passwords are asked for, stored or logged. |
| Windows credential leak through UNC paths | UNC / `\\?\` / `//host` folder paths are refused. |
| Other local users | `config`, `data`, `logs`, `backups` directories are created `0700` and backups `0600` on POSIX. On Windows the portable folder inherits its parent's ACLs: keep it in a private location. |
| Another computer or web page stops the app | `POST /api/application/shutdown` passes the request guard and is also refused unless the connection itself comes from a loopback address (forwarded-for headers are ignored). |
| Exposure to the network | Refused unless `WM_EXPLORER_ALLOW_REMOTE=true`; extra Host names via `WM_EXPLORER_ALLOWED_HOSTS`. There is no authentication, so do not do this on an untrusted network. |
| Supply chain | GitHub Actions pinned to commit SHAs, workflow tokens read-only, Dependabot for Actions, pip and npm. The release exe is not code-signed. |

## Known limits

* No authentication: anything running as the same user on the same machine can use the API.
* The Python dependencies are not locked to exact versions (`pyproject.toml` ranges); CI installs the latest allowed.
* Windows behaviour (UNC handling, DLL search order, ACLs) was reasoned about, not tested on a real machine.
* Memory use while parsing is still roughly 25x the file size for flat XML (50 MB file limit, up to 16 parallel
  readers).
