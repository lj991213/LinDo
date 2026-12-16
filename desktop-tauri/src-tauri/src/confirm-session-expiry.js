(async function confirmSessionExpiry(inspectForumDocument, visiblePage = false) {
    const evidence = {status: null, authenticated: false, username: null, userId: null, sessionGuest: false, pageGuest: null};
    if (location.origin !== 'https://linux.do') return evidence;
    const get = (path, accept) => fetch(path, {
        credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: {Accept: accept, 'Discourse-Background': 'true'}, signal: AbortSignal.timeout(8000)
    });
    // Return only scheduling evidence from the failing leg. Never expose the
    // homepage, request headers, or session payload to diagnostics.
    const observe = async (response, stage) => {
        const h = response.headers;
        const challenge = h.get('cf-mitigated');
        if (response.status !== 429 && !challenge && ![403, 503].includes(response.status)) return;
        const fault = evidence.fault = {
            stage, status: response.status, challenge, contentType: h.get('content-type'),
            retryAfter: h.get('retry-after'),
            rateLimitReset: h.get('x-ratelimit-reset') || h.get('ratelimit-reset') || h.get('x-rate-limit-reset')
        };
        if (!challenge && response.clone) {
            const raw = (await response.clone().text()).slice(0, 4096);
            if (/text\/html/i.test(fault.contentType || '')) {
                fault.htmlChallenge = /cf-chl-|challenge-platform|just a moment|cf-browser-verification/i.test(raw);
            } else if (response.status === 429) {
                try {
                    const obj = JSON.parse(raw);
                    const wait = obj.extras?.wait_seconds ?? obj.wait_seconds;
                    if (Number.isFinite(Number(wait)) && Number(wait) > 0)
                        fault.body = JSON.stringify({extras:{wait_seconds:Number(wait)}});
                } catch (_) {}
            }
        }
    };
    try {
        const me = await get('/session/current.json', 'application/json');
        evidence.status = me.status;
        await observe(me, 'session');
        if (me.redirected || me.headers.get('cf-mitigated')) return evidence;
        const rawText = (await me.text()).trim();
        const ct = (me.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (me.status === 404 && rawText === '' && (!ct || ct === 'text/plain' || ct === 'application/json')) {
            // Discourse SessionController.current returns an empty HTTP 404 body for guests.
            evidence.sessionGuest = true;
        } else if (ct === 'application/json' && rawText.startsWith('{')) {
            const body = JSON.parse(rawText);
            if (me.status === 200 && body.current_user && typeof body.current_user.username === 'string' && body.current_user.username.trim()) {
                evidence.authenticated = true;
                evidence.username = body.current_user.username.trim();
                evidence.userId = typeof body.current_user.id === 'number' ? body.current_user.id : null;
            }
            evidence.sessionGuest = (me.status === 200 && body.current_user === null) ||
                ((me.status === 401 || me.status === 403) && body.error_type === 'not_logged_in');
        }
        if (!evidence.sessionGuest) return evidence;
        if (visiblePage) {
            // Inspect the live document after the request, in case the signed-in UI appeared in the meantime.
            evidence.pageGuest = inspectForumDocument(document).guest === true;
        } else {
            const home = await get('/', 'text/html');
            await observe(home, 'home');
            if (home.status !== 200 || home.redirected || home.headers.get('cf-mitigated') ||
                !(home.headers.get('content-type') || '').includes('text/html')) return evidence;
            const doc = new DOMParser().parseFromString(await home.text(), 'text/html');
            evidence.pageGuest = inspectForumDocument(doc).guest === true;
        }
    } catch (_) {
        // A failed request or an incomplete document supplies no further evidence.
    }
    return evidence;
})
