"""Run only inside a disposable Linux test VM. No default route in either namespace."""
import asyncio
import json
import os
import signal
import subprocess as sp
import sys
from pathlib import Path

# Two independent links, delays per direction. Only random loss is stochastic.
profiles = {
    "clean": [],
    "slow": ["delay", "90ms", "15ms", "rate", "2mbit"],
    "loss": ["delay", "25ms", "5ms", "loss", "2%"],
    "narrow": ["delay", "40ms", "rate", "256kbit"],
    "blackout": ["loss", "100%"],
    "switch": ["delay", "35ms", "5ms", "rate", "1mbit"],
}
key = sys.argv[1]
assert len(key) == 12 and all(c in "0123456789abcdef" for c in key)
client, server = ("ld-" + key + side for side in ("c", "s"))
first, last = ("/tmp/" + name + ".sock" for name in (client, server))
ip = "198.18.0.1"

def run(*cmd):
    return sp.check_output(cmd, text=True)

async def forward(src, dst):
    while chunk := await src.read(65536):
        dst.write(chunk)
        await dst.drain()
    if dst.can_write_eof():
        dst.write_eof()

async def relay(reader, writer, dial):
    remote = None
    try:
        other, remote = await asyncio.wait_for(dial(), 5)
        await asyncio.wait_for(asyncio.gather(forward(reader, remote), forward(other, writer)), 30)
    except (OSError, asyncio.TimeoutError):
        pass
    finally:
        writer.close()
        if remote:
            remote.close()

async def listen(side):
    if side == client:
        listener = await asyncio.start_unix_server(
            lambda r, w: relay(r, w, lambda: asyncio.open_connection(ip, 9080)), first)
        os.chown(first, int(os.environ["SUDO_UID"]), -1)
        os.chmod(first, 0o600)
    else:
        listener = await asyncio.start_server(
            lambda r, w: relay(r, w, lambda: asyncio.open_unix_connection(last)), ip, 9080)
    print("ready", flush=True)
    async with listener:
        await listener.serve_forever()

def configure(name):
    side = "1" if name == "switch" else "0"
    for ns, dev in [(client, "c" + side), (server, "s" + side)]:
        run("tc", "-n", ns, "qdisc", "replace", "dev", dev, "root", "netem", *profiles[name])
    gateway = "192.0.2.6" if side == "1" else "192.0.2.2"
    run("ip", "-n", client, "route", "replace", ip + "/32", "via", gateway)
    return {"profile": name, "link": side, "netem": profiles[name]}

def counters():
    stats = {}
    for ns, dev in [(client, "c"), (server, "s")]:
        for i in ("0", "1"):
            entries = json.loads(run("tc", "-n", ns, "-s", "-j", "qdisc", "show", "dev", dev + i))
            row = next((e for e in entries if e["kind"] == "netem"), {})
            stats[dev+i] = {k: row.get(k, 0) for k in ("bytes", "packets", "drops")}
    return stats

def main():
    namespaces, workers = [], []
    def quit_lab(*_):
        raise SystemExit()
    signal.signal(signal.SIGHUP, quit_lab)
    signal.signal(signal.SIGTERM, quit_lab)
    try:
        for ns in (client, server):
            run("ip", "netns", "add", ns)
            namespaces.append(ns)
            run("ip", "-n", ns, "link", "set", "lo", "up")
        run("ip", "-n", server, "addr", "add", ip + "/32", "dev", "lo")
        for i in range(2):
            a, b = "c" + str(i), "s" + str(i)
            run("ip", "-n", client, "link", "add", a, "type", "veth", "peer", "name", b, "netns", server)
            for ns, dev, offset in [(client, a, 1), (server, b, 2)]:
                run("ip", "-n", ns, "addr", "add", f"192.0.2.{4*i+offset}/30", "dev", dev)
                run("ip", "-n", ns, "link", "set", dev, "up")
        configure("clean")
        for ns in (server, client):
            worker = sp.Popen(["ip", "netns", "exec", ns, sys.executable, "-u", "-c", SOURCE, key, ns],
                              stdout=sp.PIPE, text=True, stdin=sp.DEVNULL)
            workers.append(worker)
            if worker.stdout.readline().strip() != "ready":
                raise RuntimeError("Relay failed to start")
        print(json.dumps({"ready": True}), flush=True)
        for line in sys.stdin:
            name = line.strip()
            print(json.dumps(counters() if name == "stats" else configure(name)), flush=True)
    finally:
        for worker in workers:
            worker.terminate()
            worker.wait(timeout=3)
        Path(first).unlink(missing_ok=True)
        Path(last).unlink(missing_ok=True)
        for ns in reversed(namespaces):
            run("ip", "netns", "del", ns)

if len(sys.argv) > 2:
    asyncio.run(listen(sys.argv[2]))
else:
    main()
