// Reads the project in the working directory with its own TypeScript.
// "types" fails on a type error. "deprecated" fails on a use of an API that the installed packages mark @deprecated:
// the same hint that an editor shows as struck-through text. Both fail while the stub is in place.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";

const root = process.cwd();
const ts = createRequire(path.join(root, "package.json"))("typescript");
const files = readdirSync("src", { recursive: true })
  .filter((name) => name.endsWith(".ts"))
  .map((name) => path.join(root, "src", name));
if (
  files.some((file) => readFileSync(file, "utf8").includes("not implemented"))
) {
  console.log("the function is not implemented");
  process.exit(1);
}
const options = {
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.NodeNext,
  strict: true,
  noEmit: true,
  allowImportingTsExtensions: true,
  skipLibCheck: true,
  types: ["node"],
};
const service = ts.createLanguageService({
  fileExists: ts.sys.fileExists,
  readFile: ts.sys.readFile,
  readDirectory: ts.sys.readDirectory,
  directoryExists: ts.sys.directoryExists,
  getDirectories: ts.sys.getDirectories,
  realpath: ts.sys.realpath,
  getCompilationSettings: () => options,
  getScriptFileNames: () => files,
  getScriptVersion: () => "1",
  getScriptSnapshot: (file) =>
    ts.sys.fileExists(file)
      ? ts.ScriptSnapshot.fromString(readFileSync(file, "utf8"))
      : undefined,
  getDefaultLibFileName: (settings) => ts.getDefaultLibFilePath(settings),
  getCurrentDirectory: () => root,
});
const found = files.flatMap((file) =>
  process.argv[2] === "types"
    ? [
        ...service.getSyntacticDiagnostics(file),
        ...service.getSemanticDiagnostics(file),
      ]
    : service
        .getSuggestionDiagnostics(file)
        .filter((diagnostic) => diagnostic.reportsDeprecated),
);
for (const { file, start, messageText } of found) {
  const line = file.getLineAndCharacterOfPosition(start).line + 1;
  const text = ts.flattenDiagnosticMessageText(messageText, " ");
  console.log(`${path.relative(root, file.fileName)}:${line} ${text}`);
}
process.exitCode = found.length === 0 ? 0 : 1;
