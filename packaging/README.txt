webMethods Explorer (portable)
==============================

A local, read-only explorer for webMethods Integration Server packages,
services and their dependencies. It reads a COPY of the IS Packages folder
from disk (add it as a 'Packages folder' instance); it never connects to a
server and never changes your files. Everything runs on your machine; no
installer, no admin rights, no cloud service.

Start
-----
  Windows:  double-click WebMethodsExplorer.exe (or run it from a terminal)
  Linux:    ./WebMethodsExplorer           (chmod +x if your unzip tool dropped the bit)

A console window shows "webMethods Explorer running at http://127.0.0.1:<port>/"
and your browser opens that address. The first free port from 8000 upwards is used.
Quit with the "Shut down" button (power icon, top right in the app), with
Ctrl+C, or by closing the console window.

Starting it again while it is running only opens a browser tab for the running
app. This is per folder: a copy in another folder runs on its own.

A restored backup is applied at the next start: shut the app down first, then
start it again.

The server only listens on 127.0.0.1. Windows Firewall may ask about network
access the first time; "Cancel"/"Deny" is fine, it is not needed.

Folders (next to the executable)
--------------------------------
  data/     webmethods_explorer.db - the scan database (SQLite)
  logs/     explorer.log (rotating)
  backups/  database backups

Do not move the executable away from its _internal folder; keep them together.

Settings (environment variables)
--------------------------------
  WM_EXPLORER_HOME          use a different folder for data/logs/backups
  WM_EXPLORER_PORT          first port to try (default 8000)
  WM_EXPLORER_HOST          bind address (default 127.0.0.1)
  WM_EXPLORER_OPEN_BROWSER  true/false (default true)
  WM_EXPLORER_LOG_LEVEL     INFO, DEBUG, ...

Upgrading
---------
1. Quit the running app.
2. Back up the whole folder (or at least data/).
3. Unzip the new release over the old folder, or extract it elsewhere and copy
   your data/, logs/ and backups/ folders into it.
   Replace the executable and the _internal folder; keep everything else.
4. Start it. Database migrations run automatically on startup.
   Downgrading to an older version after a newer one has migrated the database
   is not supported; restore a backup instead.

Linux note
----------
Releases are Windows only. A Linux build you make yourself needs a glibc at least
as new as that of the machine that built it. It will not run on older distributions or on musl-based
ones (e.g. Alpine). If it does not start, run it from source instead (see the
project documentation).

Support / source: see the project repository.
