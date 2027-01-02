import { expect, test } from "vitest";
import { shellCommands } from "../shell-commands.js";

const commands = (text: string) =>
  shellCommands(text, { home: "/home/me", cwd: "/work" });
const words = (text: string) => commands(text).map((one) => one.words);

test("a text splits at &&, ||, ;, |, & and newlines outside quotes, and its words are unquoted", () => {
  expect(words(`cat 'a b' | head -n 1; echo "q;r" || ls\nwc -l & id`)).toEqual([
    ["cat", "a b"],
    ["head", "-n", "1"],
    ["echo", "q;r"],
    ["ls"],
    ["wc", "-l"],
    ["id"],
  ]);
  expect(words(String.raw`cat a\ b "c\"d" '' "e\n" $'f'`)).toEqual([
    ["cat", "a b", `c"d`, "", String.raw`e\n`, "f"],
  ]);
  expect(words("cat a \\\n b")).toEqual([["cat", "a", "b"]]);
  expect(words('cat "a\\\nb"')).toEqual([["cat", "ab"]]);
  expect(words("cat 'unclosed path")).toEqual([["cat", "unclosed path"]]);
  expect(words("")).toEqual([]);
  expect(words("cat a\\")).toEqual([["cat", "a"]]);
});

test("a redirection is no operand, and only the file of a < is an input", () => {
  const text = "cat a >b 2>&1 2> c &>d <e 3<f >>g <<<h >|i -";
  expect(commands(text)).toEqual([
    { words: ["cat", "a", "-"], inputs: ["e", "f"], cwd: "/work" },
  ]);
  expect(words("cat file2>b")).toEqual([["cat", "file2"]]);
  expect(words("diff <(sort a) >(tee b) c")).toEqual([
    ["sort", "a"],
    ["tee", "b"],
    ["diff", "/dev/fd/0", "/dev/fd/0", "c"],
  ]);
});

test("the body of a here-document is text, and the commands after it are read", () => {
  expect(words("cat <<A <<-'B' | wc\nit's\nA\n\tx; ls\n\tB\nid")).toEqual([
    ["cat"],
    ["wc"],
    ["id"],
  ]);
  expect(words("cat <<A\nnever closed; ls")).toEqual([["cat"]]);
  expect(words("bash <<A\nls\nA\nid")).toEqual([["ls"], ["id"]]);
});

test("cd moves the commands after it, and a subshell's cd ends with it", () => {
  const dirs = (text: string) => commands(text).map(({ cwd }) => cwd);
  expect(dirs("ls; cd a && ls; (cd b; ls); ls; cd - ; ls")).toEqual([
    "/work",
    "/work/a",
    "/work/a/b",
    "/work/a",
    "/work",
  ]);
  expect(dirs("cd && ls; cd ~/x; ls; pushd /y; ls")).toEqual([
    "/home/me",
    "/home/me/x",
    "/y",
  ]);
  expect(dirs("sh -c 'cd a; ls'; ls")).toEqual(["/work/a", "/work"]);
  expect(dirs('cd "$(git rev-parse --show-toplevel)"; ls')).toEqual([
    "/work",
    "/work",
  ]);
});

test("the variables that the text sets are expanded, and others stay as they are", () => {
  expect(words("D=/a; cat $D/b ${D}/c '$D' $E $PWD/x")).toEqual([
    ["cat", "/a/b", "/a/c", "$D", "$E", "/work/x"],
  ]);
  expect(words('export F="a b"; cat $F "$F"')).toEqual([
    ["cat", "a", "b", "a b"],
  ]);
  expect(words("X=~/a; cat $X ~ ~/b a~ ${Y:-z w} $((1 + 2))")).toEqual([
    [
      "cat",
      ...["/home/me/a", "/home/me", "/home/me/b", "a~"],
      ...["${Y:-z w}", "$((1 + 2))"],
    ],
  ]);
});

test("a for loop runs its body with each value, and nested loops too", () => {
  expect(words("for f in a b; do cat $f; done; ls")).toEqual([
    ["cat", "a"],
    ["cat", "b"],
    ["ls"],
  ]);
  expect(
    words("for x in 1 2\ndo\n for y in 3 4; do echo $x$y; done\ndone"),
  ).toEqual([
    ["echo", "13"],
    ["echo", "14"],
    ["echo", "23"],
    ["echo", "24"],
  ]);
  expect(words("for ((i=0; i<3; i++)); do ls; done")).toContainEqual(["ls"]);
});

test("a text that runs itself, doubles a value or nests without end is read in bounded time", () => {
  const nines = Array.from({ length: 9 }, (_, at) => String(at)).join(" ");
  const loops = "abcdefgh".split("").map((name) => `for ${name} in ${nines}`);
  for (const text of [
    "X='eval $X; eval $X'; eval $X",
    `A=xxxxxxxx; ${loops.join("; do ")}; do A=$A$A; ${"done; ".repeat(8)}`,
    "(".repeat(20_000),
    "$(".repeat(20_000),
    `"${"$(".repeat(20_000)}`,
    `${loops.slice(0, 3).join("; do ")}; do echo ${"y ".repeat(50_000)}; ${"done; ".repeat(3)}`,
  ]) {
    const started = Date.now();
    shellCommands(text, { home: "/h", cwd: "/w" });
    expect(Date.now() - started).toBeLessThan(2000);
  }
});
