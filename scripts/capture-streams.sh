#!/usr/bin/env bash
# Sanitizes a stream captured from a real harness, so that it can be committed
# as a parser fixture. It needs bash and node, and nothing else. It never calls
# a model and never touches the network.
#
#   capture-streams.sh FILE...       prints the sanitized text of one FILE
#   capture-streams.sh -i FILE...    rewrites each FILE in place
#   capture-streams.sh --check FILE...
#                                    changes nothing; exits 1 when a FILE
#                                    holds something that it would change
#   capture-streams.sh               reads standard input, prints the result
#
# What it changes, and nothing else (the rest of every line stays byte for byte):
#   ids      UUIDs, ids with a known prefix (toolu_, msg_, call_, ses_, item_, ...)
#            and the value of a key named id, uuid, *_id, *Id or *ID become
#            id-001, id-002, ... in order of first appearance in the file. The
#            same id gets the same placeholder everywhere in the file.
#   paths    a home directory (/home/<user>, /Users/<user>, /root, $HOME) and a
#            temp directory (/tmp/<name>, /var/folders/.../T/<name>, $TMPDIR)
#            become /home/u; what follows them in the path stays.
#   secrets  a key or a token becomes REDACTED: sk-... and other well-known key
#            formats, a Bearer token, the value of a key whose name says key,
#            token, secret, password, credential, authorization or cookie, the
#            value of NAME_KEY=... in a command, and any long random-looking
#            string that mixes cases and digits, or is 32 or more hex digits.
#
# Running it twice gives the same result as running it once. A file that it
# would not change is printed as it is, so a fixture that is already clean is a
# no-op. Read the result before you commit it: it finds what its patterns
# describe, and a stream can hold a secret that they do not.
set -euo pipefail

usage() {
	sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//' >&2
}

mode=stdout
case ${1:-} in
-i | --in-place)
	mode=inplace
	shift
	;;
--check)
	mode=check
	shift
	;;
-h | --help)
	usage
	exit 0
	;;
esac

if [[ $mode != stdout && $# -eq 0 ]]; then
	usage
	exit 2
fi
if [[ $mode == stdout && $# -gt 1 ]]; then
	echo "capture-streams.sh: print mode takes one file; use -i for several" >&2
	exit 2
fi
command -v node >/dev/null || {
	echo "capture-streams.sh: node is not on PATH" >&2
	exit 2
}

read -r -d '' js <<'JS' || true
import fs from "node:fs";
import os from "node:os";

const mode = process.env.CAPTURE_MODE;
const files = process.argv.slice(1);

const HOME = "/home/u";
const PLACEHOLDER = /^id-\d{3,}$/;
const PATH_END = String.raw`[^/\s"'\\:,;)\]}]+`;
// A path starts at the start of a line, or after a space, a quote or one of these marks; /work/tmp/x is not /tmp/x.
const AT_START = String.raw`(?<=^|[\s"'=:(\[,;])`;
const PREFIXES =
  "toolu|srvtoolu|msg|call|ses|item|req|resp|thread|run|chatcmpl|gen|prt|fc|rs";
const PREFIXED = new RegExp(`^(?:${PREFIXES})_[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$`);
// A word such as call_id is a name; call_7f3a and toolu_scrubbed are ids: the part after the prefix has a digit or five letters.
const prefixedId = (value) =>
  PREFIXED.test(value) && (/\d/.test(value) || value.slice(value.indexOf("_") + 1).length >= 5);
const NOT_ID_KEY = /^(?:model|provider|agent|tool|plugin|skill|server|mcp|type|name)/i;
const NOT_SECRET_KEY = /(?:source|type|var|env|name|file|path|url|count|limit|usage)$/i;
const NOT_SECRET_VALUE = /^(?:none|null|true|false|bearer|basic|oauth|api-?key|redacted)$/i;

/** Sanitizes the text of one file. */
function sanitize(input) {
  const counts = { ids: 0, paths: 0, secrets: 0 };
  let text = input;
  const swap = (kind, re, fn) => {
    text = text.replace(re, (...args) => {
      const hit = args[0];
      const groups = args.at(-1);
      const out = fn(hit, groups, args.at(-3), args.at(-2));
      if (out !== hit) counts[kind] += 1;
      return out;
    });
  };

  // Secrets first, so that nothing below numbers or keeps a key.
  swap(
    "secrets",
    /"(?<name>[A-Za-z0-9_.-]*(?:api[_-]?key|token|secret|passw(?:or)?d|credential|authorization|cookie|private[_-]?key|access[_-]?key)[A-Za-z0-9_.-]*)"(?<sep>\s*:\s*)"(?<value>(?:[^"\\]|\\.)*)"/gi,
    (hit, { name, sep, value }) =>
      value === "" || NOT_SECRET_KEY.test(name) || NOT_SECRET_VALUE.test(value)
        ? hit
        : `"${name}"${sep}"REDACTED"`,
  );
  for (const known of [
    /(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{8,}/g,
    /(?<![A-Za-z0-9])sk-(?:proj-)?[A-Za-z0-9_-]{20,}/g,
    /(?<![A-Za-z0-9])(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
    /github_pat_[A-Za-z0-9_]{20,}/g,
    /xox[abposr]-[A-Za-z0-9-]{10,}/g,
    /(?<![A-Z0-9])AKIA[0-9A-Z]{16}(?![A-Z0-9])/g,
    /AIza[0-9A-Za-z_-]{30,}/g,
    /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----/g,
  ]) {
    swap("secrets", known, () => "REDACTED");
  }
  swap(
    "secrets",
    /\bBearer(?<space>\s+)(?<token>[A-Za-z0-9._~+/=-]*\d[A-Za-z0-9._~+/=-]{7,})/g,
    (hit, { space }) => `Bearer${space}REDACTED`,
  );
  swap(
    "secrets",
    /\b(?<name>[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?))=(?<value>[^\s"'\\]+)/g,
    (hit, { name, value }) => (value === "REDACTED" ? hit : `${name}=REDACTED`),
  );

  // Paths.
  swap("paths", new RegExp(String.raw`${AT_START}/(?:home|Users)/(?!u(?![A-Za-z0-9._-]))${PATH_END}`, "g"), () => HOME);
  swap("paths", new RegExp(String.raw`${AT_START}/root(?=[/\s"'\\:,;)\]}]|$)`, "g"), () => HOME);
  swap(
    "paths",
    new RegExp(
      String.raw`${AT_START}(?:/private)?/var/folders/[^/\s"']+/[^/\s"']+/T(?:/${PATH_END})?`,
      "g",
    ),
    () => HOME,
  );
  swap("paths", new RegExp(String.raw`${AT_START}(?:/private)?/(?:tmp|var/tmp)/${PATH_END}`, "g"), () => HOME);
  for (const literal of [os.homedir(), process.env.HOME, process.env.TMPDIR, os.tmpdir()]) {
    if (!literal || literal.length < 2 || !literal.startsWith("/")) continue;
    const bare = literal.replace(/\/+$/, "");
    if (bare === "/tmp" || bare === HOME || bare.length < 2) continue;
    if (text.includes(bare)) {
      text = text.split(bare).join(HOME);
      counts.paths += 1;
    }
  }

  // Ids, numbered after the placeholders that the file already has.
  const taken = [...text.matchAll(/\bid-(\d{3,})\b/g)].map((one) => Number(one[1]));
  let next = Math.max(0, ...taken) + 1;
  const placeholders = new Map();
  const place = (original) => {
    if (!placeholders.has(original)) {
      placeholders.set(original, `id-${String(next).padStart(3, "0")}`);
      next += 1;
    }
    return placeholders.get(original);
  };
  const idLike = (value) =>
    !PLACEHOLDER.test(value) && (/\d/.test(value) || value.length >= 16 || PREFIXED.test(value));
  swap(
    "ids",
    new RegExp(
      [
        String.raw`(?<key>"(?<name>id|uuid|[A-Za-z]+_id|[A-Za-z]+Id|[A-Za-z]+ID)"\s*:\s*")(?<value>[^"\\]{4,})(?=")`,
        String.raw`(?<uuid>\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b)`,
        String.raw`(?<prefixed>\b(?:${PREFIXES})_[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*)`,
      ].join("|"),
      "gi",
    ),
    (hit, groups, offset, whole) => {
      if (groups.key !== undefined) {
        const { key, name, value } = groups;
        return NOT_ID_KEY.test(name) || !idLike(value) ? hit : `${key}${place(value)}`;
      }
      // A key such as "call_id" is a name, not an id.
      if (/^"\s*:/.test(whole.slice(offset + hit.length))) return hit;
      if (groups.prefixed !== undefined && !prefixedId(hit)) return hit;
      return PLACEHOLDER.test(hit) ? hit : place(hit);
    },
  );
  // An id that the first pass numbered, written where no pattern saw it.
  for (const [original, placeholder] of [...placeholders].sort((a, b) => b[0].length - a[0].length)) {
    const escaped = original.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`, "g"), placeholder);
  }

  // A thinking block's signature is one opaque blob: replaced whole, never in pieces.
  swap(
    "secrets",
    /(?<key>"signature"\s*:\s*")(?<value>(?:[^"\\]|\\.)+)(?=")/g,
    (hit, { key, value }) => (value === "REDACTED" ? hit : `${key}REDACTED`),
  );
  // Anything else that looks like a key: a long string that mixes cases and digits, or a long hex string. A JSON key
  // is a name, not a secret, and stays.
  swap(
    "secrets",
    /(?<![A-Za-z0-9_-])(?<word>[A-Za-z0-9_-]{32,})(?![A-Za-z0-9_-])/g,
    (hit, groups, offset, whole) =>
      !/^"\s*:/.test(whole.slice(offset + hit.length)) &&
      ((/[A-Z]/.test(hit) && /[a-z]/.test(hit) && /\d/.test(hit)) || /^[0-9a-f]{32,}$/.test(hit))
        ? "REDACTED"
        : hit,
  );
  return { text, counts };
}

const total = { ids: 0, paths: 0, secrets: 0 };
let dirty = false;
const inputs = files.length === 0 ? [null] : files;
for (const file of inputs) {
  let before;
  try {
    before = fs.readFileSync(file ?? 0, "utf8");
  } catch (error) {
    console.error(`capture-streams.sh: cannot read ${file ?? "standard input"}: ${error.message}`);
    process.exit(2);
  }
  const { text, counts } = sanitize(before);
  for (const kind of Object.keys(total)) total[kind] += counts[kind];
  if (text !== before) dirty = true;
  if (mode === "inplace" && text !== before) fs.writeFileSync(file, text);
  if (mode === "stdout") process.stdout.write(text);
}
if (mode !== "stdout" || dirty) {
  console.error(
    `capture-streams.sh: ${total.ids} ids, ${total.paths} paths, ${total.secrets} secrets ${mode === "check" ? "would change" : "changed"}`,
  );
}
if (mode === "check" && dirty) process.exit(1);
JS

CAPTURE_MODE=$mode node --input-type=module -e "$js" -- "$@"
