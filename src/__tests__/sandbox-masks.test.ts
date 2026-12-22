import fs from "node:fs";
import path from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import * as runtime from "../harnesses/cursor-runtime.js";
import { maskingOf, requireExposable } from "../sandbox-masks.js";
import { sandbox } from "../testing/sandbox.js";
import { SUMMARY, startsOf } from "../testing/suite.js";

const EXECUTABLE = 0o755;
const LOCAL = ".local/bin";
const SUBJECT_DIR = "proj/subject";
const ELSEWHERE = "elsewhere/cases";
const NO_TOOL = "no-such-tool";
const GONE = "/nonexistent";

test.skipIf(process.platform !== "linux")(
  "a project-local Cursor launcher does not expose the project or relaunch unconfined",
  async () => {
    const box = sandbox();
    const peer = vi.spyOn(runtime, "cursorRuntime").mockReturnValue({
      url: "file:///unused/sdk/index.mjs",
      version: "1.6.0",
    });
    onTestFinished(() => {
      peer.mockRestore();
    });
    box.write("greet/evals/trigger/prompt.md", "say hello");
    box.write("greet/evals/trigger/case.json", { checks: [SUMMARY] });
    const launcher = box.write(
      "node-stand-in",
      `#!/usr/bin/env node
import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(box.started)}, "unconfined\\n");
`,
    );
    const wrapped = path.join(path.dirname(box.started), "wrapped.log");
    const bwrap = path.join(path.dirname(box.started), "bwrap");
    fs.chmodSync(launcher, EXECUTABLE);
    fs.writeFileSync(
      bwrap,
      `#!/usr/bin/env node
import fs from "node:fs";
const at = process.argv.indexOf("--");
if (at < 0) process.exit(0);
const worker = process.argv[at + 2];
fs.appendFileSync(${JSON.stringify(wrapped)}, JSON.stringify(process.argv.slice(2, at)) + "\\n");
console.error("Error: Cannot find module '" + worker + "'");
process.exitCode = 1;
`,
      { mode: EXECUTABLE },
    );
    const flags = ["--model", "m", "--reps", "1", "--sandbox"];
    const result = await box.cli(
      ["score", "--subject", "none", "--harness", "cursor", ...flags],
      { CURSOR_API_KEY: "fixture-key", SKILL_EVALS_BIN_CURSOR: launcher },
    );
    expect(result.status).toBe(3);
    expect(result.stderr).toMatch(
      /Cursor SDK worker installation.*--sandbox.*@cursor\/sdk/,
    );
    const args = JSON.parse(fs.readFileSync(wrapped, "utf8")) as string[];
    expect(args).toContain("--tmpfs");
    const bound = args.filter((_, index) => args[index - 1] === "--ro-bind");
    expect(bound).not.toContain(box.root);
    expect(bound).toContain(launcher);
    const unconfinedStarts = startsOf(box);
    expect(unconfinedStarts).toBe(0);
  },
);

/**
 * Lays out an operator's machine outside the temp directories, which are always hidden: a home with a harness installed
 * as an npm package, a project that holds its cases and its output, and cases elsewhere.
 * @returns The paths.
 */
function machine() {
  const root = fs.realpathSync(fs.mkdtempSync("/var/tmp/masks-"));
  onTestFinished(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  const at = (...parts: string[]): string => path.join(root, ...parts);
  const make = (file: string, text = ""): string => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode: EXECUTABLE });
    return file;
  };
  const home = at("home");
  const scoped = make(
    path.join(home, ".local/lib/node_modules/@scope/pkg/bin/run.js"),
  );
  fs.mkdirSync(path.join(home, LOCAL), { recursive: true });
  fs.symlinkSync(scoped, path.join(home, ".local/bin/tool"));
  const plain = make(path.join(home, ".local/lib/node_modules/plain/cli.js"));
  fs.symlinkSync(plain, path.join(home, ".local/bin/plain"));
  make(at("proj/cases/a/case.json"));
  fs.mkdirSync(at("proj/out"));
  fs.mkdirSync(at(SUBJECT_DIR));
  fs.mkdirSync(at(ELSEWHERE), { recursive: true });
  vi.stubEnv("HOME", home);
  vi.stubEnv("PATH", `${path.join(home, LOCAL)}:/usr/bin`);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  return { root, at, home };
}

test("the sandbox hides the home, the temp directories, /run, the cases, the output and the project, outermost only", () => {
  const box = machine();
  const { masked } = maskingOf({
    casesDirs: [box.at(ELSEWHERE)],
    outDir: box.at("proj/out"),
    projectRoot: box.at("proj"),
    bin: "tool",
  });
  expect(masked).toContain(box.home);
  expect(masked).toContain(box.at("proj"));
  expect(masked).toContain(box.at(ELSEWHERE));
  expect(masked).toContain("/tmp");
  // The output directory is inside the project, which is already hidden; and `/` is never hidden.
  expect(masked).not.toContain(box.at("proj/out"));
  expect(masked).not.toContain("/");
  expect(new Set(masked).size).toBe(masked.length);
});

test.each(["proj", "home/kit/evals", "home/kit"])(
  "Cursor binds only the launcher instead of exposing %s",
  (layout) => {
    const box = machine();
    const launcherDir = box.at(layout);
    const cases = box.at("home/kit/evals");
    const linkedCases = box.at("linked-evals");
    const binDir = path.join(launcherDir, "bin");
    const launcher = path.join(launcherDir, "launcher");
    const bin = box.at("node-link");
    fs.mkdirSync(cases, { recursive: true });
    fs.mkdirSync(binDir);
    fs.writeFileSync(launcher, "", { mode: EXECUTABLE });
    fs.writeFileSync(path.join(binDir, "node"), "", { mode: EXECUTABLE });
    fs.symlinkSync(cases, linkedCases);
    fs.symlinkSync(launcher, bin);
    vi.stubEnv("PATH", `${binDir}:/usr/bin`);
    const where = {
      outDir: box.at("proj/out"),
      projectRoot: box.at("proj"),
      casesDirs: [linkedCases],
      bin,
    };
    expect(maskingOf(where).exposed).toContain(launcherDir);
    const { exposed, masked } = maskingOf({ ...where, keepInputsMasked: true });
    expect(masked).toContain(box.home);
    expect(exposed).not.toContain(launcherDir);
    expect(exposed).toContain(launcher);
  },
);

test("what the harness needs is bound back: its package, its directory on PATH, and the subject, but only inside a hidden directory", () => {
  const box = machine();
  const { exposed } = maskingOf({
    outDir: box.at("proj/out"),
    projectRoot: box.at("proj"),
    bin: "tool",
    subjectDir: box.at(SUBJECT_DIR),
  });
  expect(exposed).toContain(
    path.join(box.home, ".local/lib/node_modules/@scope/pkg"),
  );
  expect(exposed).toContain(path.join(box.home, LOCAL));
  expect(exposed).toContain(box.at(SUBJECT_DIR));
  expect(exposed).not.toContain("/usr/bin");
  // An unscoped package is bound whole, and so is a plain executable's directory.
  expect(
    maskingOf({ outDir: box.at("proj/out"), bin: "plain" }).exposed,
  ).toContain(path.join(box.home, ".local/lib/node_modules/plain"));
  const absolute = path.join(box.home, ".local/bin/plain");
  expect(
    maskingOf({ outDir: box.at("proj/out"), bin: absolute }).exposed,
  ).toContain(path.join(box.home, ".local/lib/node_modules/plain"));
  expect(maskingOf({ outDir: GONE, bin: NO_TOOL }).exposed).not.toContain(
    path.join(box.home, ".local/lib"),
  );
  const loose = path.join(box.home, "bin/loose");
  fs.mkdirSync(path.dirname(loose), { recursive: true });
  fs.writeFileSync(loose, "", { mode: EXECUTABLE });
  expect(maskingOf({ outDir: GONE, bin: loose }).exposed).toContain(
    path.dirname(loose),
  );
  const dangling = path.join(box.home, "bin/dangling");
  fs.symlinkSync(box.at("gone"), dangling);
  expect(maskingOf({ outDir: GONE, bin: dangling }).exposed).not.toContain(
    box.at("gone"),
  );
});

test("the directory that resolv.conf points into is bound back whenever it is hidden, whoever manages it", () => {
  const box = machine();
  const dir = path.join(box.home, "resolvconf/run");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "resolv.conf"), "");
  fs.mkdirSync(box.at("etc"));
  fs.symlinkSync(path.join(dir, "resolv.conf"), box.at("etc/resolv.conf"));
  const resolvConf = box.at("etc/resolv.conf");
  expect(
    maskingOf({ outDir: GONE, bin: "tool", resolvConf }).exposed,
  ).toContain(dir);
  // A configuration file that is not hidden, or is not there, needs nothing.
  const plain = box.at("etc/plain.conf");
  fs.writeFileSync(plain, "");
  const visible = maskingOf({
    outDir: GONE,
    bin: "tool",
    resolvConf: plain,
  }).exposed;
  expect(visible).not.toContain(box.at("etc"));
  expect(
    maskingOf({ outDir: GONE, bin: "tool", resolvConf: box.at("etc/none") })
      .exposed,
  ).not.toContain(dir);
});

test("a file that a variable names is bound back as the file, not its directory", () => {
  const box = machine();
  const bundle = path.join(box.home, ".ccr/ca-bundle.crt");
  fs.mkdirSync(path.dirname(bundle));
  fs.writeFileSync(bundle, "");
  fs.writeFileSync(path.join(box.home, ".ccr/secret"), "");
  const own = path.join(box.home, "own-ca.pem");
  fs.writeFileSync(own, "");
  vi.stubEnv("NODE_EXTRA_CA_CERTS", bundle);
  vi.stubEnv("MY_CA", own);
  vi.stubEnv("SSL_CERT_FILE", box.at("not-there"));
  const { exposed } = maskingOf({
    outDir: GONE,
    bin: "tool",
    pass: ["MY_CA", "UNSET_ONE"],
  });
  expect(exposed).toContain(bundle);
  expect(exposed).toContain(own);
  expect(exposed).not.toContain(path.dirname(bundle));
});

test("the Node that runs the harness, behind a shim or not, is bound back with its install root", () => {
  const box = machine();
  const image = path.join(box.home, ".volta/tools/image/node/20");
  const real = path.join(image, "bin/node");
  fs.mkdirSync(path.dirname(real), { recursive: true });
  fs.writeFileSync(real, "", { mode: EXECUTABLE });
  fs.mkdirSync(path.join(box.home, ".volta/bin"), { recursive: true });
  fs.symlinkSync(real, path.join(box.home, ".volta/bin/node"));
  vi.stubEnv("PATH", `${path.join(box.home, ".volta/bin")}:/usr/bin`);
  const { exposed } = maskingOf({ outDir: GONE, bin: "tool" });
  expect(exposed).toContain(image);
  const own = path.join(box.home, "asdf/installs/nodejs/22/bin/node");
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(own, "", { mode: EXECUTABLE });
  const before = process.execPath;
  Object.defineProperty(process, "execPath", {
    value: own,
    configurable: true,
  });
  onTestFinished(() => {
    Object.defineProperty(process, "execPath", {
      value: before,
      configurable: true,
    });
  });
  const running = maskingOf({ outDir: GONE, bin: "tool" }).exposed;
  expect(running).toContain(path.join(box.home, "asdf/installs/nodejs/22"));
  // A node that is a loose file in a directory without bin/ is bound with its directory.
  const loose = path.join(box.home, "node-here/node");
  fs.mkdirSync(path.dirname(loose));
  fs.writeFileSync(loose, "", { mode: EXECUTABLE });
  Object.defineProperty(process, "execPath", {
    value: loose,
    configurable: true,
  });
  expect(maskingOf({ outDir: GONE, bin: "tool" }).exposed).toContain(
    path.dirname(loose),
  );
});

test("a PATH entry that is the home, a relative entry or the cases directory is not bound back, and is warned about once", () => {
  const box = machine();
  const cases = box.at(ELSEWHERE);
  vi.stubEnv("PATH", `${box.home}:.::${cases}:/usr/bin:${box.at("absent")}`);
  const warn = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const where = { casesDirs: [cases], outDir: GONE, bin: "tool" };
  const { exposed } = maskingOf(where);
  maskingOf(where);
  const said = warn.mock.calls.map((call) => String(call[0]));
  warn.mockRestore();
  expect(exposed).not.toContain(box.home);
  expect(exposed).not.toContain(cases);
  expect(said).toHaveLength(4);
  expect(said.join("\n")).toContain(`"${box.home}"`);
  expect(said.join("\n")).toContain('"."');
  expect(said.join("\n")).toContain("(empty)");
});

test("sandboxExpose paths are bound back, and none may be the home or the cases directory", () => {
  const box = machine();
  const tool = path.join(box.home, "opt/tool");
  fs.mkdirSync(tool, { recursive: true });
  expect(
    maskingOf({ outDir: GONE, bin: "tool", expose: [tool] }).exposed,
  ).toContain(tool);
  const cases = box.at(ELSEWHERE);
  const check = (paths: string[]) => () => {
    requireExposable(paths, [cases]);
  };
  expect(check([tool, box.at(SUBJECT_DIR)])).not.toThrow();
  expect(check(["relative/dir"])).toThrow(/absolute path that exists/);
  expect(check([box.at("missing")])).toThrow(/absolute path that exists/);
  expect(check([box.home])).toThrow(/your home or the cases directory/);
  expect(check([cases])).toThrow(/your home or the cases directory/);
});

test("a folder whose name starts with two dots is inside its parent, for sandboxExpose and for binding back", () => {
  const box = machine();
  const cases = box.at("project/..x/skill/evals");
  const dotted = path.join(cases, "..y");
  fs.mkdirSync(dotted, { recursive: true });
  const check = (paths: string[]) => () => {
    requireExposable(paths, [cases]);
  };
  expect(check([box.at("project")])).toThrow(/holds a cases directory/);
  expect(check([dotted])).toThrow(/is inside one/);
  const tool = path.join(box.home, "..tool");
  fs.mkdirSync(tool);
  expect(
    maskingOf({ outDir: GONE, bin: "tool", expose: [tool] }).exposed,
  ).toContain(tool);
});
