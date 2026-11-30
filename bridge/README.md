# Claude bridge

A small Cloudflare Worker that lets Claude (in chat) read the owner's to-do list and follow the list protocol
(`??` questions, `...` unplaced tasks, `higglehaven:` tasks). The service-account key lives only as a Worker
secret; it is never in this repo or in chat.

## What it can and cannot do

- `GET /list?since=N` reads Tasks, Calendar and the change log after sequence N.
- `POST /ops` accepts only `addTask`, `editTaskText`, `moveTask` and `moveToCalendar` (which needs a note, added as a "Claude:" line).
- An edit to one of the owner's tasks must keep every original line, in order. The only change allowed to an
  existing line is removing a leading `??` or `...`. Claude's own `higglehaven:` tasks can be rewritten.
- There is no complete, delete or pause action at all, and Completed/Deleted are never written.
- Writes use a precondition on the document's update time and the app's own change-log format, so the app and
  other writers are never overwritten.

## Deploy (once)

1. Cloudflare dashboard > Workers & Pages > Create > connect this GitHub repo, root directory `bridge`.
2. In the Worker's Settings > Variables and secrets add:
   - `SERVICE_ACCOUNT_JSON` (secret): paste the entire contents of the downloaded key file.
   - `BRIDGE_TOKEN` (secret): any long random string (a password-manager-generated 40+ characters).
   - `TODO_UID` (text): the user id of the list to serve (Firebase console > Authentication > Users).
3. Give Claude the Worker's address and the `BRIDGE_TOKEN` (not the key file).

Tests: `node --test bridge/test/bridge.test.mjs`
