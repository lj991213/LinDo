// One SSH connection to a disposable Colima VM. Both stream sockets stay
// private. The only way out of the two Linux namespaces is the chosen fixture.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

export async function startKernelLink(edgePort) {
  const profile = process.env.LINDO_LAB_VM;
  assert(/^lindo-lab-[a-z0-9-]+$/.test(profile), "Set LINDO_LAB_VM to a dedicated lindo-lab-* Colima profile");
  const vm = "colima-" + profile;
  const config = path.join(os.homedir(), ".colima", "_lima", vm, "ssh.config");
  const key = randomBytes(6).toString("hex");
  const code = fs.readFileSync(new URL("./netns-relay.py", import.meta.url)).toString("base64");
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const args = ["-F", config, "-S", "none", "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes",
    "-L", "127.0.0.1:" + port + ":/tmp/ld-" + key + "c.sock",
    "-R", "/tmp/ld-" + key + "s.sock:127.0.0.1:" + edgePort, "lima-" + vm,
    "sudo -n python3 -u -c 'import base64; SOURCE=base64.b64decode(\"" + code + "\"); exec(SOURCE)' " + key];
  const ssh = spawn("ssh", args, {stdio: ["pipe", "pipe", "inherit"]});
  const done = once(ssh, "close");
  const reader = readline.createInterface({input: ssh.stdout})[Symbol.asyncIterator]();
  async function command(name) {
    if (name) ssh.stdin.write(name + "\n");
    const timer = setTimeout(() => ssh.kill(), 15000);
    try {
      const line = await reader.next();
      assert(!line.done, "Linux relay unavailable");
      return JSON.parse(line.value);
    } finally { clearTimeout(timer); }
  }
  async function close() {
    ssh.stdin.end();
    const [rc] = await done;
    assert.equal(rc, 0, "Linux relay cleanup failed");
  }
  try {
    assert.equal((await command()).ready, true);
    return { url: "http://127.0.0.1:" + port, port, command, close };
  } catch (error) {
    ssh.stdin.end();
    await done;
    throw error;
  }
}
