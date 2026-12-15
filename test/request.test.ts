import { describe, expect, it } from "vitest";

import { BadRequest, MAX_FILES, commandFor, interpreterFor, parseRunRequest, truncate } from "../src/request";

const b64 = (text: string) => Buffer.from(text, "utf-8").toString("base64");
const ok = { files: { "SKILL.md": b64("# Skill"), "scripts/check.py": b64("print(input())") }, script: "scripts/check.py" };

describe("parseRunRequest", () => {
  it("decodes the files and defaults the input to empty", () => {
    const run = parseRunRequest(ok);
    expect(new TextDecoder().decode(run.files["scripts/check.py"])).toBe("print(input())");
    expect(run.input).toBe("");
  });

  it("keeps non-ASCII text, such as Tibetan, intact", () => {
    const run = parseRunRequest({ ...ok, files: { "a.py": b64("print('བཀྲ་ཤིས')") }, script: "a.py", input: "བདེ་ལེགས" });
    expect(new TextDecoder().decode(run.files["a.py"])).toBe("print('བཀྲ་ཤིས')");
    expect(run.input).toBe("བདེ་ལེགས");
  });

  it.each([
    ["../escape.py"],
    ["/etc/passwd"],
    ["scripts/../../x.py"],
    ["a//b.py"],
    ["a\\b.py"],
    ["./a.py"],
  ])("refuses the unsafe path %s", (path) => {
    expect(() => parseRunRequest({ files: { [path]: b64("x") }, script: path })).toThrow(BadRequest);
  });

  it("refuses a script that is not one of the files", () => {
    expect(() => parseRunRequest({ ...ok, script: "scripts/other.py" })).toThrow(/one of the files/);
  });

  it("refuses a file type that cannot run", () => {
    expect(() => parseRunRequest({ files: { "notes.md": b64("x") }, script: "notes.md" })).toThrow(/can run/);
  });

  it("refuses too many files", () => {
    const files = Object.fromEntries(Array.from({ length: MAX_FILES + 1 }, (_, i) => [`f${i}.py`, b64("x")]));
    expect(() => parseRunRequest({ files, script: "f0.py" })).toThrow(/Too many files/);
  });

  it("refuses bad base64, a missing body and a non-string input", () => {
    expect(() => parseRunRequest({ files: { "a.py": "%%%" }, script: "a.py" })).toThrow(/base64/);
    expect(() => parseRunRequest(null)).toThrow(BadRequest);
    expect(() => parseRunRequest({ ...ok, input: 5 })).toThrow(/input/);
  });
});

describe("commands", () => {
  it("picks the interpreter by extension", () => {
    expect(interpreterFor("x.py")).toBe("python3");
    expect(interpreterFor("x.SH")).toBe("bash");
    expect(interpreterFor("x.js")).toBe("node");
    expect(interpreterFor("x.ts")).toBeUndefined();
    expect(interpreterFor("Makefile")).toBeUndefined();
  });

  it("wraps the script in a time limit", () => {
    expect(commandFor("scripts/check.py", 10)).toEqual(["timeout", "--kill-after=2", "10", "python3", "scripts/check.py"]);
  });

  it("cuts long output and says so", () => {
    expect(truncate("abcdef", 3)).toEqual({ text: "abc", truncated: true });
    expect(truncate("abc", 3)).toEqual({ text: "abc", truncated: false });
  });
});
