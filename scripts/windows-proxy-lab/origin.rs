// Included only in a temporary copy of native-ech on a disposable Windows runner.
// Use the same TLS server and ECH test vector as the existing loopback test.
use super::*;
use base64::Engine as _;
use boring2::ssl::{SslAcceptor, SslMethod};
use foreign_types::ForeignTypeRef;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
use std::time::Duration;

pub static CUT: AtomicUsize = AtomicUsize::new(0);
pub static OTP_ABORTS: AtomicUsize = AtomicUsize::new(0);
pub static OTP_NAVIGATIONS: AtomicUsize = AtomicUsize::new(0);
pub static OTP: AtomicUsize = AtomicUsize::new(0);
pub static LIMIT: AtomicUsize = AtomicUsize::new(0);
pub static SHIELD: AtomicUsize = AtomicUsize::new(0);
pub static PROBES: AtomicUsize = AtomicUsize::new(0);

pub fn pool(doh: Arc<DohResolver>, ca: Arc<CaAuthority>) -> Arc<UpstreamPool> {
    let up_leaf = ca.leaf_for_host("linux.do").unwrap();
    // ECH_ACCEPTOR
    let direct = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = direct.local_addr().unwrap();
    let proxied = TcpListener::bind("127.0.0.1:10809").unwrap();
    for (listener, via_proxy) in [(direct, false), (proxied, true)] {
        let acceptor = up_acceptor.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let acceptor = acceptor.clone();
                std::thread::spawn(move || {
                    stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
                    let Ok(mut tls) = acceptor.accept(stream) else {
                        eprintln!("LAB origin client ended before TLS");
                        return;
                    };
                    let ech = tls.ssl().ech_accepted();
                    if ech == via_proxy { eprintln!("LAB origin unexpected ECH route"); return; }
                    let mut reader = BufReader::new(&mut tls);
                    let mut first = String::new();
                    if reader.read_line(&mut first).unwrap_or_default() == 0 { return; }
                    let mut signed_in = false;
                    let mut line = String::new();
                    loop {
                        line.clear();
                        if reader.read_line(&mut line).unwrap_or_default() == 0 { return; }
                        if line.trim().is_empty() { break; }
                        if line.to_ascii_lowercase().starts_with("cookie:") &&
                            line.contains("_t=fixture_session") { signed_in = true; }
                    }
                    let path = first.split_whitespace().nth(1).unwrap_or("").split('?').next().unwrap();
                    // The runtime may also send its own startup traffic to Xray.
                    // Only count forum navigations. Never log arbitrary browser URLs.
                    if !matches!(path, "/about" | "/about.json" | "/confirmed" | "/session/current.json" |
                        "/lab-limit.json" | "/lab-shield.json") && !path.starts_with("/session/otp/") {
                        let _ = tls.shutdown();
                        return;
                    }
                    let safe_path = if path.starts_with("/session/otp/") { "/session/otp/[fixture]" } else { path };
                    eprintln!("LAB origin proxy={via_proxy} ech={ech} path={safe_path} authenticated={signed_in}");
                    if via_proxy {
                        // Xray and TLS both worked. Simulate a broken outbound before any HTTP response.
                        CUT.fetch_add(1, SeqCst);
                        if path.starts_with("/session/otp/") { OTP_ABORTS.fetch_add(1, SeqCst); }
                        std::thread::sleep(Duration::from_millis(350));
                        let _ = tls.shutdown();
                        return;
                    }
                    let (status, headers, body) = match path {
                        "/session/otp/second" if OTP.fetch_add(1, SeqCst) == 0 => (
                            "302 Found",
                            "Location: /confirmed\r\nSet-Cookie: _t=fixture_session; Secure; HttpOnly; Path=/\r\n", ""),
                        "/confirmed" if signed_in => (
                            "200 OK", "Content-Type: text/html\r\n",
                            r#"<!doctype html><meta name="csrf-token" content="local"><body data-discourse-setup><script type="application/json" id="data-preloaded">{"currentUser":{"id":11,"username":"fixture","name":"Fixture"}}</script><div id="main-outlet">Fixture</div></body>"#),
                        "/about" => ("200 OK", "Content-Type: text/html\r\n",
                            r#"<!doctype html><meta name="csrf-token" content="local"><body data-discourse-setup><div id="main-outlet">Forum</div></body>"#),
                        "/about.json" => {
                            PROBES.fetch_add(1, SeqCst);
                            ("200 OK", "Content-Type: application/json\r\n", r#"{"about":{}}"#)
                        }
                        "/lab-limit.json" if signed_in => {
                            LIMIT.fetch_add(1, SeqCst);
                            ("429 Too Many Requests", "Content-Type: application/json\r\nRetry-After: 2\r\n", "{}")
                        }
                        "/lab-shield.json" if signed_in => {
                            SHIELD.fetch_add(1, SeqCst);
                            ("429 Too Many Requests", "Content-Type: text/html\r\ncf-mitigated: challenge\r\n",
                                "<html><title>Just a moment...</title><body id='challenge-running'></body></html>")
                        }
                        "/session/current.json" if signed_in => ("200 OK", "Content-Type: application/json\r\n",
                            r#"{"current_user":{"id":11,"username":"fixture","name":"Fixture"}}"#),
                        _ => ("404 Not Found", "Content-Type: application/json\r\n", "{}"),
                    };
                    let _ = write!(tls, "HTTP/1.1 {status}\r\n{headers}Cache-Control: no-store\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len());
                    let _ = tls.flush();
                    let _ = tls.shutdown();
                });
            }
        });
    }
    UpstreamPool::new_with_test_override(doh, tls_upstream::TestTargetOverride {
        addr, ech_config_list: ech_list, ca_cert: ca.root_cert().clone(),
    }).unwrap()
}
