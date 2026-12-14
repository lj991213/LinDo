/**
 * Programmable local HTTP / CONNECT Chaos Proxy.
 *
 * Sits between a client (or Tauri bridge / Chrome / Android adb-reverse) and the
 * local Chaos Edge server to faithfully simulate real-world network environments:
 *  - healthy:      forwards with consistent egress IP header
 *  - dual-egress:  tags /challenge with verifyEgressIp and API paths with egressIp
 *  - fake-ip:      attaches Fake-IP (198.18.0.42) resolution metadata
 *  - degraded:     injects latency + optional first-request TCP abort (network handoff)
 *  - dead:         immediately resets connections (stale/closed system proxy)
 */

import http from "node:http";
import net from "node:net";

export async function startChaosProxy(targetPort, initialProfile) {
  let profile = { ...initialProfile };
  let droppedOnce = false;
  const stats = {
    forwarded: 0,
    dropped: 0,
    connectTunnels: 0,
    dualEgressSplits: 0,
  };

  function resolveEgressHeaders(reqPath) {
    const isVerifyPath = reqPath.startsWith("/challenge") || reqPath.startsWith("/__turnstile_subframes__");
    const egressIp =
      profile.proxyMode === "dual-egress" && isVerifyPath
        ? profile.verifyEgressIp
        : profile.egressIp;
    if (profile.proxyMode === "dual-egress" && isVerifyPath && egressIp !== profile.egressIp) {
      stats.dualEgressSplits += 1;
    }
    const headers = {
      "x-chaos-egress-ip": egressIp,
      "x-chaos-proxy-mode": profile.proxyMode,
    };
    if (profile.fakeIp) {
      headers["x-chaos-resolved-ip"] = "198.18.0.42";
    }
    return headers;
  }

  const server = http.createServer((clientReq, clientRes) => {
    if (profile.proxyMode === "dead") {
      stats.dropped += 1;
      clientReq.socket.destroy();
      return;
    }
    if (profile.dropFirstRequest && !droppedOnce && !String(clientReq.url || "").startsWith("/__chaos__/")) {
      droppedOnce = true;
      stats.dropped += 1;
      clientReq.socket.destroy();
      return;
    }

    const parsed = new URL(clientReq.url || "/", `http://127.0.0.1:${targetPort}`);
    const pathWithQuery = `${parsed.pathname}${parsed.search}`;
    const extraHeaders = resolveEgressHeaders(parsed.pathname);

    const forward = () => {
      stats.forwarded += 1;
      const upstreamReq = http.request(
        {
          hostname: "127.0.0.1",
          port: targetPort,
          method: clientReq.method,
          path: pathWithQuery,
          headers: {
            ...clientReq.headers,
            host: `127.0.0.1:${targetPort}`,
            ...extraHeaders,
          },
        },
        (upstreamRes) => {
          clientRes.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
          upstreamRes.pipe(clientRes);
        }
      );
      upstreamReq.on("error", (err) => {
        if (!clientRes.headersSent) {
          clientRes.writeHead(502, { "Content-Type": "application/json" });
          clientRes.end(JSON.stringify({ error: `proxy_upstream_error: ${err.message}` }));
        }
      });
      clientReq.pipe(upstreamReq);
    };

    const delay = profile.proxyMode === "degraded" ? Math.max(0, profile.latencyMs || 0) : 0;
    if (delay > 0) setTimeout(forward, delay);
    else forward();
  });

  // Support HTTP CONNECT tunneling as well (for real system proxy / WKWebView / Chrome tests)
  server.on("connect", (req, clientSocket, head) => {
    if (profile.proxyMode === "dead") {
      stats.dropped += 1;
      clientSocket.destroy();
      return;
    }
    stats.connectTunnels += 1;
    const upstream = net.connect(targetPort, "127.0.0.1", () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head?.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => upstream.destroy());
  });

  await new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const { port } = server.address();
  return {
    server,
    port,
    url: `http://127.0.0.1:${port}`,
    stats,
    setProfile(nextProfile) {
      profile = { ...nextProfile };
      droppedOnce = false;
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
