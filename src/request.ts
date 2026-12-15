/**
 * Reading and checking a run request. Pure functions, no Cloudflare APIs,
 * so they can be tested with plain Node (see test/request.test.ts).
 *
 * A run request (POST /run, JSON):
 *
 *   {
 *     "files":  { "<path in the skill folder>": "<base64 content>", ... },
 *     "script": "scripts/check.py",      // one of the files
 *     "input":  "text sent on stdin"      // optional
 *   }
 */

/** How each script type is run, by file extension. */
export const INTERPRETERS: Record<string, string> = {
  ".py": "python3",
  ".sh": "bash",
  ".js": "node",
};

/** Same limits as an imported skill in the arena backend. */
export const MAX_FILES = 100;
export const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
export const MAX_INPUT_CHARACTERS = 200_000;

export interface RunRequest {
  files: Record<string, Uint8Array>;
  script: string;
  input: string;
}

export class BadRequest extends Error {}

/** Check the JSON body of POST /run and decode its files. */
export function parseRunRequest(body: unknown): RunRequest {
  if (typeof body !== "object" || body === null) throw new BadRequest("The body must be a JSON object.");
  const { files, script, input = "" } = body as Record<string, unknown>;

  if (typeof files !== "object" || files === null || Array.isArray(files)) {
    throw new BadRequest("'files' must be an object of {path: base64 content}.");
  }
  const entries = Object.entries(files as Record<string, unknown>);
  if (entries.length === 0) throw new BadRequest("'files' is empty.");
  if (entries.length > MAX_FILES) throw new BadRequest(`Too many files: ${entries.length}; the limit is ${MAX_FILES}.`);

  const decoded: Record<string, Uint8Array> = {};
  let total = 0;
  for (const [path, content] of entries) {
    checkPath(path);
    if (typeof content !== "string") throw new BadRequest(`The content of '${path}' must be a base64 string.`);
    decoded[path] = decodeBase64(path, content);
    total += decoded[path].byteLength;
  }
  if (total > MAX_TOTAL_BYTES) {
    throw new BadRequest(`The files hold ${total} bytes; the limit is ${MAX_TOTAL_BYTES}.`);
  }

  if (typeof script !== "string" || !(script in decoded)) {
    throw new BadRequest("'script' must be the path of one of the files.");
  }
  if (interpreterFor(script) === undefined) {
    throw new BadRequest(`Cannot run '${script}': only ${Object.keys(INTERPRETERS).join(", ")} files can run.`);
  }
  if (typeof input !== "string") throw new BadRequest("'input' must be a string.");
  if (input.length > MAX_INPUT_CHARACTERS) {
    throw new BadRequest(`'input' is ${input.length} characters; the limit is ${MAX_INPUT_CHARACTERS}.`);
  }
  return { files: decoded, script, input };
}

/** The program that runs this script, or undefined if it cannot run. */
export function interpreterFor(script: string): string | undefined {
  const dot = script.lastIndexOf(".");
  return dot === -1 ? undefined : INTERPRETERS[script.slice(dot).toLowerCase()];
}

/**
 * The command that runs the script with a time limit. coreutils `timeout`
 * sends SIGTERM after `seconds`, then SIGKILL 2 seconds later; it exits
 * with 124 when the time ran out (137 if it had to kill).
 */
export function commandFor(script: string, seconds: number): string[] {
  return ["timeout", "--kill-after=2", String(seconds), interpreterFor(script)!, script];
}

export const TIMED_OUT_EXIT_CODES = [124, 137];

/** Cut text to at most `limit` characters; says whether it was cut. */
export function truncate(text: string, limit: number): { text: string; truncated: boolean } {
  return text.length <= limit ? { text, truncated: false } : { text: text.slice(0, limit), truncated: true };
}

/** A relative path inside the skill folder: no "..", no leading "/". */
function checkPath(path: string): void {
  const parts = path.split("/");
  if (
    path.length === 0 ||
    path.length > 300 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0") ||
    parts.some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new BadRequest(`'${path}' is not a safe relative path.`);
  }
}

function decodeBase64(path: string, content: string): Uint8Array {
  try {
    const binary = atob(content);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    throw new BadRequest(`The content of '${path}' is not valid base64.`);
  }
}
