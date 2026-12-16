// Disposable profiles and a private, loopback-only TLS origin. No real user, site or proxy settings.
using System.Diagnostics;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class Lab {
    const int Proxy = 10808;
    static volatile bool abort;
    static int count429;
    static string pin = "";
    static readonly string root = Directory.CreateTempSubdirectory("lindo-lab-").FullName;

    [STAThread]
    static int Main(string[] args) {
        int exit = 1;
        using var window = new Form();
        window.Shown += async (_, _) => {
            try { exit = await Run(window, int.Parse(args[0]), args[1]); }
            catch (Exception ex) { Console.Error.WriteLine(ex); }
            finally { window.Close(); }
        };
        Application.Run(window);
        return exit;
    }

    static async Task<int> Run(Form window, int gateway, string mode) {
        using var rsa = RSA.Create(2048);
        pin = Convert.ToBase64String(SHA256.HashData(rsa.ExportSubjectPublicKeyInfo()));
        var req = new CertificateRequest("CN=forum.test", rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        var san = new SubjectAlternativeNameBuilder();
        san.AddDnsName("forum.test");
        req.CertificateExtensions.Add(san.Build());
        // SChannel needs a key container. Re-import the test-only key, without
        // installing the certificate in a trust store, and delete it on dispose.
        using var ephemeral = req.CreateSelfSigned(DateTimeOffset.UtcNow.AddHours(-1), DateTimeOffset.UtcNow.AddDays(1));
        using var cert = new X509Certificate2(ephemeral.Export(X509ContentType.Pfx));
        using var origin = new TcpListener(IPAddress.Loopback, 0);
        origin.Start();
        int port = ((IPEndPoint)origin.LocalEndpoint).Port;
        _ = Serve(origin, cert, false);
        var config = new {
            log = new { loglevel = "info" },
            inbounds = new[] { new { listen = "127.0.0.1", port = Proxy, protocol = "mixed", settings = new { auth = "noauth" } } },
            outbounds = new[] { new { protocol = "freedom", settings = new { redirect = $"127.0.0.1:{port}" } } }
        };
        var file = Path.Combine(root, "fixture.json");
        File.WriteAllText(file, System.Text.Json.JsonSerializer.Serialize(config));
        using var core = Process.Start("core/xray.exe", $"run -c \"{file}\"")!;
        try {
            for (int n=0; ; n++) {
                if (core.HasExited || n > 80) throw new Exception("Xray did not start");
                using var check = new TcpClient();
                try { await check.ConnectAsync(IPAddress.Loopback, Proxy); break; }
                catch (SocketException) { await Task.Delay(100); }
            }
            Console.WriteLine($"mode={mode} engine={CoreWebView2Environment.GetAvailableBrowserVersionString()}");
            Require(await Navigate(window, Proxy, "native-ok") == 200);
            Require(await Navigate(window, gateway, "gateway-ok") == 200);
            abort = true;
            var nativeError = await Navigate(window, Proxy, "native-cut");
            var gatewayError = await Navigate(window, gateway, "gateway-cut");
            Require(nativeError <= 0 && gatewayError <= 0);
            abort = false;
            Require(await Navigate(window, gateway, "gateway-recovered") == 200);
            Require(await Navigate(window, Proxy, "native-after-tls") <= 0);
            Require(await Navigate(window, gateway, "gateway-after-tls") <= 0);
            Require(await Navigate(window, gateway, "gateway-session") == 200);
            Require(count429 == 1);
        } finally {
            if (!core.HasExited) core.Kill(true);
            await core.WaitForExitAsync();
        }
        // Separate fault injection, not an assumption about Xray: a local HTTP proxy
        // can defer its CONNECT response until the upstream TCP connection succeeds.
        using var slow = new TcpListener(IPAddress.Loopback, Proxy);
        slow.Start();
        _ = Serve(slow, cert, true);
        Require(await Navigate(window, Proxy, "native-slow") == 200);
        Require(await Navigate(window, gateway, "gateway-slow") == 200);
        return 0;
    }

    static void Require(bool ok) {
        if (!ok) throw new Exception("WebView2 control and gateway must agree");
    }

    static async Task<int> Navigate(Form window, int port, string name) {
        using var view = new WebView2 { Dock = DockStyle.Fill };
        window.Controls.Add(view);
        var options = new CoreWebView2EnvironmentOptions {
            AdditionalBrowserArguments = $"--proxy-server=http://127.0.0.1:{port} --proxy-bypass-list=<-loopback> --ignore-certificate-errors-spki-list={pin} --disable-background-networking --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection"
        };
        var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(root, name), options);
        await view.EnsureCoreWebView2Async(env);
        if (name == "gateway-session") {
            // Keep the same profile and WebView2 instance across a local synthetic
            // login, a server limit and a user-initiated follow-up.
            Require(await Load(view, "fixture-login", "login") == 200);
            Require(await Load(view, "limited", "limited") == 429);
            await Task.Delay(1050);
            return await Load(view, "session-intact", "session");
        }
        return await Load(view, name, name.EndsWith("-after-tls") ? "abort" : "about");
    }

    static async Task<int> Load(WebView2 view, string name, string path) {
        var done = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        var watch = Stopwatch.StartNew();
        void Completed(object sender, CoreWebView2NavigationCompletedEventArgs e) {
            Console.WriteLine($"{name} success={e.IsSuccess} HTTP={e.HttpStatusCode} error={e.WebErrorStatus} ({(int)e.WebErrorStatus}) ms={watch.ElapsedMilliseconds}");
            if (e.IsSuccess && e.HttpStatusCode == 0) return;
            done.TrySetResult(e.HttpStatusCode > 0 ? e.HttpStatusCode : -(int)e.WebErrorStatus);
        }
        view.CoreWebView2.NavigationCompleted += Completed;
        try {
            view.CoreWebView2.Navigate("https://forum.test/" + path);
            return await done.Task.WaitAsync(TimeSpan.FromSeconds(20));
        } finally { view.CoreWebView2.NavigationCompleted -= Completed; }
    }

    static async Task Serve(TcpListener listener, X509Certificate2 cert, bool slow) {
        while (true) {
            var client = await listener.AcceptTcpClientAsync();
            _ = Respond(client, cert, slow);
        }
    }

    static async Task Respond(TcpClient client, X509Certificate2 cert, bool slow) {
        using (client) try {
            Console.WriteLine($"origin accepted slow={slow} abort={abort}");
            var stream = client.GetStream();
            if (slow) {
                using var connect = new StreamReader(stream, Encoding.ASCII, false, 1024, true);
                if (await connect.ReadLineAsync() != "CONNECT forum.test:443 HTTP/1.1") return;
                while (!string.IsNullOrEmpty(await connect.ReadLineAsync())) {}
                await Task.Delay(7000);
                await stream.WriteAsync("HTTP/1.1 200 Connection established\r\n\r\n"u8.ToArray());
            }
            if (abort) {
                var data = new byte[16384];
                if (await stream.ReadAsync(data) > 0) await Task.Delay(1000);
                return;
            }
            using var tls = new SslStream(stream);
            await tls.AuthenticateAsServerAsync(cert);
            using var request = new StreamReader(tls, Encoding.ASCII, false, 1024, true);
            var line = await request.ReadLineAsync();
            Console.WriteLine($"origin path={line?.Split(' ').ElementAtOrDefault(1)?.Split('?')[0]}");
            bool signedIn = false;
            string header;
            while (!string.IsNullOrEmpty(header = await request.ReadLineAsync())) {
                if (header.StartsWith("Cookie:", StringComparison.OrdinalIgnoreCase)
                    && header.Contains("lab_session=present")) signedIn = true;
            }
            if (line?.StartsWith("GET /abort ") == true) {
                await tls.ShutdownAsync();
                return;
            }
            var status = "200 OK";
            if (line?.StartsWith("GET /login ") == true) {
                status += "\r\nSet-Cookie: lab_session=present; Secure; HttpOnly; Path=/";
            } else if (line?.StartsWith("GET /limited ") == true) {
                Interlocked.Increment(ref count429);
                status = "429 Too Many Requests\r\nRetry-After: 1";
            } else if (line?.StartsWith("GET /session ") == true && !signedIn) {
                status = "401 Unauthorized";
            }
            await tls.WriteAsync(Encoding.ASCII.GetBytes($"HTTP/1.1 {status}\r\nContent-Type: text/html\r\nConnection: close\r\nContent-Length: 2\r\n\r\nok"));
        } catch (Exception e) { Console.WriteLine($"origin: {e.GetType().Name} {e.GetBaseException().Message}"); }
    }
}
