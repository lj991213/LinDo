#import "../../desktop-tauri/src-tauri/native/macos_webkit_bridge.m"

// The test only navigates to its loopback HTTP fixture.
int lindo_ech_verify_leaf_der(const uint8_t *bytes, size_t length, const char *host) { return 0; }

static void require(BOOL ok, NSString *message) {
    if (!ok) { NSLog(@"%@", message); exit(1); }
}

static void waitFor(BOOL (^ready)(void)) {
    NSDate *end = [NSDate dateWithTimeIntervalSinceNow:15];
    while (!ready() && end.timeIntervalSinceNow > 0) {
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    }
    require(ready(), @"WebKit timed out");
}

static void requireLoginPageIsInteractive(LindoBridgeHost *host) {
    NSRect body = host.webClipView.frame;
    NSView *hit = [host.panelRoot hitTest:NSMakePoint(NSMidX(body), NSMidY(body))];
    require(host.maskView.hidden && host.web.alphaValue == 1.0 &&
            (hit == host.web || [hit isDescendantOf:host.web]),
            @"Login page is covered by the verification mask");
}

static void checkLoginPanelMask(LindoBridgeHost *host) {
    // A background navigation can finish before either login flow opens the shared panel.
    [host setVerifyMask:YES dark:YES message:@"正在确认验证结果…"];
    [host show:YES loginMode:YES];
    requireLoginPageIsInteractive(host);
    [host hide];

    [host show:NO loginMode:NO];
    [host setVerifyMask:YES dark:NO message:@"正在确认验证结果…"];
    require(!host.maskView.hidden, @"Verification panel should display its own mask");
    [host show:NO loginMode:YES];
    requireLoginPageIsInteractive(host);
    [host setVerifyMask:YES dark:NO message:@"正在确认验证结果…"];
    requireLoginPageIsInteractive(host);
    [host hide];
}

static id evaluate(WKWebView *view, NSString *js, NSDictionary *args) {
    __block BOOL done = NO;
    __block id result;
    [view callAsyncJavaScript:js arguments:args inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld
        completionHandler:^(id value, NSError *error) {
            require(!error, error.localizedDescription);
            result = value;
            done = YES;
        }];
    waitFor(^BOOL{ return done; });
    return result;
}

static BOOL resetFinished;
static void afterBrowserReset(long long request, const char *json) {
    require(strstr(json, "\"error\"") == NULL, @"Account browser reset failed");
    resetFinished = YES;
}

static void checkAccountBrowserReset(LindoBridgeHost *host) {
    gHost = host;
    WKHTTPCookieStore *store = host.web.configuration.websiteDataStore.httpCookieStore;
    for (NSString *domain in @[@"connect.linux.do", @"linux.do"]) {
        NSHTTPCookie *cookie = [NSHTTPCookie cookieWithProperties:@{
            NSHTTPCookieName: @"fixture_scope", NSHTTPCookieValue: @"old",
            NSHTTPCookieDomain: domain, NSHTTPCookiePath: @"/settings"
        }];
        __block BOOL saved = NO;
        [store setCookie:cookie completionHandler:^{ saved = YES; }];
        waitFor(^BOOL{ return saved; });
    }
    // Only exercise window teardown here. The production browser correctly rejects
    // loopback HTTP and would open a modal error before the reset could run.
    gBrowser = [[LindoBrowseHost alloc] initWithDataStore:host.web.configuration.websiteDataStore];
    [gBrowser presentPage];
    NSWindow *oldWindow = gBrowser.window;
    waitFor(^BOOL{ return oldWindow.isVisible; });
    lindo_bridge_command(1, "{\"method\":\"resetAccountBrowser\"}", afterBrowserReset);
    waitFor(^BOOL{ return resetFinished; });
    require(gBrowser == nil && !oldWindow.isVisible, @"Previous account page survived a switch");
    __block NSArray *remaining;
    [store getAllCookies:^(NSArray<NSHTTPCookie *> *cookies) {
        NSPredicate *match = [NSPredicate predicateWithFormat:@"name == %@", @"fixture_scope"];
        remaining = [[cookies filteredArrayUsingPredicate:match] valueForKey:@"domain"];
    }];
    waitFor(^BOOL{ return remaining != nil; });
    require(remaining.count == 1 && [[remaining.firstObject stringByTrimmingCharactersInSet:
        [NSCharacterSet characterSetWithCharactersInString:@"."]] isEqual:@"linux.do"],
        @"Only the Connect domain should be cleared");
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        require(argc == 4, @"Expected loopback URL, request script and verification probe");
        [NSApplication sharedApplication];
        LindoBridgeHost *host = [LindoBridgeHost new];
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
        host.web = [[WKWebView alloc] initWithFrame:NSMakeRect(0,0,800,600) configuration:config];
        NSString *origin = @(argv[1]);
        require([origin hasPrefix:@"http://127.0.0.1:"], @"Expected loopback URL");
        [host.web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:origin]]];
        waitFor(^BOOL{ return !host.web.loading && host.web.URL != nil; });
        checkLoginPanelMask(host);
        NSString *post = [NSString stringWithContentsOfFile:@(argv[2]) encoding:NSUTF8StringEncoding error:nil];
        NSDictionary *(^send)(NSString *) = ^NSDictionary *(NSString *raw) {
            return evaluate(host.web, post, @{@"raw":raw});
        };
        require([send(@"draft")[@"status"] integerValue] == 403, @"Expected a rejected draft");
        host.showingForumConnection = YES;
        [host show:NO loginMode:YES];
        require(host.panel.isVisible && host.web.window == host.panel, @"Site panel did not attach to its WebView");
        evaluate(host.web, @"document.getElementById('finish').click(); return true", @{});
        waitFor(^BOOL{ return !host.web.loading && [host.web.URL.path isEqualToString:@"/confirmed"]; });
        NSString *probe = [NSString stringWithContentsOfFile:@(argv[3]) encoding:NSUTF8StringEncoding error:nil];
        // Simulate a visible prompt followed by the empty widget host that survives on a forum page.
        evaluate(host.web, @"document.querySelector('.cf-turnstile').innerHTML = '<button>Confirm</button>'; return true", @{});
        require([evaluate(host.web, probe, @{})[@"challenge"] boolValue], @"Visible interaction must keep the panel open");
        evaluate(host.web, @"document.querySelector('.cf-turnstile').replaceChildren(); return true", @{});
        NSDictionary *finished = evaluate(host.web, probe, @{});
        require([finished[@"forum"] boolValue] && ![finished[@"challenge"] boolValue],
                @"Rendered forum with an empty widget host should close the panel");
        evaluate(host.web, @"sessionStorage.fixture = 'same tab'; return true", @{});
        [host hide];
        require(!host.panel.isVisible && host.web.window == nil, @"Site panel still visible");
        require([evaluate(host.web, @"return sessionStorage.fixture", @{}) isEqual:@"same tab"], @"Tab changed");
        require([send(@"draft")[@"status"] integerValue] == 200, @"Manual resend failed");
        require([send(@"next")[@"status"] integerValue] == 200, @"Next reply failed");
        checkAccountBrowserReset(host);
    }
    return 0;
}
