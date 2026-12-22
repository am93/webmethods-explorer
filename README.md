# webMethods Explorer

Read-only dependency explorer for IBM webMethods Integration Server 11.1.
Single Python process (FastAPI + SQLite) serving a React SPA. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Development
```
cd backend && python -m venv .venv && .venv/bin/pip install -r requirements-dev.txt && .venv/bin/pytest
cd frontend && npm ci && npm run build      # backend serves frontend/dist
scripts/start.sh                            # http://127.0.0.1:8000
```
Data lives in `.wm-explorer/` (override with `WM_EXPLORER_HOME`).

One app runs per data folder: a second start only opens the browser at the running one. The power button in the header
shuts the app down (only when started with `python -m app.portable.startup` / the executable, from the same computer).

## Themes
Settings -> Appearance: System (default, follows the OS light/dark setting live), Dark, Light and the four Catppuccin
flavours (Latte, Frappe, Macchiato, Mocha). The choice is stored in the browser (`localStorage` key `wm-explorer-theme`)
and applied before first paint by a tiny inline script in `frontend/index.html`; nothing is fetched from the network.
Colours live in one table, `frontend/src/theme/themes.ts`, which generates `themes.css` (CSS variables switched by
`<html data-theme>`). After editing the table run `npx vitest run src/theme -u`; the tests check that every theme defines
every token and that all text/UI colour pairs meet WCAG AA contrast.

## Tip of the day
At start-up a small card in the bottom right corner shows one random usage tip (keyboard shortcuts, selecting and
arranging boxes in the dependency graph, Release check, Changes, settings). "Next tip" shows another one, the X (or Escape while
the card has focus) closes it until the next start, and "Don't show tips again" turns it off. Turn it on or off again
with Settings -> Appearance -> "Show tip of the day" (takes effect at the next start). The choice is stored in the
browser (`localStorage` key `wm-explorer-tips`); the tips are a local list in `frontend/src/components/Tips/tips.ts`.
Under vitest the tip is off unless a test stores `on`, so other tests never see it.

## Status
Local-folder scanning only: point an instance at a copy of the Integration Server `Packages` folder
(see [docs/LOCAL_FOLDER.md](docs/LOCAL_FOLDER.md)). The app never connects to a server and never modifies the folder.
Change tickets: lines like `2026-01-15: user: XYZ-1234: text` in a flow's `node_comment` (the team's own convention) can be searched and put on the graph, see [docs/LOCAL_FOLDER.md](docs/LOCAL_FOLDER.md#change-tickets).
Release check: keep a pool of the tickets in a release and check whether a new ticket touches or depends on it, as list and graph, see [docs/RELEASE_CHECK.md](docs/RELEASE_CHECK.md).
Changes: see which packages and entities were modified in a commit or a range of commits of the git repository around the scanned folder (package and entity view, read-only, no git installation needed), see [docs/CHANGES.md](docs/CHANGES.md).
Security notes and the threat model: [docs/SECURITY.md](docs/SECURITY.md).
