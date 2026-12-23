# Specifications

## 1. Architecture
One Node.js (Express 5) server with SQLite serves a REST API and the browser pages. The Electron staff app calls the API from its main process. The Android app is a Kotlin WebView that loads the browser pages from `10.0.2.2:3000`.

## 2. Functional requirements
| Feature | Browser / Android | Electron |
|---|---|---|
| View and search items | Public; keyword, date, location, type, status; 30 per page | Staff; keyword, type, status |
| Log in | Student and staff | Staff only |
| Create report (optional photo) | Logged-in users | Staff |
| Edit report | Owner or staff | Not available |
| Change status | Staff; owners may cancel | Staff |
| Delete report | Owner or staff | Staff |
| Offline reporting and sync | Not available | Queued locally, uploaded on reconnect |

Returned and Cancelled reports are hidden unless selected in the status filter.

## 3. Data model
**Report:** `report_id`, `type` (Lost, Found), `description`, `photo`, `date` (YYYY-MM-DD), `location`, `retrieval_location` (required for Found), `status` (Lost, Found, Returned, Cancelled), `owner_email`, `device_id`, `client_report_id`, `created_at`.

**User:** `email`, `password_hash` (scrypt), `role` (student, staff). **Session:** `token`, `email`, `expires_at` (8 hours).

## 4. API
Authenticated requests send `Authorization: Bearer <token>`. Errors return `{ "success": false, "message": "..." }`.

| Method | Path | Access | Input | Success |
|---|---|---|---|---|
| POST | /api/auth/login | Public | JSON `email`, `password` | 200 `token`, `user` |
| GET | /api/auth/me | Logged in | none | 200 `user` |
| GET | /api/items | Public | query `keyword`, `date`, `location`, `type`, `status` | 200 `items[]`, each with `can_edit`, `can_change_status` |
| POST | /api/reports (alias /api/report) | Logged in | multipart report fields, `photo` | 201 `report_id` |
| GET | /api/reports/:id | Logged in | none | 200 `item` |
| PATCH | /api/reports/:id | Owner or staff | JSON or multipart, any report fields | 200 `report_id` |
| PATCH | /api/reports/:id/status | Staff (owner: Cancelled only) | JSON `status`: Found, Returned, Cancelled | 200 `new_status` |
| DELETE | /api/reports/:id | Owner or staff | none | 200 `report_id` |
| POST | /api/sync/offline-reports | Staff | multipart report fields, `device_id`, `report_id`, `photo` | 201 `server_report_id` |

**Error codes:** 400 invalid input, 401 not authenticated, 403 no permission, 404 not found, 409 duplicate or conflicting sync, 429 too many failed logins, 500 server error.

## 5. Offline sync rules (Electron)
- 201 or 409: removed from the queue.
- 400: marked Rejected for the user to review.
- 401: queue kept, user logs in again.
- 5xx or lost connection: kept and retried.

## 6. Security
- Passwords are hashed; login is throttled after 10 failures.
- Photos must be real JPEG or PNG files, 5 MB maximum.
- Electron uses context isolation, a sandboxed renderer and named IPC channels only.
