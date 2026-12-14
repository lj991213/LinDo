(async function confirmSessionExpiry(inspectForumDocument, visiblePage = false) {
    const evidence = {status: null, authenticated: false, username: null, userId: null, sessionGuest: false, pageGuest: null};
    if (location.origin !== 'https://linux.do') return evidence;
    const get = (path, accept) => fetch(path, {
        credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: {Accept: accept, 'Discourse-Background': 'true'}, signal: AbortSignal.timeout(8000)
    });
    try {
        const me = await get('/session/current.json', 'application/json');
        evidence.status = me.status;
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
