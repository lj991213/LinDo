"""Replay a Windows proxy change only on the disposable hosted CI image."""
import contextlib
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time

LAB = Path(__file__).resolve().parent
ROOT = LAB.parents[1]
BASE = 'c56289c1b971f71efe35bf870ead22685282ab29'


def replace(path, old, new):
    source = path.read_text(encoding='utf-8')
    if source.count(old) != 1:
        raise RuntimeError(f'Unexpected fixture anchor in {path.name}')
    path.write_text(source.replace(old, new), encoding='utf-8')


def stage(path, version):
    # Stage only test sources in a fresh directory. Never edit the checkout or release binaries.
    ref = BASE if version == 'old' else 'HEAD'
    archive = path / 'source.tar'
    subprocess.run(['git', 'archive', '-o', archive, ref, 'native-ech', 'desktop-tauri/src-tauri',
                    'composeApp/src/androidMain/assets'], cwd=ROOT, check=True)
    subprocess.run(['tar', '-xf', archive], cwd=path, check=True)
    native = path / 'native-ech'
    desktop = path / 'desktop-tauri/src-tauri'
    # Reuse native-ech's existing BoringSSL test server / ECH key pair and enable
    # its two dev dependencies in this copy. Real gateway and certificate validation.
    replace(native / 'Cargo.toml', '[dev-dependencies]', '')
    lib = native / 'src/lib.rs'
    source = lib.read_text(encoding='utf-8')
    test = source.split('async fn test_loopback_ech_gateway_and_tunnel_end_to_end()', 1)[1]
    vector = test[test.index('let ech_cfg ='):test.index('// Mint an upstream server CA')]
    acceptor = test[test.index('let mut up_acc_builder'):test.index('let upstream_listener')]
    # WebView2 receives the same chain as the app gateway, pinned in the process only.
    anchor = 'up_acc_builder.set_certificate(&up_leaf.cert).unwrap();'
    if anchor not in acceptor:
        raise RuntimeError('Unexpected TLS acceptor')
    acceptor = acceptor.replace(anchor, anchor + '\n        up_acc_builder.add_extra_chain_cert(ca.root_cert().clone()).unwrap();')
    fixture = (LAB / 'origin.rs').read_text(encoding='utf-8').replace('// ECH_ACCEPTOR', vector + acceptor)
    (native / 'src/lab.rs').write_text(fixture, encoding='utf-8')
    replace(lib, 'let upstream = UpstreamPool::new(Arc::clone(&doh))?;',
            'let upstream = lab::pool(Arc::clone(&doh), Arc::clone(&ca));')
    with lib.open('a', encoding='utf-8') as f:
        f.write('\npub mod lab;\n')
    # No production DoH, including asynchronous gateway warmup. The ECH target
    # comes from the in-process test override above, constrained to loopback.
    doh = native / 'src/doh.rs'
    signature = 'pub async fn get_ech_and_sticky_ip(&self) -> Result<(Vec<u8>, Ipv4Addr), String> {'
    replace(doh, signature, signature + '\n        if cfg!(windows) { return Err("offline lab".into()); }')
    replace(desktop / 'src/legacy.rs', 'let base = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));\n    let dir = base.join(".lindo");',
            'let dir = std::path::PathBuf::from(std::env::var_os("LINDO_LAB_HOME").unwrap());')
    # A transport-level retry of a GET is distinct from a second app navigation.
    replace(desktop / 'src/win_webview_bridge.rs', 'wv.navigate(parsed)',
            'if parsed.path().starts_with("/session/otp/") { lindo_ech::lab::OTP_NAVIGATIONS.fetch_add(1, Ordering::SeqCst); }\n            wv.navigate(parsed)')
    with (desktop / 'src/bridge.rs').open('a', encoding='utf-8') as f:
        f.write('\n#[cfg(all(test, windows))]\n#[path = "lab.rs"] mod lab;\n')
    (desktop / 'src/lab.rs').write_bytes((LAB / 'journey.rs').read_bytes())
    return desktop


@contextlib.contextmanager
def windows_fixture(work):
    import winreg
    route = r'Software\Microsoft\Windows\CurrentVersion\Internet Settings'
    hosts = Path(os.environ['SystemRoot']) / 'System32/drivers/etc/hosts'
    previous = hosts.read_bytes()
    config = work / 'local.json'
    config.write_text(json.dumps({
        'log': {'loglevel': 'warning'},
        'inbounds': [{'listen': '127.0.0.1', 'port': 10808, 'protocol': 'mixed', 'settings': {'auth': 'noauth'}}],
        'outbounds': [{'protocol': 'freedom', 'settings': {'redirect': '127.0.0.1:10809'}}]
    }), encoding='ascii')
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, route, 0, winreg.KEY_READ | winreg.KEY_SET_VALUE) as key:
        values = dict(ProxyEnable=0, ProxyServer='127.0.0.1:10808', ProxyOverride='localhost;127.*;<local>', AutoConfigURL='')
        backup = {}
        for name in values:
            try:
                backup[name] = winreg.QueryValueEx(key, name)
            except FileNotFoundError:
                backup[name] = None
        xray = subprocess.Popen([LAB / 'core/xray.exe', 'run', '-c', config])
        try:
            hosts.write_bytes(previous + b'\r\n127.0.0.1 linux.do\r\n')
            subprocess.run(['ipconfig', '/flushdns'], check=True)
            if {r[4][0] for r in socket.getaddrinfo('linux.do', 443, type=socket.SOCK_STREAM)} != {'127.0.0.1'}:
                raise RuntimeError('Not loopback')
            for name, value in values.items():
                winreg.SetValueEx(key, name, 0, winreg.REG_DWORD if isinstance(value, int) else winreg.REG_SZ, value)
            time.sleep(1)
            if xray.poll() is not None:
                raise RuntimeError('Xray failed to start')
            yield
        finally:
            for name, item in backup.items():
                if item is None:
                    with contextlib.suppress(FileNotFoundError):
                        winreg.DeleteValue(key, name)
                else:
                    winreg.SetValueEx(key, name, 0, item[1], item[0])
            hosts.write_bytes(previous)
            subprocess.run(['ipconfig', '/flushdns'])
            xray.terminate()
            xray.wait(timeout=10)


def main():
    if (os.name != 'nt' or os.getenv('GITHUB_ACTIONS') != 'true'
            or os.getenv('LINDO_RUNNER_ENV') != 'github-hosted'):
        raise RuntimeError('Only the GitHub-hosted disposable Windows VM is supported')
    work = Path(tempfile.mkdtemp(prefix='lindo-windows-', dir=os.environ['RUNNER_TEMP']))
    env = dict(os.environ, CARGO_TARGET_DIR=str(ROOT / 'desktop-tauri/src-tauri/target'))
    failures = []
    for version in ('old', 'candidate'):
        path = work / version
        path.mkdir()
        desktop = stage(path, version)
        print(f'Preparing {version} test binary', flush=True)
        cargo = ['cargo', 'test', '--offline', '--lib', 'virtual_windows_login_journey']
        subprocess.run([*cargo, '--no-run'], cwd=desktop, env=env, check=True)
        with windows_fixture(path):
            for case in ('probe', 'otp', 'aborted'):
                print(f'Windows virtual journey {version} {case}', flush=True)
                env.update(LINDO_LAB_HOME=str(path / case), LINDO_LAB_CASE=case, LINDO_LAB_VERSION=version)
                result = subprocess.run([*cargo, '--', '--ignored', '--nocapture', '--test-threads=1'],
                                        cwd=desktop, env=env, timeout=130)
                if result.returncode:
                    failures.append((version, case))
    if failures:
        raise RuntimeError(f'Failed Windows checks: {failures}')


if __name__ == '__main__':
    main()
