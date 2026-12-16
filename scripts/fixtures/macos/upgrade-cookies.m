// Exercise the private bridge helpers without initializing LinDo or its default cookie store.
#import "../../../desktop-tauri/src-tauri/native/macos_webkit_bridge.m"

int lindo_ech_verify_leaf_der(const uint8_t *bytes, size_t len, const char *host) { return 0; }

static void checkCookies(WKHTTPCookieStore *store, BOOL seeded, BOOL switched) {
    [store getAllCookies:^(NSArray<NSHTTPCookie *> *cookies) {
        NSMutableSet *expected = [NSMutableSet setWithArray:@[@"token", @"session", @"runtime", @"bot", @"other"]];
        if (!switched) [expected addObjectsFromArray:@[@"connect", @"connectSession"]];
        if (seeded) [expected addObjectsFromArray:@[@"oldHost", @"oldDomain", @"oldPath"]];
        NSSet *values = [NSSet setWithArray:[cookies valueForKey:@"value"]];
        if (cookies.count != expected.count || ![values isEqualToSet:expected]) {
            NSLog(@"Cookie mismatch: expected %lu, found %lu", expected.count, cookies.count);
            exit(1);
        }
        // Let WebKit persist changes before terminating this process.
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            [NSApp terminate:nil];
        });
    }];
}

static void seed(WKHTTPCookieStore *store) {
    NSDictionary *fixtures = @{
        @"https://linux.do/": @[@"_t=token; HttpOnly", @"_forum_session=session; HttpOnly", @"_rt=runtime",
                                @"__cf_bm=bot; Domain=.linux.do", @"cf_clearance=oldHost; HttpOnly",
                                @"cf_clearance=oldDomain; Domain=.linux.do; HttpOnly"],
        @"https://linux.do/challenge": @[@"cf_clearance=oldPath; HttpOnly"],
        @"https://connect.linux.do/": @[@"cf_clearance=connect", @"_session=connectSession; HttpOnly"],
        @"https://example.org/": @[@"cf_clearance=other"]
    };
    dispatch_group_t group = dispatch_group_create();
    for (NSString *origin in fixtures) {
        for (NSString *pair in fixtures[origin]) {
            NSURL *url = [NSURL URLWithString:origin];
            NSString *header = [pair stringByAppendingFormat:@"; Path=%@; Secure; Max-Age=600", url.path];
            NSArray *cookies = [NSHTTPCookie cookiesWithResponseHeaderFields:@{@"Set-Cookie":header} forURL:url];
            if (cookies.count != 1) exit(2);
            dispatch_group_enter(group);
            [store setCookie:cookies.firstObject completionHandler:^{ dispatch_group_leave(group); }];
        }
    }
    dispatch_group_notify(group, dispatch_get_main_queue(), ^{ checkCookies(store, YES, NO); });
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 3) return 3;
        if (@available(macOS 14.0, *)) {
            NSUUID *identifier = [[NSUUID alloc] initWithUUIDString:@(argv[1])];
            if (!identifier) return 4;
            NSString *phase = @(argv[2]);
            [NSApplication sharedApplication];
            [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
            // Initialize WebKit's main run loop even in the cleanup-only process.
            (void)[WKWebViewConfiguration new];
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 20 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ exit(5); });
            if ([phase isEqualToString:@"dispose"]) {
                [WKWebsiteDataStore removeDataStoreForIdentifier:identifier completionHandler:^(NSError *error) {
                    exit(error ? 6 : 0);
                }];
            } else {
                WKWebsiteDataStore *data = [WKWebsiteDataStore dataStoreForIdentifier:identifier];
                WKHTTPCookieStore *store = data.httpCookieStore;
                NSLog(@"Running isolated cookie test (%@)", phase);
                const char *build = lindo_network_build_id();
                if (!build || strcmp(build, "1.1.65|1165.20261216.1230") != 0) return 9;
                if ([phase isEqualToString:@"seed"]) {
                    prepareBridgeCookieStore(data, ^{ seed(store); });
                } else if ([phase isEqualToString:@"upgrade"]) {
                    clearForumClearance(data, ^{ checkCookies(store, NO, NO); });
                } else if ([phase isEqualToString:@"restart"]) {
                    prepareBridgeCookieStore(data, ^{ checkCookies(store, NO, NO); });
                } else if ([phase isEqualToString:@"account"]) {
                    // Cold process with no init: only ecosystem cookies should be removed.
                    clearAccountSubdomains(data, ^{ checkCookies(store, NO, YES); });
                } else exit(7);
            }
            [[NSRunLoop mainRunLoop] run];
        }
        return 8;
    }
}
