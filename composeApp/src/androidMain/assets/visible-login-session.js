(function(owner, inspectForumDocument, localOnly, settleLogin) {
    if (location.origin !== 'https://linux.do') return JSON.stringify({state:'idle'});
    var path = location.pathname || '';
    if (/^\/(login|user-api-key|session\/otp|session\/sso|auth)(\/|$)/.test(path))
        // Preserve the login state. Report a visible challenge marker without polling
        // the session endpoint, transferring the page URL or replaying an OTP.
        return JSON.stringify({state:'login', challengePage:inspectForumDocument(document, true, false, true).challenge === true});
    var page = inspectForumDocument(document);
    if (page.challenge) return JSON.stringify({state:'challenge'});
    if (document.readyState === 'loading') return JSON.stringify({state:'idle'});
    var csrf = page.csrf;
    function valid(u) { return u && Number(u.id) > 0 && typeof u.username === 'string' && u.username.trim() && u.username !== 'linuxdo_user'; }
    function splashVisible() {
        var splash = document.getElementById('d-splash');
        if (!splash) return false;
        try {
            var sc = getComputedStyle(splash);
            return sc.display !== 'none' && sc.visibility !== 'hidden' && sc.opacity !== '0';
        } catch (_) { return false; }
    }
    function ready(u) {
        // On Android, returning ready destroys this WebView. Let the forum finish its
        // initial post-login bootstrap and commit rotated `_rt` / `_t` cookies first.
        var splash = splashVisible();
        if (settleLogin && (document.readyState !== 'complete' || splash)) {
            var seen = window.__lindoLoginHandoff;
            if (!seen || seen.owner !== owner || seen.id !== u.id || seen.username !== u.username) {
                seen = {owner:owner, id:u.id, username:u.username, since:Date.now()};
                window.__lindoLoginHandoff = seen;
            }
            // Allow up to 5.5s while Discourse #d-splash bootstrap is active; cap lone stuck subresources at 2s.
            if (Date.now() - seen.since < (splash ? 5500 : 2000)) return JSON.stringify({state:'settling'});
        }
        return JSON.stringify({state:'ready', user:u, csrf:csrf});
    }
    if (valid(page.current_user)) return ready(page.current_user);
    if (document.querySelector('form#login-form, .login-modal form, input[autocomplete="one-time-code"]'))
        return JSON.stringify({state:'login'});
    try {
        var container = window.Discourse && window.Discourse.__container__;
        var user = container && container.lookup('service:current-user');
        if (!user && window.Discourse && window.Discourse.User) user = window.Discourse.User.current();
        if (valid(user)) return ready({id:user.id, username:user.username, name:user.name,
            avatar_template:user.avatar_template, animated_avatar:user.animated_avatar, title:user.title, trust_level:user.trust_level,
            can_use_templates:user.can_use_templates, admin:user.admin, moderator:user.moderator});
    } catch (_) {}
    // The WebView may report several history and load events for one redirect.
    // These reads must neither issue requests nor invalidate a pending lookup.
    if (localOnly === true) return JSON.stringify({state:'idle'});
    var probe = window.__lindoLoginSessionProbe;
    if (!probe || probe.owner !== owner) {
        probe = {owner:owner, state:'idle', attempts:0, nextAt:0};
        window.__lindoLoginSessionProbe = probe;
    }
    if (valid(probe.user)) return ready(probe.user);
    if (probe.state === 'denied' || probe.state === 'guest' || probe.state === 'lookupChallenge' || probe.state === 'error') return JSON.stringify(probe);
    // A signed-in forum can bootstrap from JSON without a CSRF meta tag. This lookup is a GET.
    if (document.querySelector('.page-not-found, .page-error') ||
        (!csrf && !document.querySelector('#data-preloaded, [data-discourse-setup]')))
        return JSON.stringify({state:'idle'});
    // Give Discourse's initial #d-splash boot screen a short grace window before concluding guest
    // (common right after passing multi-round Cloudflare Turnstile on Linux WebKitGTK).
    if (splashVisible() && probe.attempts === 0) {
        if (!probe.splashSince) probe.splashSince = Date.now();
        if (Date.now() - probe.splashSince < 2500) {
            return JSON.stringify({state:'idle'});
        }
    }
    if (!probe.inFlight && Date.now() >= probe.nextAt && probe.attempts < 2) {
        probe.inFlight = true;
        probe.state = 'waiting';
        probe.attempts++;
        var controller = new AbortController();
        var timeout = setTimeout(function() { controller.abort(); }, 10000);
        fetch('/session/current.json', {credentials:'include', cache:'no-store', signal:controller.signal,
            headers:{'Accept':'application/json','X-Requested-With':'XMLHttpRequest'}})
        .then(async function(response) {
            if (response.headers.get('cf-mitigated') === 'challenge') { probe.state='lookupChallenge'; return; }
            if (response.status === 403) { probe.state='denied'; return; }
            if (response.status === 429) {
                var retry = (response.headers.get('Retry-After') || '').trim();
                var reset = (response.headers.get('X-RateLimit-Reset') || response.headers.get('RateLimit-Reset') ||
                    response.headers.get('X-Rate-Limit-Reset') || '').trim();
                var nowSec = Math.floor(Date.now()/1000);
                var seconds = /^\d+$/.test(retry) ? Number(retry) :
                    (/[a-z]/i.test(retry) ? Math.floor(Date.parse(retry)/1000)-nowSec : 0);
                var source = 'retry-after';
                if (!(seconds > 0) && /^\d+$/.test(reset)) {
                    seconds = Number(reset);
                    if (seconds > 1000000000) seconds -= nowSec;
                    source = 'rate-limit-reset';
                }
                if (!(seconds > 0) && typeof response.json === 'function') {
                    try {
                        var data = await response.json();
                        var extras = data && (data.extras || data);
                        for (var key of ['wait_seconds','time_left']) {
                            var value = extras && extras[key];
                            if (typeof value !== 'number' && typeof value !== 'string') continue;
                            var hint = Number(value);
                            if (isFinite(hint) && hint > 0) {
                                seconds = Math.ceil(hint);
                                source = 'body';
                                break;
                            }
                        }
                    } catch (_) {}
                }
                if (!(seconds > 0)) { seconds = 2; source = 'local'; }
                var wait = Math.min(seconds,604800)*1000;
                probe.waitSource=source; probe.waitMs=wait; probe.rateLimitAttempt=probe.attempts;
                probe.nextAt=Date.now()+wait;
                probe.state=probe.attempts < 2 && wait <= 10000 ? 'waiting' : 'error';
                return;
            }
            if (response.status === 401 || response.status === 404) { probe.state='guest'; return; }
            if (!response.ok) throw new Error('session HTTP failure');
            var data=await response.json();
            if (valid(data.current_user)) { probe.user=data.current_user; probe.state='ready'; }
            else probe.state='guest';
        }).catch(function() {
            probe.nextAt=Date.now()+2000;
            probe.state=probe.attempts < 2 ? 'waiting' : 'error';
        }).finally(function() { clearTimeout(timeout); probe.inFlight=false; });
    }
    return JSON.stringify(probe);
})
