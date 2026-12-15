# Arena script runner

Runs one script of an Arena skill in a **fresh Cloudflare container**, and returns what it printed. The arena backend calls it; nothing else should.

```
Arena backend ──POST /run──▶ this Worker ──▶ new container (no internet) ──▶ output ──▶ backend
```

## API

`POST /run` with `Authorization: Bearer <RUNNER_TOKEN>`

```json
{
  "files":  { "SKILL.md": "<base64>", "scripts/check.py": "<base64>" },
  "script": "scripts/check.py",
  "input":  "text sent to the script on stdin"
}
```

Answer:

```json
{ "stdout": "...", "stderr": "", "exit_code": 0, "timed_out": false, "truncated": false, "seconds": 1.2 }
```

| Status | Meaning |
|---|---|
| 400 | Bad request: unsafe path, the script is not one of the files, a type that cannot run, too many or too big files |
| 401 | Missing or wrong token |
| 502 | The container failed |

`GET /health` answers `{"ok": true}`.

**Scripts that can run:** `.py` (python3), `.sh` (bash), `.js` (node).

## Safety

- A **new container for every run**, destroyed afterwards (even on failure).
- **No internet** in the container (`enableInternet: false`).
- **No secrets** in the container. `RUNNER_TOKEN` stays in the Worker.
- The script is killed after `RUN_TIMEOUT_SECONDS` (default 10).
- Output is cut to `MAX_OUTPUT_CHARACTERS` (default 10,000).
- Limits like an imported skill: 100 files, 2 MB.

Packages a script needs must be in the [`Dockerfile`](Dockerfile): the container cannot download anything.

## Run it locally

Needs Node.js and **Docker running**.

```bash
npm install
cp .dev.vars.example .dev.vars
npm run dev
```

Then:

```bash
curl http://localhost:8787/run -H "Authorization: Bearer local-dev-token" \
  --json '{"files":{"hello.py":"cHJpbnQoaW5wdXQoKS51cHBlcigpKQ=="},"script":"hello.py","input":"tashi delek"}'
```

→ `{"stdout":"TASHI DELEK\n", ...}`

Checks: `npm run check` (types) and `npm test` (request checks).

## Deploy

Needs a Cloudflare account on the **Workers Paid** plan, and Docker running (wrangler builds the image).

```bash
npx wrangler login
npx wrangler secret put RUNNER_TOKEN
npm run deploy
```

Then set in the arena backend: `CLOUDFLARE_RUNNER_URL` (the Worker's URL + `/run`) and `CLOUDFLARE_RUNNER_TOKEN`.

## Updating `@cloudflare/sandbox`

Change the tag in the `Dockerfile` (`cloudflare/sandbox:<version>`) to the same version, or file writes fail.
