import { execFileSync } from "node:child_process";
import fs from "node:fs";

/** A process that is running now. */
interface Running {
  pid: number;
  parent: number;
  group: number;
}

// How often to look again for what a process started while it was being killed.
const ROUNDS = 20;
const IS_LINUX = process.platform === "linux";
// The fields of `/proc/<pid>/stat` after the command name: the state, the parent, the process group.
const PARENT_FIELD = 1;
const GROUP_FIELD = 2;
// The characters between the last bracket of the command name and the first field after it.
const AFTER_NAME = 2;

/**
 * Lists the ids of the processes that `/proc` has.
 * @returns The ids, as the names of their directories.
 */
const procIds = (): string[] =>
  fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name));

/**
 * Reads a file of a process that may end at any moment.
 * @param pid - The process id.
 * @param name - The file's name under `/proc/<pid>`.
 * @returns Its text; empty when the process is gone or belongs to another user.
 */
function procFile(pid: string, name: string): string {
  try {
    return fs.readFileSync(`/proc/${pid}/${name}`, "utf8");
  } catch {
    return "";
  }
}

/**
 * Lists the processes of the machine: from `/proc` on Linux, where `ps` may not be installed, and from `ps` elsewhere.
 * @returns The processes; none when they cannot be listed.
 */
function running(): Running[] {
  if (IS_LINUX) {
    return procIds().map((pid) => {
      const stat = procFile(pid, "stat");
      const rest = stat.slice(stat.lastIndexOf(")") + AFTER_NAME).split(" ");
      return {
        pid: Number(pid),
        parent: Number(rest[PARENT_FIELD]),
        group: Number(rest[GROUP_FIELD]),
      };
    });
  }
  try {
    return execFileSync("ps", ["-axo", "pid=,ppid=,pgid="], {
      encoding: "utf8",
    })
      .trim()
      .split("\n")
      .map((line) => {
        const [pid = 0, parent = 0, group = 0] = line
          .trim()
          .split(/\s+/)
          .map(Number);
        return { pid, parent, group };
      });
  } catch {
    return [];
  }
}

/**
 * Sends SIGKILL.
 * @param target - A process id, or the negative id of a process group.
 */
function sigkill(target: number): void {
  try {
    process.kill(target, "SIGKILL");
  } catch {
    // It already exited.
  }
}

/**
 * Stops a process, everything it started, and the process groups that those lead. A harness may give a command a
 * session of its own, which the signal to the harness's group does not reach.
 * @param root - The leader of a process group that this process started and that has not exited.
 */
export function killTree(root: number): void {
  const all = running();
  const tree = new Set([root]);
  // A Set visits what is added while it is walked, so this reaches every generation.
  for (const parent of tree) {
    for (const one of all) if (one.parent === parent) tree.add(one.pid);
  }
  sigkill(-root);
  for (const one of all) {
    if (!tree.has(one.pid)) continue;
    if (one.pid === one.group) sigkill(-one.pid);
    sigkill(one.pid);
  }
}

/**
 * Stops every process whose `HOME` is a run's throwaway home: what the run started and nothing else, also when its
 * parent has exited and it has a session of its own. Only Linux tells the environment of a process, so elsewhere this
 * does nothing.
 * @param home - The throwaway home, whose path no process outside the run has.
 */
export function killHomed(home: string): void {
  if (!IS_LINUX) return;
  const mark = `\0HOME=${home}\0`;
  for (let round = 0; round < ROUNDS; round++) {
    const found = procIds().filter((pid) =>
      `\0${procFile(pid, "environ")}`.includes(mark),
    );
    if (found.length === 0) return;
    for (const pid of found) sigkill(Number(pid));
  }
}
