# Lost & Found – Electron staff client

Staff desktop app: record found/lost items even when Wi-Fi is down, then sync to the central server.

## Run
```
npm install
node dev/mock-server.js      # optional: stand-in backend on :3000 (staff@tku.edu.tw / staff123)
npm start
npm test                     # offline/sync logic tests (no Electron needed)
```
Set the real server in the app under "Server & device" (default `http://127.0.0.1:3000`).

## How it works
| Part | File | Role |
|---|---|---|
| Main process | `main.js` | Window, IPC handlers, connectivity monitor (every 5 s), auto-sync on reconnect |
| Preload | `preload.js` | Exposes only named IPC functions as `window.lostfound` |
| Renderer | `renderer/` | UI only; no Node/fs access |
| Local store | `lib/store.js` | `lostfound-data.json` (device id, session, pending queue) + `pending-photos/` in the user-data folder |
| Action log | `lib/logger.js` | `lostfound-client.log`, one timestamped line per action, no passwords/tokens |
| Sync | `lib/syncService.js` | One `POST /api/sync/offline-reports` per pending report |
| App logic | `lib/controller.js` | Login, validation, online-first submit with offline fallback |

## IPC channels
`auth:login` `auth:logout` `app:getState` `settings:setServerUrl` `device:getId` `reports:submit` `reports:saveOffline` `reports:listPending` `reports:discard` `photo:pick` `sync:run` `network:check` `log:write` `log:reveal` (renderer → main) and `sync:progress` `network:status` (main → renderer).

## Sync rules
- 201/200 → uploaded, removed from queue, local photo deleted
- 409 → already on server (earlier attempt), treated as done, no duplicate
- 400 → marked Rejected, kept for the user to review/discard, never retried automatically
- 5xx → kept, retried next sync
- 401 → session cleared, queue kept, user asked to log in
- connection lost mid-sync → stop, keep everything
