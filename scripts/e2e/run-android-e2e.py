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
import urllib.request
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


def build_smoke_command(
    serial: str,
    package: str,
    activity: str,
    smoke_out: Path,
    expected_version_code: int | None,
    dry_run: bool = False,
) -> list[str]:
    cmd = [
        sys.executable,
        str(SMOKE_SCRIPT),
        "--device",
        serial,
        "--package",
        package,
        "--activity",
        activity,
        "--output",
        str(smoke_out),
    ]
    if expected_version_code is not None:
        cmd += ["--expected-version-code", str(expected_version_code)]
    if dry_run:
        cmd.append("--dry-run-config")
    return cmd


def fetch_chaos_request_count(url: str) -> int:
    with urllib.request.urlopen(url, timeout=5) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    if isinstance(payload, dict):
        if isinstance(payload.get("requests"), list):
            return len(payload["requests"])
        if isinstance(payload.get("totalRequests"), int):
            return payload["totalRequests"]
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Run persistent-auth Android E2E smoke & chaos bridge")
    parser.add_argument("--package", default="do_.linux.lindo.preview", help="Target Android applicationId")
    parser.add_argument("--activity", default="do_.linux.lindo.MainActivity", help="Target Android launcher Activity")
    parser.add_argument("--expected-version-code", type=int, default=None, help="Fail if installed versionCode differs")
    parser.add_argument("--serial", default=None, help="Specific adb device serial")
    parser.add_argument("--chaos-port", type=int, default=0, help="Local Chaos Proxy port to reverse-forward via adb")
    parser.add_argument("--chaos-verify-url", default=None, help="Chaos edge metrics/events URL to assert requests arrived")
    parser.add_argument("--out", default=str(ROOT / "build" / "e2e-reports" / "android"), help="Report output directory")
    parser.add_argument("--reset-app-data", action="store_true", help="Clear target package app data before running")
    parser.add_argument("--dry-run-config", action="store_true", help="Resolve target config across wrapper and inner smoke script without invoking adb")
    args = parser.parse_args()

    out_dir = Path(args.out).resolve()
    smoke_out = out_dir / "ui-smoke"

    if args.dry_run_config:
        serial = args.serial or os.environ.get("ANDROID_SERIAL") or "emulator-5554"
        cmd = build_smoke_command(serial, args.package, args.activity, smoke_out, args.expected_version_code, dry_run=True)
        env = dict(
            os.environ,
            ANDROID_SERIAL=serial,
            LINDO_ANDROID_PACKAGE=args.package,
            LINDO_ANDROID_ACTIVITY=args.activity,
            LINDO_ANDROID_OUTPUT=str(smoke_out),
        )
        if args.expected_version_code is not None:
            env["LINDO_EXPECTED_VERSION_CODE"] = str(args.expected_version_code)
        inner = subprocess.check_output(cmd, cwd=str(ROOT), env=env, text=True)
        inner_cfg = json.loads(inner)
        if inner_cfg["device"] != serial or inner_cfg["package"] != args.package or inner_cfg["activity"] != args.activity:
            raise SystemExit(f"Target propagation mismatch: expected ({serial}, {args.package}, {args.activity}), got {inner_cfg}")
        print(json.dumps({"wrapper": {"serial": serial, "package": args.package, "activity": args.activity, "expectedVersionCode": args.expected_version_code, "outDir": str(out_dir)}, "inner": inner_cfg}, ensure_ascii=False, indent=2))
        return 0

    out_dir.mkdir(parents=True, exist_ok=True)
    smoke_out.mkdir(parents=True, exist_ok=True)
    adb = find_adb()
    devices = list_devices(adb)
    if not devices:
        print("[android-e2e] No connected Android device/emulator found (`adb devices` empty).")
        print("[android-e2e] Connect a device with USB debugging (or start an emulator) and re-run.")
        report = {
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "status": "SKIP_NO_DEVICE",
            "package": args.package,
            "activity": args.activity,
            "expectedVersionCode": args.expected_version_code,
        }
        (out_dir / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        return 2

    serial = args.serial or devices[0]
    if serial not in devices:
        raise RuntimeError(f"Requested serial {serial} not found in connected adb devices: {devices}")
    adb_prefix = [adb, "-s", serial]

    if args.reset_app_data:
        subprocess.run([*adb_prefix, "shell", "pm", "clear", args.package], check=True)

    reversed_port = False
    chaos_before = fetch_chaos_request_count(args.chaos_verify_url) if args.chaos_verify_url else None
    try:
        if args.chaos_port > 0:
            subprocess.run(
                [*adb_prefix, "reverse", f"tcp:{args.chaos_port}", f"tcp:{args.chaos_port}"],
                check=True,
            )
            reversed_port = True
            print(f"[android-e2e] Reverse-forwarded device localhost:{args.chaos_port} -> host:{args.chaos_port}")

        subprocess.run([*adb_prefix, "logcat", "-c"], check=False)
        env = dict(
            os.environ,
            ANDROID_SERIAL=serial,
            LINDO_ANDROID_PACKAGE=args.package,
            LINDO_ANDROID_ACTIVITY=args.activity,
            LINDO_ANDROID_OUTPUT=str(smoke_out),
        )
        if args.expected_version_code is not None:
            env["LINDO_EXPECTED_VERSION_CODE"] = str(args.expected_version_code)
        cmd = build_smoke_command(serial, args.package, args.activity, smoke_out, args.expected_version_code)
        smoke = subprocess.run(cmd, cwd=str(ROOT), env=env)

        chaos_hit_ok = True
        chaos_delta = None
        if args.chaos_verify_url and chaos_before is not None:
            chaos_after = fetch_chaos_request_count(args.chaos_verify_url)
            chaos_delta = chaos_after - chaos_before
            chaos_hit_ok = chaos_delta > 0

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

        passed = smoke.returncode == 0 and chaos_hit_ok
        report = {
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "status": "PASS" if passed else "FAIL",
            "serial": serial,
            "package": args.package,
            "activity": args.activity,
            "expectedVersionCode": args.expected_version_code,
            "chaosPort": args.chaos_port,
            "chaosRequestDelta": chaos_delta,
            "chaosHitOk": chaos_hit_ok,
            "smokeOutput": str(smoke_out),
            "screenshot": str(shot_path),
            "logcat": str(log_path),
        }
        (out_dir / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(f"[android-e2e] Result: {report['status']} | Report: {out_dir / 'report.json'}")
        return 0 if passed else (smoke.returncode or 1)
    finally:
        if reversed_port:
            subprocess.run([*adb_prefix, "reverse", "--remove", f"tcp:{args.chaos_port}"], check=False)


if __name__ == "__main__":
    raise SystemExit(main())
