#import "../../desktop-tauri/src-tauri/native/macos_webkit_bridge.m"

// Stubbed for loopback harness (no real ECH gateway needed here).
int lindo_ech_verify_leaf_der(const uint8_t *bytes, size_t length, const char *host) { return 0; }

static void requireCheck(BOOL ok, NSString *message) {
    if (!ok) {
        fprintf(stderr, "FAIL: %s\n", message.UTF8String);
        exit(1);
    }
}

@interface LindoChaosTurnstileDelegate : NSObject <WKNavigationDelegate>
@property (nonatomic, strong) LindoBridgeHost *host;
@property (nonatomic, assign) NSInteger allowedSubframes;
@property (nonatomic, assign) NSInteger blockedCleartextSubframes;
@property (nonatomic, assign) NSInteger unexpectedBlockedSubframes;
@property (nonatomic, assign) BOOL sawAllowedSrcdoc;
@property (nonatomic, assign) BOOL sawAllowedBlankHash;
@property (nonatomic, assign) BOOL sawAllowedDataUrl;
@property (nonatomic, strong) NSMutableArray<NSString *> *decisionLog;
@property (nonatomic, assign) BOOL mainFrameLoaded;
@end

@implementation LindoChaosTurnstileDelegate
- (instancetype)init {
    self = [super init];
    if (self) {
        _decisionLog = [NSMutableArray array];
        _host = [LindoBridgeHost new];
        _host.loginModeState = YES;
    }
    return self;
}

- (void)webView:(WKWebView *)webView
    decidePolicyForNavigationAction:(WKNavigationAction *)action
                    decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    NSURL *url = action.request.URL;
    if (action.targetFrame && !action.targetFrame.isMainFrame) {
        // Forward the real WKNavigationAction to the production login delegate.
        NSString *abs = url.absoluteString.lowercaseString ?: @"";
        __block WKNavigationActionPolicy policy = WKNavigationActionPolicyCancel;
        __block NSUInteger decisions = 0;
        [self.host webView:webView decidePolicyForNavigationAction:action decisionHandler:^(WKNavigationActionPolicy value) {
            decisions++;
            policy = value;
        }];
        requireCheck(decisions == 1, @"Expected one synchronous login subframe decision");
        BOOL allowed = policy == WKNavigationActionPolicyAllow;
        [self.decisionLog addObject:[NSString stringWithFormat:@"%@:%@", allowed ? @"ALLOW" : @"CANCEL", abs]];
        if (allowed) {
            self.allowedSubframes += 1;
            if ([abs hasPrefix:@"about:srcdoc"]) self.sawAllowedSrcdoc = YES;
            if ([abs hasPrefix:@"about:blank#turnstile"] || [abs hasPrefix:@"about:blank%23turnstile"]) {
                self.sawAllowedBlankHash = YES;
            }
            if ([abs hasPrefix:@"data:"]) self.sawAllowedDataUrl = YES;
            decisionHandler(WKNavigationActionPolicyAllow);
        } else {
            if ([url.scheme.lowercaseString isEqualToString:@"http"]) {
                self.blockedCleartextSubframes += 1;
            } else {
                self.unexpectedBlockedSubframes += 1;
            }
            decisionHandler(WKNavigationActionPolicyCancel);
        }
        return;
    }
    // Main frame: allow only the loopback chaos fixture URL.
    BOOL isLoopback = [url.absoluteString hasPrefix:@"http://127.0.0.1:"];
    decisionHandler(isLoopback ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    self.mainFrameLoaded = YES;
}
@end

static void spinUntil(BOOL (^predicate)(void), NSTimeInterval timeoutSec, NSString *timeoutMsg) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:timeoutSec];
    while (!predicate() && deadline.timeIntervalSinceNow > 0) {
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    }
    requireCheck(predicate(), timeoutMsg);
}

static id evalJs(WKWebView *view, NSString *js) {
    __block BOOL done = NO;
    __block id out = nil;
    __block NSError *evalErr = nil;
    [view evaluateJavaScript:js completionHandler:^(id val, NSError *err) {
        out = val;
        evalErr = err;
        done = YES;
    }];
    spinUntil(^BOOL { return done; }, 10.0, @"evaluateJavaScript timed out");
    requireCheck(evalErr == nil, evalErr.localizedDescription ?: @"JS evaluation failed");
    return out;
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        requireCheck(argc == 2, @"Usage: wkwebview-turnstile-harness <http://127.0.0.1:PORT/__turnstile_subframes__>");
        requireCheck(lindo_macos_test_subframe_navigation_policy() == 0,
                     @"lindo_macos_test_subframe_navigation_policy failed");

        [NSApplication sharedApplication];
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
        WKWebView *web = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 800, 600) configuration:config];
        LindoChaosTurnstileDelegate *delegate = [LindoChaosTurnstileDelegate new];
        web.navigationDelegate = delegate;

        NSString *urlStr = @(argv[1]);
        requireCheck([urlStr hasPrefix:@"http://127.0.0.1:"], @"Expected loopback fixture URL");
        [web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:urlStr]]];
        spinUntil(^BOOL { return delegate.mainFrameLoaded; }, 15.0, @"Main fixture frame did not finish loading");

        __block NSDictionary *results = nil;
        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:12.0];
        BOOL allOk = NO;
        while (!allOk && deadline.timeIntervalSinceNow > 0) {
            [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
            id val = evalJs(web, @"window.__turnstileResults || {}");
            if ([val isKindOfClass:NSDictionary.class]) {
                results = (NSDictionary *)val;
                allOk = [results[@"srcdoc"] boolValue] &&
                        [results[@"blankHash"] boolValue] &&
                        [results[@"dataUrl"] boolValue] &&
                        delegate.sawAllowedSrcdoc &&
                        delegate.sawAllowedBlankHash &&
                        delegate.sawAllowedDataUrl &&
                        delegate.blockedCleartextSubframes >= 1;
            }
        }
        requireCheck(delegate.unexpectedBlockedSubframes == 0,
                     [NSString stringWithFormat:@"Unexpected non-http subframe blocked: decisions=%@", delegate.decisionLog]);
        requireCheck(allOk,
                     [NSString stringWithFormat:@"Turnstile subframes check failed: results=%@ allowed=%ld blockedCleartext=%ld decisions=%@",
                      results, (long)delegate.allowedSubframes, (long)delegate.blockedCleartextSubframes, delegate.decisionLog]);

        requireCheck(delegate.host.subframeAllowed == delegate.allowedSubframes &&
                     delegate.host.subframeBlocked == delegate.blockedCleartextSubframes,
                     @"Diagnostic counters must match real subframe decisions");
        requireCheck([results[@"cleartextBlocked"] boolValue], @"Cleartext http:// subframe unexpectedly executed");
        printf("PASS wkwebview-turnstile-harness allowedSubframes=%ld blockedCleartext=%ld unexpectedBlocked=0 srcdoc=1 blankHash=1 dataUrl=1 policyUnit=0\n",
               (long)delegate.allowedSubframes,
               (long)delegate.blockedCleartextSubframes);
        return 0;
    }
}
