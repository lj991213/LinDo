// Evaluated in the isolated test browser. Return only counts, status and one
// numeric topic ID to the runner. Do not copy session or message data into logs.
export async function probeSite(origin, step, topicId) {
  if (location.origin !== origin) return { status: "BLOCKED", summary: "Unexpected page origin" };
  const paths = {
    session: "/session/current.json",
    latest: "/latest.json?no_definitions=true",
    topic: `/t/${topicId}.json?track_visit=false`,
    refresh: `/t/${topicId}.json?track_visit=false`,
    chat: "/chat/api/me/channels",
  };
  const response = await fetch(paths[step], {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: { Accept: "application/json", "Discourse-Background": "true" },
  });
  const result = (status, detail, nextTopic) => ({
    status, summary: `HTTP ${response.status}, ${detail}`, nextTopic,
  });
  if (response.headers.get("cf-mitigated")?.trim().toLowerCase() === "challenge") {
    return result("BLOCKED", "cf-mitigated=challenge");
  }
  if (response.status === 429) return result("BLOCKED", "rate limited, no retry");
  if (response.status === 401) return result("BLOCKED", "login required");
  if (response.status !== 200) return result("FAIL", "unexpected status");
  if (!/^application\/json\b/i.test(response.headers.get("content-type") || "")) {
    return result("FAIL", "expected JSON, challenge not confirmed");
  }
  const data = await response.json().catch(() => null);
  if (!data || typeof data !== "object" || Array.isArray(data) || data.errors?.length) {
    return result("FAIL", "invalid JSON or API error");
  }
  if (step === "session") {
    const user = data.current_user;
    return Number.isSafeInteger(user?.id) && user.id > 0 && typeof user.username === "string" && user.username.trim()
      ? result("PASS", "authenticated session")
      : result("BLOCKED", "missing current user");
  }
  if (step === "latest") {
    const topics = data.topic_list?.topics;
    const first = Array.isArray(topics) && topics.find(t =>
      Number.isSafeInteger(t?.id) && t.id > 0 && !t.pinned && t.visible !== false &&
      (!t.archetype || t.archetype === "regular")
    );
    return first ? result("PASS", `topics=${topics.length}`, first.id) : result("FAIL", "no ordinary topics");
  }
  if (step === "chat") {
    // Match the shape required by parseDirectChatSnapshot, including
    // unread state. A successful HTTP response can still break the chat UI.
    const channels = data.direct_message_channels;
    const tracking = data.tracking?.channel_tracking;
    if (!Array.isArray(channels) || !tracking || typeof tracking !== "object" || Array.isArray(tracking)) {
      return result("FAIL", "missing channels or tracking");
    }
    const valid = channels.every(c => {
      if (!Number.isSafeInteger(c?.id) || c.id < 1) return false;
      const count = tracking[c.id]?.unread_count;
      return c.current_user_membership?.muted || (Number.isSafeInteger(count) && count >= 0);
    });
    return valid ? result("PASS", `direct channels=${channels.length}`)
      : result("FAIL", "invalid channel or unread state");
  }
  const posts = data.post_stream?.posts;
  const hasPost = Array.isArray(posts) && posts.some(p => typeof p?.cooked === "string" && p.cooked.trim());
  return data.id === topicId && hasPost ? result("PASS", `matching topic, posts=${posts.length}`)
    : result("FAIL", "wrong topic or missing posts");
}

export async function checkLiveSession(cdp, origin, pause = () => new Promise(resolve => setTimeout(resolve, 2500))) {
  const checks = [];
  let topic;
  for (const [step, label] of [
    ["session", "已登录用户"], ["latest", "首页话题列表"], ["topic", "首篇普通话题正文"],
    ["refresh", "强制重新读取同一话题"], ["chat", "聊天频道列表"],
  ]) {
    if (checks.length) await pause();
    const start = Date.now();
    const args = [origin, step, topic];
    const reply = await cdp.eval(`(${probeSite.toString()})(...${JSON.stringify(args)})`)
      .catch(() => ({ status: "FAIL", summary: "Network, timeout or navigation error" }));
    const { status, summary, nextTopic } = reply;
    checks.push({ id: `live-${step}`, label, status, durationMs: Date.now() - start, summary });
    if (status !== "PASS") break;
    if (step === "latest") topic = nextTopic;
  }
  return checks;
}

// Listen before navigating so a blocked document never causes another request.
export async function openLivePage(cdp, origin) {
  const documents = new Map();
  const start = Date.now();
  const off = cdp.on("Network.responseReceived", ({ type, loaderId, response }) => {
    if (type !== "Document") return;
    const challenge = Object.entries(response.headers).some(([k, v]) =>
      k.toLowerCase() === "cf-mitigated" && String(v).trim().toLowerCase() === "challenge");
    documents.set(loaderId, { status: response.status, challenge, origin: new URL(response.url).origin });
  });
  try {
    await cdp.send("Network.setCacheDisabled", {cacheDisabled: true});
    const { loaderId, errorText } = await cdp.send("Page.navigate", { url: origin + "/latest" });
    if (!loaderId) throw new Error("Missing navigation id");
    const doc = documents.get(loaderId);
    if (!doc) throw new Error("Missing document response");
    const failure = (status, summary) => ({
      id: "live-page", label: "站点页面", status, summary, durationMs: Date.now() - start,
    });
    if (doc.origin !== origin) return failure("BLOCKED", "Unexpected document origin");
    if (doc.challenge) return failure("BLOCKED", "cf-mitigated=challenge");
    if ([401, 403, 429].includes(doc.status)) return failure("BLOCKED", "HTTP " + doc.status + ", no retry");
    if (doc.status !== 200) return failure("FAIL", "Unexpected document status " + doc.status);
    if (errorText) return failure("FAIL", "Navigation failed");
    await cdp.waitFor(`location.origin === ${JSON.stringify(origin)} && document.readyState !== "loading"`,
      { timeoutMs: 15000, label: "site document" });
    return null;
  } finally {
    off();
  }
}
