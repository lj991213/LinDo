#!/usr/bin/env python3
"""
Lindo Android Persistent-Auth & Chaos-Lab E2E Wrapper.

Reuses the isolated `.preview` package (`do_.linux.lindo.preview` by default) so
the user's personal Lindo app data is never touched, preserves persistent login
state across runs, optionally bridges the device into the local Network Chaos Lab
via `adb reverse`, runs `scripts/android-ui-smoke.py`, and archives screenshots +
filtered logcat into `build/e2e-reports/android/`.

Usage:
  python3 scripts/e2e/run-android-e2e.py [--package do_.linux.lindo.preview] [--chaos-port 18080]
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SMOKE_SCRIPT = ROOT / "scripts" / "android-ui-smoke.py"


def find_adb() -> str:
    found = shutil.which("adb")
    if found:
        return found
    sdk_adb = Path.home() / "Library" / "Android" / "sdk" / "platform-tools" / "adb"
    if sdk_adb.exists():
        return str(sdk_adb)
    raise RuntimeError("adb not found on PATH or ~/Library/Android/sdk/platform-tools/adb")


def list_devices(adb: str) -> list[str]:
    out = subprocess.check_output([adb, "devices"], text=True)
    devices: list[str] = []
    for line in out.splitlines()[1:]:
        parts = line.strip().split()
        if len(parts) >= 2 and parts[1] == "device":
            devices.append(parts[0])
    return devices


def main() -> int:
    parser = argparse.ArgumentParser(description="Run persistent-auth Android E2E smoke & chaos bridge")
    parser.add_argument("--package", default="do_.linux.lindo.preview", help="Target Android applicationId")
    parser.add_argument("--serial", default=None, help="Specific adb device serial")
    parser.add_argument("--chaos-port", type=int, default=0, help="Local Chaos Proxy port to reverse-forward via adb")
    parser.add_argument("--out", default=str(ROOT / "build" / "e2e-reports" / "android"), help="Report output directory")
    parser.add_argument("--reset-app-data", action="store_true", help="Clear target package app data before running")
    args = parser.parse_args()

    out_dir = Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    adb = find_adb()
    devices = list_devices(adb)
    if not devices:
        print("[android-e2e] No connected Android device/emulator found (`adb devices` empty).")
        print("[android-e2e] Connect a device with USB debugging (or start an emulator) and re-run.")
        report = {
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "status": "SKIP_NO_DEVICE",
            "package": args.package,
        }
        (out_dir / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        return 2

    serial = args.serial or devices[0]
    adb_prefix = [adb, "-s", serial]

    if args.reset_app_data:
        subprocess.run([*adb_prefix, "shell", "pm", "clear", args.package], check=False)

    reversed_port = False
    try:
        if args.chaos_port > 0:
            subprocess.run(
                [*adb_prefix, "reverse", f"tcp:{args.chaos_port}", f"tcp:{args.chaos_port}"],
                check=True,
            )
            reversed_port = True
            print(f"[android-e2e] Reverse-forwarded device localhost:{args.chaos_port} -> host:{args.chaos_port}")

        subprocess.run([*adb_prefix, "logcat", "-c"], check=False)
        env = dict(os.environ, ANDROID_SERIAL=serial, LINDO_ANDROID_PACKAGE=args.package)
        smoke = subprocess.run([sys.executable, str(SMOKE_SCRIPT)], cwd=str(ROOT), env=env)

        # Capture screenshot + filtered Lindo logcat
        shot_path = out_dir / "final-screen.png"
        with shot_path.open("wb") as f:
            subprocess.run([*adb_prefix, "exec-out", "screencap", "-p"], stdout=f, check=False)

        log_path = out_dir / "logcat-lindo.txt"
        log_out = subprocess.run(
            [*adb_prefix, "logcat", "-d", "-v", "time", "LinDo:V", "AndroidRuntime:E", "*:S"],
            text=True,
            capture_output=True,
            check=False,
        )
        log_path.write_text(log_out.stdout or "", encoding="utf-8")

        report = {
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "status": "PASS" if smoke.returncode == 0 else "FAIL",
            "serial": serial,
            "package": args.package,
            "chaosPort": args.chaos_port,
            "screenshot": str(shot_path),
            "logcat": str(log_path),
        }
        (out_dir / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(f"[android-e2e] Result: {report['status']} | Report: {out_dir / 'report.json'}")
        return smoke.returncode
    finally:
        if reversed_port:
            subprocess.run([*adb_prefix, "reverse", "--remove", f"tcp:{args.chaos_port}"], check=False)


if __name__ == "__main__":
    raise SystemExit(main())
