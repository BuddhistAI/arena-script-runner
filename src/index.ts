/**
 * Arena script runner: runs one script of an Arena skill in a fresh
 * Cloudflare container, and returns its output.
 *
 *   POST /run   Authorization: Bearer <RUNNER_TOKEN>
 *   { "files": {path: base64}, "script": "scripts/check.py", "input": "..." }
 *   → { "stdout", "stderr", "exit_code", "timed_out", "truncated", "seconds" }
 *
 * Safety:
 * - every run gets its own new container, destroyed when the run ends;
 * - the container has no internet (enableInternet: false) and no secrets:
 *   RUNNER_TOKEN stays in the Worker;
 * - the script is killed after RUN_TIMEOUT_SECONDS;
 * - output is cut to MAX_OUTPUT_CHARACTERS.
 */
import { Files } from "@cloudflare/sandbox";
import { DurableObject } from "cloudflare:workers";

import {
  BadRequest,
  TIMED_OUT_EXIT_CODES,
  commandFor,
  parseRunRequest,
  truncate,
  type RunRequest,
} from "./request";

const WORKSPACE = "/workspace";
/** Backstop: Cloudflare stops a container left behind after this long. */
const INACTIVITY_TIMEOUT_MS = 2 * 60 * 1000;
/** Seconds past the script's time limit before the Worker stops waiting. */
const DEADLINE_GRACE_SECONDS = 5;

interface Env {
  SCRIPT_RUNNER: DurableObjectNamespace<ScriptRunner>;
  RUNNER_TOKEN: string;
  RUN_TIMEOUT_SECONDS?: string;
  MAX_OUTPUT_CHARACTERS?: string;
}

export interface RunResult {
  stdout: string;
  stderr: string;
  exit_code: number;
  timed_out: boolean;
  truncated: boolean;
  seconds: number;
}

/** One Durable Object, and so one container, per run. */
export class ScriptRunner extends DurableObject<Env> {
  async run(request: RunRequest, timeoutSeconds: number, maxOutput: number): Promise<RunResult> {
    const container = this.ctx.container;
    if (container === undefined) throw new Error("The container binding is not configured.");

    const started = Date.now();
    container.start({
      image: container.images.runner,
      entrypoint: ["sleep", "infinity"],
      enableInternet: false,
      instance: "lite",
    });
    try {
      await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);

      // 1. Put the skill's files in /workspace.
      const files = new Files(container);
      const folders = new Set(
        Object.keys(request.files).map((path) => `${WORKSPACE}/${path}`.split("/").slice(0, -1).join("/")),
      );
      for (const folder of folders) await files.mkdir(folder, { recursive: true });
      for (const [path, content] of Object.entries(request.files)) {
        await files.writeFile(`${WORKSPACE}/${path}`, content);
      }

      // 2. Run the script, with the input on stdin and a time limit.
      const stdin = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(request.input));
          controller.close();
        },
      });
      const process = await container.exec(commandFor(request.script, timeoutSeconds), { cwd: WORKSPACE, stdin });
      // `timeout` in the container should end the script; this hard deadline
      // makes sure we answer even if it does not (the container is destroyed below).
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), (timeoutSeconds + DEADLINE_GRACE_SECONDS) * 1000);
      });
      const output = await Promise.race([process.output(), deadline]).finally(() => clearTimeout(timer));
      if (output === null) {
        process.kill(9);
        return {
          stdout: "",
          stderr: `Stopped: the script ran longer than ${timeoutSeconds} seconds.`,
          exit_code: 137,
          timed_out: true,
          truncated: false,
          seconds: (Date.now() - started) / 1000,
        };
      }

      // 3. Return what it printed, cut to size.
      const decoder = new TextDecoder();
      const stdout = truncate(decoder.decode(output.stdout), maxOutput);
      const stderr = truncate(decoder.decode(output.stderr), maxOutput);
      return {
        stdout: stdout.text,
        stderr: stderr.text,
        exit_code: output.exitCode,
        timed_out: TIMED_OUT_EXIT_CODES.includes(output.exitCode),
        truncated: stdout.truncated || stderr.truncated,
        seconds: (Date.now() - started) / 1000,
      };
    } finally {
      // 4. Always throw the container away, even if the run failed. The
      // caller does not wait for it; the inactivity timeout is the backstop.
      if (container.running) {
        this.ctx.waitUntil(container.destroy().catch((exc) => console.error("destroy failed", exc)));
      }
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") return Response.json({ ok: true });
    if (url.pathname !== "/run") return error(404, "Not found.");
    if (request.method !== "POST") return error(405, "Use POST.");
    if (!env.RUNNER_TOKEN || !sameSecret(request.headers.get("Authorization") ?? "", `Bearer ${env.RUNNER_TOKEN}`)) {
      return error(401, "Missing or wrong token.");
    }

    let run: RunRequest;
    try {
      run = parseRunRequest(await request.json());
    } catch (exc) {
      if (exc instanceof BadRequest) return error(400, exc.message);
      return error(400, "The body is not valid JSON.");
    }

    const timeoutSeconds = Number(env.RUN_TIMEOUT_SECONDS ?? "10");
    const maxOutput = Number(env.MAX_OUTPUT_CHARACTERS ?? "10000");
    // A new name gives a new, empty Durable Object and container.
    const runner = env.SCRIPT_RUNNER.getByName(crypto.randomUUID());
    try {
      return Response.json(await runner.run(run, timeoutSeconds, maxOutput));
    } catch (exc) {
      console.error("run failed", exc);
      return error(502, `The container failed: ${exc instanceof Error ? exc.message : String(exc)}`);
    }
  },
} satisfies ExportedHandler<Env>;

function error(status: number, detail: string): Response {
  return Response.json({ detail }, { status });
}

/** Compare secrets in constant time. */
function sameSecret(given: string, expected: string): boolean {
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
