/**
 * media-drive.sh (mounts a private media bucket read-only on an editor's Mac). Nothing here touches a real Keychain, LaunchAgent or mount:
 * the script runs under a temp HOME with fake rclone, security, launchctl, diskutil and umount on the PATH; the interactive and mounting
 * parts are checked as text.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LOCAL_SKILL_SCRIPTS } from "../skill-scripts.generated";

const DIR = path.join(process.cwd(), "workers/editor/local/scripts");
const SCRIPT = path.join(DIR, "media-drive.sh");
const text = readFileSync(SCRIPT, "utf8");
const code = text
  .split("\n")
  .filter((l) => !/^\s*#/.test(l))
  .join("\n");
const bash = spawnSync("/bin/bash", ["--version"]).status === 0;
const ENDPOINT = "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com";
const BUCKET = "media-bucket";
const PREFIX = "ws/0f0f0f0f-1111-4222-8333-444444444444/library";

let root: string;
let home: string;
let fakeBin: string;
const PLAIN_PATH = "/usr/bin:/bin";

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "media-drive-test-"));
  home = path.join(root, "home");
  fakeBin = path.join(root, "bin");
  mkdirSync(home);
  mkdirSync(fakeBin);
  const fake = (name: string, body: string) => {
    writeFileSync(path.join(fakeBin, name), `#!/bin/bash\n${body}\n`);
    chmodSync(path.join(fakeBin, name), 0o755);
  };
  fake("rclone", "exit 0");
  fake("security", "exit 44"); // reports no Keychain item
  fake("launchctl", "exit 1");
  fake("diskutil", "exit 1");
  fake("umount", "exit 1");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const run = (args: string[], opts: { fakes?: boolean } = {}) =>
  spawnSync("/bin/bash", [SCRIPT, ...args], {
    encoding: "utf8",
    input: "",
    env: { NODE_ENV: "test", HOME: home, PATH: opts.fakes ? `${fakeBin}:${PLAIN_PATH}` : PLAIN_PATH },
  });
const homeFiles = () => readdirSync(home, { recursive: true });

describe.skipIf(!bash)("media-drive.sh behaviour", () => {
  it("is valid bash", () => {
    expect(spawnSync("/bin/bash", ["-n", SCRIPT]).status).toBe(0);
  });
  it("prints usage and exits 64 for no command or an unknown one", () => {
    for (const args of [[], ["frobnicate"]]) {
      const r = run(args);
      expect(r.status).toBe(64);
      expect(r.stderr).toMatch(/Usage: media-drive\.sh/);
    }
  });
  it("status says rclone missing (exit 3) when rclone is not on the PATH", () => {
    const r = run(["status", "demo"]);
    expect(r.stdout).toBe("rclone missing\n");
    expect(r.status).toBe(3);
  });
  it("status says not set up (exit 2) when there is no Keychain item and no saved settings", () => {
    const r = run(["status", "demo"], { fakes: true });
    expect(r.stdout).toBe("not set up\n");
    expect(r.status).toBe(2);
    expect(homeFiles()).toEqual([]);
  });
  it("setup refuses without a terminal, naming the person's own Terminal, and writes nothing", () => {
    const r = run(["setup", "demo", ENDPOINT, BUCKET, PREFIX], { fakes: true });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/their own Terminal/);
    expect(r.stdout).toBe("");
    expect(homeFiles()).toEqual([]);
  });
  it("refuses a bad name, endpoint, bucket or prefix, writing nothing", () => {
    for (const n of ["", "Demo", "-demo", "has space", "a/b", "..", "a".repeat(42)]) {
      const r = run(["setup", n, ENDPOINT, BUCKET, PREFIX], { fakes: true });
      expect(r.status, n).toBe(1);
      expect(r.stderr, n).toMatch(/drive name is not valid/);
    }
    for (const e of ["", "http://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com", "https://abc.r2.cloudflarestorage.com", `${ENDPOINT}/`, `${ENDPOINT}.evil.com`, `${ENDPOINT} --x`]) {
      const r = run(["setup", "demo", e, BUCKET, PREFIX], { fakes: true });
      expect(r.status, e).toBe(1);
      expect(r.stderr, e).toMatch(/endpoint is not a Cloudflare R2 address/);
    }
    for (const b of ["", "A", "x", "-bad", "has space", "under_score", "a".repeat(64), "bucket;rm", "bucket/../x"]) {
      const r = run(["setup", "demo", ENDPOINT, b, PREFIX], { fakes: true });
      expect(r.status, b).toBe(1);
      expect(r.stderr, b).toMatch(/bucket name is not valid/);
    }
    for (const p of ["", "..", "ws/../x", "ws/..", "../x", "ws//library", "/ws/library", "ws/lib rary", "ws/lib;rm", "ws/$(x)", "a".repeat(202)]) {
      const r = run(["setup", "demo", ENDPOINT, BUCKET, p], { fakes: true });
      expect(r.status, p).toBe(1);
      expect(r.stderr, p).toMatch(/folder inside the bucket is not valid/);
    }
    expect(homeFiles()).toEqual([]);
  });
});

describe("media-drive.sh text", () => {
  it("is the copy the bundle carries, and the bundle covers exactly the files in the folder", () => {
    const files = readdirSync(DIR).filter((f) => /\.(py|sh)$/.test(f));
    expect(Object.keys(LOCAL_SKILL_SCRIPTS).sort()).toEqual(files.sort());
    for (const f of files) expect(LOCAL_SKILL_SCRIPTS[f], f).toBe(readFileSync(path.join(DIR, f), "utf8"));
  });
  it("names nothing from Wonderfly", () => {
    expect(text).not.toMatch(/wonderfly/i);
    expect(text).not.toContain("—");
  });
  it("mounts read-only, per drive name", () => {
    expect(code).toContain("--read-only");
    expect(code).toContain("--umask 077");
    for (const flag of ["nfsmount", "--vfs-cache-mode full", "--vfs-cache-max-size 20G", "--dir-cache-time 1h", '--volname "Nekter Media $NAME"', "--log-level NOTICE"]) expect(code).toContain(flag);
    expect(code).toContain('MOUNT_POINT="/Users/Shared/Nekter Media/$NAME"');
    expect(code).toContain('"nektermedia:$bucket/$prefix"');
    expect(code).toContain('LABEL="io.nekter.media-drive.$NAME"');
    expect(code).toContain('CONF="$HOME/.config/nekter/media-drive-$NAME.conf"');
    expect(code).toContain('KC_SERVICE="nekter-media-drive-$NAME"');
  });
  it("never prints a key: key variables appear only where they are read, validated, exported or piped into security", () => {
    const lines = code.split("\n").filter((l) => /\b(key_id|secret|token)\b|SECRET_ACCESS_KEY|ACCESS_KEY_ID|SESSION_TOKEN/.test(l));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) {
      expect(l, l).not.toMatch(/\becho\b|\blogger\b|\btee\b|>>|\bcat\b|\bset -x\b/);
      const die = l.match(/\bdie\b(.*)$/);
      if (die) expect(die[1], l).not.toContain("$");
      if (/\bprintf\b/.test(l)) expect(l, l).toMatch(/\| security -i/);
    }
    expect(code).not.toMatch(/set -x|\bxtrace\b|declare -p|\benv\b\s*\||\bprintenv\b/);
  });
  it("gives the key to rclone through environment variables only, never as an argument", () => {
    for (const v of ["RCLONE_CONFIG_NEKTERMEDIA_TYPE=s3", "RCLONE_CONFIG_NEKTERMEDIA_PROVIDER=Cloudflare", "RCLONE_CONFIG_NEKTERMEDIA_ACCESS_KEY_ID", "RCLONE_CONFIG_NEKTERMEDIA_SECRET_ACCESS_KEY", "RCLONE_CONFIG_NEKTERMEDIA_ENDPOINT", "RCLONE_CONFIG_NEKTERMEDIA_SESSION_TOKEN"]) expect(code).toContain(v);
    for (const l of code.split("\n").filter((x) => /\brclone\b/.test(x) && !/command -v rclone/.test(x))) {
      expect(l, l).not.toMatch(/\$\{?(key_id|secret|token)\b|access[-_]key|secret[-_]access|session[-_]token|--s3-/i);
    }
    expect(code).not.toMatch(/-w\s+"?\$/); // security -w <value> would put the key in a command line
    expect(code).toMatch(/\| security -i/);
    // the session token reaches rclone only when one is stored
    expect(code).toMatch(/if \[ -n "\$token" \]; then\s+export RCLONE_CONFIG_NEKTERMEDIA_SESSION_TOKEN/);
  });
  it("keeps the key out of the LaunchAgent and reads it back from the Keychain at run time", () => {
    const plist = code.slice(code.indexOf("write_plist() {"), code.indexOf("agent_loaded()"));
    expect(plist).not.toMatch(/key_id|secret|token|SECRET|ACCESS_KEY|security /);
    expect(plist).toContain("<string>mount</string>\n    <string>$NAME</string>");
    expect(plist).toContain("<string>/bin/bash</string>");
    expect(plist).toContain("<key>ThrottleInterval</key>");
    expect(plist).toContain("<key>SuccessfulExit</key>");
    expect(code).toContain('security find-generic-password -s "$KC_SERVICE" -a "$KC_ID_ACCOUNT" -w');
    expect(code).toContain('KC_TOKEN_ACCOUNT="session_token"');
  });
  it("uses no eval, sources nothing and asks for the key with no echo, only on a terminal", () => {
    expect(code).not.toMatch(/\beval\b|^\s*(source|\.)\s/m);
    expect(code).toMatch(/read -r -s -p "Access Key ID: "/);
    expect(code).toMatch(/read -r -s -p "Secret Access Key: "/);
    expect(code).toMatch(/read -r -s -p "Session token \(press Return if you were not given one\): "/);
    expect(code).toContain("set -euo pipefail");
    expect(code).toContain("[ -t 0 ]");
    expect(code).not.toMatch(/\$\{[a-z_]+,,\}|declare -A/); // bash 3.2
  });
  it("deletes nothing under the mount point: only rmdir of the empty folder and its own files", () => {
    expect(code).not.toMatch(/rm\s+-[a-zA-Z]*r|rm -rf|find .*-delete|\bshred\b/);
    expect(code).toContain('rmdir "$MOUNT_POINT"');
    for (const l of code.split("\n").filter((x) => /\brm\b/.test(x))) expect(l, l).toMatch(/rm -f -- "\$(PLIST|CONF)"/);
  });
});
