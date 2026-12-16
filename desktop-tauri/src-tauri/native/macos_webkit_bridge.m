#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <Security/Security.h>
#import <Network/Network.h>
#import <CFNetwork/CFNetwork.h>
#import <SystemConfiguration/SystemConfiguration.h>
#import <objc/runtime.h>
#include <ifaddrs.h>
#include <arpa/inet.h>
#include <net/if.h>
#include <mach/mach.h>
#include <sys/resource.h>

__attribute__((visibility("default"))) int lindo_macos_process_memory(
    uint64_t *rss_bytes,
    uint64_t *peak_rss_bytes,
    uint64_t *footprint_bytes
) {
    if (rss_bytes) *rss_bytes = 0;
    if (peak_rss_bytes) *peak_rss_bytes = 0;
    if (footprint_bytes) *footprint_bytes = 0;

    mach_task_basic_info_data_t basic_info;
    mach_msg_type_number_t count = MACH_TASK_BASIC_INFO_COUNT;
    kern_return_t kr = task_info(mach_task_self(), MACH_TASK_BASIC_INFO, (task_info_t)&basic_info, &count);
    if (kr == KERN_SUCCESS) {
        if (rss_bytes) *rss_bytes = (uint64_t)basic_info.resident_size;
        if (peak_rss_bytes) *peak_rss_bytes = (uint64_t)basic_info.resident_size_max;
    }

    struct rusage ru;
    if (getrusage(RUSAGE_SELF, &ru) == 0 && ru.ru_maxrss > 0) {
        uint64_t ru_peak = (uint64_t)ru.ru_maxrss;
        if (peak_rss_bytes && ru_peak > *peak_rss_bytes) {
            *peak_rss_bytes = ru_peak;
        }
    }

    task_vm_info_data_t vm_info;
    mach_msg_type_number_t vm_count = TASK_VM_INFO_COUNT;
    if (task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&vm_info, &vm_count) == KERN_SUCCESS) {
        if (footprint_bytes) *footprint_bytes = (uint64_t)vm_info.phys_footprint;
    }

    return (kr == KERN_SUCCESS) ? 0 : -1;
}

__attribute__((visibility("default"))) int lindo_macos_process_cpu_ms(
    uint64_t *user_ms,
    uint64_t *sys_ms
) {
    if (user_ms) *user_ms = 0;
    if (sys_ms) *sys_ms = 0;
    struct rusage ru;
    if (getrusage(RUSAGE_SELF, &ru) != 0) return -1;
    if (user_ms) {
        *user_ms = (uint64_t)ru.ru_utime.tv_sec * 1000ULL + (uint64_t)(ru.ru_utime.tv_usec / 1000);
    }
    if (sys_ms) {
        *sys_ms = (uint64_t)ru.ru_stime.tv_sec * 1000ULL + (uint64_t)(ru.ru_stime.tv_usec / 1000);
    }
    return 0;
}

extern int lindo_ech_verify_leaf_der(const uint8_t *der_ptr, size_t der_len, const char *host_utf8);

static uint16_t gWebKitEchProxyPort;

static NSURLCredential *lindoLocalGatewayCredential(NSURLAuthenticationChallenge *challenge) {
    if (gWebKitEchProxyPort == 0 || challenge.previousFailureCount != 0 ||
        challenge.protectionSpace.isProxy || challenge.protectionSpace.port != 443) {
        return nil;
    }
    if (![challenge.protectionSpace.authenticationMethod isEqualToString:NSURLAuthenticationMethodServerTrust]) {
        return nil;
    }
    SecTrustRef trust = challenge.protectionSpace.serverTrust;
    NSString *host = challenge.protectionSpace.host ?: @"";
    if (!trust || !host.length) {
        return nil;
    }
    CFDataRef leafDer = NULL;
    if (@available(macOS 12.0, *)) {
        CFArrayRef chain = SecTrustCopyCertificateChain(trust);
        if (chain) {
            if (CFArrayGetCount(chain) > 0) {
                SecCertificateRef leaf = (SecCertificateRef)CFArrayGetValueAtIndex(chain, 0);
                if (leaf) {
                    leafDer = SecCertificateCopyData(leaf);
                }
            }
            CFRelease(chain);
        }
    }
    if (!leafDer) {
        #pragma clang diagnostic push
        #pragma clang diagnostic ignored "-Wdeprecated-declarations"
        if (SecTrustGetCertificateCount(trust) > 0) {
            SecCertificateRef leaf = SecTrustGetCertificateAtIndex(trust, 0);
            if (leaf) {
                leafDer = SecCertificateCopyData(leaf);
            }
        }
        #pragma clang diagnostic pop
    }
    BOOL verified = NO;
    if (leafDer) {
        const uint8_t *bytes = (const uint8_t *)CFDataGetBytePtr(leafDer);
        size_t len = (size_t)CFDataGetLength(leafDer);
        const char *hostUtf8 = host.UTF8String;
        if (bytes && len > 0 && hostUtf8) {
            verified = (lindo_ech_verify_leaf_der(bytes, len, hostUtf8) == 1);
        }
        CFRelease(leafDer);
    }
    return verified ? [NSURLCredential credentialForTrust:trust] : nil;
}

static void lindoHandleWebKitAuthChallenge(
    NSURLAuthenticationChallenge *challenge,
    void (^completionHandler)(NSURLSessionAuthChallengeDisposition, NSURLCredential *)
) {
    NSURLCredential *credential = lindoLocalGatewayCredential(challenge);
    completionHandler(credential ? NSURLSessionAuthChallengeUseCredential :
        NSURLSessionAuthChallengePerformDefaultHandling, credential);
}

@interface LindoMainTrustDelegate : NSObject <WKNavigationDelegate>
@property(nonatomic, strong) id<WKNavigationDelegate> downstream;
@end

@implementation LindoMainTrustDelegate
- (BOOL)respondsToSelector:(SEL)selector {
    return [super respondsToSelector:selector] || [self.downstream respondsToSelector:selector];
}
- (id)forwardingTargetForSelector:(SEL)selector {
    if ([self.downstream respondsToSelector:selector]) return self.downstream;
    return [super forwardingTargetForSelector:selector];
}
- (void)webView:(WKWebView *)webView didReceiveAuthenticationChallenge:(NSURLAuthenticationChallenge *)challenge
    completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))completionHandler {
    NSURLCredential *credential = lindoLocalGatewayCredential(challenge);
    if (credential) {
        completionHandler(NSURLSessionAuthChallengeUseCredential, credential);
    } else if ([self.downstream respondsToSelector:_cmd]) {
        [self.downstream webView:webView didReceiveAuthenticationChallenge:challenge completionHandler:completionHandler];
    } else {
        completionHandler(NSURLSessionAuthChallengePerformDefaultHandling, nil);
    }
}
@end

static char gMainTrustDelegateKey;
static char gProtectedRequestKey;
static char gHttpsRuleInstalledKey;

__attribute__((visibility("default"))) void lindo_macos_protect_main_webview(void *rawView) {
    WKWebView *view = (__bridge WKWebView *)rawView;
    if (!view || [view.navigationDelegate isKindOfClass:LindoMainTrustDelegate.class]) return;
    LindoMainTrustDelegate *delegate = [LindoMainTrustDelegate new];
    delegate.downstream = view.navigationDelegate;
    objc_setAssociatedObject(view, &gMainTrustDelegateKey, delegate, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    view.navigationDelegate = delegate;

    // The default macOS Window menu consumes ⌘W before WKWebView gets keydown.
    // Give only the main reader first refusal. Keep the normal single-tab close.
    __weak WKWebView *weakView = view;
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *event) {
        WKWebView *main = weakView;
        NSWindow *window = main.window;
        NSEventModifierFlags mods = event.modifierFlags & (NSEventModifierFlagCommand |
            NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagShift);
        NSString *key = event.charactersIgnoringModifiers.lowercaseString ?: @"";
        BOOL isCloseTabW = [key isEqualToString:@"w"] ||
            (event.keyCode == 13 && key.length == 1 && [key characterAtIndex:0] > 127);
        if (!window || !window.isKeyWindow || event.window != window || mods != NSEventModifierFlagCommand ||
            !isCloseTabW) return event;
        if (!event.isARepeat) {
            [main evaluateJavaScript:@"window.dispatchEvent(new Event('lindo:close-tab',{cancelable:true}))"
                   completionHandler:^(id unhandled, NSError *error) {
                if (!error && [unhandled isEqual:@YES] && window.isKeyWindow && main.window == window)
                    [window performClose:nil];
            }];
        }
        return nil;
    }];

    // Forward physical mouse Back side button (`otherMouseUp`, buttonNumber == 3)
    // to the main frontend so users who enabled `mouseSideButtonToggleFeed` get
    // reliable feed-pane collapse/expand even when WKWebView swallows DOM mouseup.
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskOtherMouseUp handler:^NSEvent *(NSEvent *event) {
        WKWebView *main = weakView;
        NSWindow *window = main.window;
        if (!window || !window.isKeyWindow || event.window != window || event.buttonNumber != 3) {
            return event;
        }
        [main evaluateJavaScript:@"window.dispatchEvent(new Event('lindo:mouse-side-back',{cancelable:true}))"
               completionHandler:nil];
        return event;
    }];
}

static BOOL lindoIsProtectedNavigation(NSURL *url) {
    return [url.scheme.lowercaseString isEqualToString:@"https"] ||
        [url.absoluteString isEqualToString:@"about:blank"];
}

// Subframes (such as Cloudflare Turnstile verification iframes) legitimately use
// about:srcdoc, about:blank, blob:https://, blob:null/ (opaque-origin sandboxed
// iframes created under an HTTPS parent), data:, and javascript: URLs while
// WKContentRuleList still blocks cleartext http:// resources. Block http://,
// blob:http://, file://, etc.
static BOOL lindoIsProtectedSubframeNavigation(NSURL *url) {
    if (!url) return NO;
    NSString *scheme = url.scheme.lowercaseString ?: @"";
    NSString *abs = url.absoluteString.lowercaseString ?: @"";
    if ([scheme isEqualToString:@"https"]) return YES;
    // macOS 15+ / newer WebKit percent-encodes `#` in `about:` URLs as `%23`
    // (e.g. `about:blank%23turnstile` / `about:srcdoc%23...`) in WKNavigationAction.
    if ([abs isEqualToString:@"about:blank"] ||
        [abs hasPrefix:@"about:blank#"] ||
        [abs hasPrefix:@"about:blank%23"] ||
        [abs hasPrefix:@"about:blank?"] ||
        [abs isEqualToString:@"about:srcdoc"] ||
        [abs hasPrefix:@"about:srcdoc#"] ||
        [abs hasPrefix:@"about:srcdoc%23"] ||
        [abs hasPrefix:@"about:srcdoc?"]) return YES;
    if ([scheme isEqualToString:@"blob"]) {
        return [abs hasPrefix:@"blob:https://"] || [abs hasPrefix:@"blob:null/"];
    }
    if ([scheme isEqualToString:@"data"] || [scheme isEqualToString:@"javascript"]) return YES;
    return NO;
}

__attribute__((visibility("default"))) int lindo_macos_test_subframe_navigation_policy(void) {
    @autoreleasepool {
        // Turnstile & secure iframe URLs must be allowed in subframes (including macOS 15+ `%23` fragment encoding)
        NSArray<NSString *> *allowSub = @[
            @"https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/f/ov2/av0/rch/1/0x4/auto/fbE/new/normal?lang=auto",
            @"about:blank",
            @"about:blank#turnstile",
            @"about:blank%23turnstile",
            @"about:blank?cf=1",
            @"about:srcdoc",
            @"about:srcdoc#turnstile",
            @"about:srcdoc%23turnstile",
            @"about:srcdoc?cf=1",
            @"blob:https://challenges.cloudflare.com/12345678-1234-1234-1234-1234567890ab",
            @"blob:null/12345678-1234-1234-1234-1234567890ab",
            @"data:text/html;charset=utf-8,<html></html>",
            @"javascript:false",
        ];
        for (NSString *s in allowSub) {
            if (!lindoIsProtectedSubframeNavigation([NSURL URLWithString:s])) return 1;
        }
        // Cleartext HTTP & local/external schemes must remain blocked even in subframes
        NSArray<NSString *> *blockSub = @[
            @"http://linux.do/",
            @"blob:http://evil.example/uuid",
            @"file:///etc/passwd",
            @"ftp://example.com/file",
            @"customscheme://launch",
            @"about:blankevil",
            @"about:srcdocevil",
        ];
        for (NSString *s in blockSub) {
            if (lindoIsProtectedSubframeNavigation([NSURL URLWithString:s])) return 2;
        }
        // Main-frame policy stays strictly https: or plain about:blank
        if (!lindoIsProtectedNavigation([NSURL URLWithString:@"https://linux.do/"])) return 3;
        if (!lindoIsProtectedNavigation([NSURL URLWithString:@"about:blank"])) return 4;
        if (lindoIsProtectedNavigation([NSURL URLWithString:@"about:srcdoc"])) return 5;
        if (lindoIsProtectedNavigation([NSURL URLWithString:@"blob:https://linux.do/abc"])) return 6;
        if (lindoIsProtectedNavigation([NSURL URLWithString:@"http://linux.do/"])) return 7;
        if (lindoIsProtectedNavigation([NSURL URLWithString:@"about:blank%23turnstile"])) return 8;
        if (lindoIsProtectedNavigation([NSURL URLWithString:@"about:blank#turnstile"])) return 9;
        return 0;
    }
}

static void lindoCancelProtectedRequest(WKWebView *view) {
    objc_setAssociatedObject(view, &gProtectedRequestKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

// App Transport Security exceptions are per domain. Install the HTTP resource
// block before admitting any remote document to a native browser view.
typedef void (^LindoHttpsRuleCallback)(WKContentRuleList *, NSError *);
static void lindoWithHttpsRule(LindoHttpsRuleCallback callback) {
    static WKContentRuleList *rule;
    static NSMutableArray<LindoHttpsRuleCallback> *waiters;
    if (rule) {
        callback(rule, nil);
        return;
    }
    if (waiters) {
        [waiters addObject:[callback copy]];
        return;
    }
    waiters = [NSMutableArray arrayWithObject:[callback copy]];
    NSData *json = [NSJSONSerialization dataWithJSONObject:@[
        @{@"trigger": @{@"url-filter": @"^[hH][tT][tT][pP]://"}, @"action": @{@"type": @"block"}}
    ] options:0 error:NULL];
    NSString *encoded = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
    [WKContentRuleListStore.defaultStore compileContentRuleListForIdentifier:@"lindo-https-only-v1"
        encodedContentRuleList:encoded completionHandler:^(WKContentRuleList *compiled, NSError *error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            rule = compiled;
            NSArray<LindoHttpsRuleCallback> *callbacks = waiters;
            waiters = nil;
            for (LindoHttpsRuleCallback waiting in callbacks) waiting(compiled, error);
        });
    }];
}

static void lindoLoadProtectedRequest(WKWebView *view, NSURLRequest *request,
    void (^completed)(WKNavigation *, NSError *)) {
    lindoCancelProtectedRequest(view);
    if (!lindoIsProtectedNavigation(request.URL)) {
        completed(nil, [NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorUnsupportedURL userInfo:nil]);
        return;
    }
    if ([request.URL.absoluteString isEqualToString:@"about:blank"] ||
        objc_getAssociatedObject(view, &gHttpsRuleInstalledKey)) {
        completed([view loadRequest:request], nil);
        return;
    }
    NSObject *token = [NSObject new];
    objc_setAssociatedObject(view, &gProtectedRequestKey, token, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    __weak WKWebView *weakView = view;
    lindoWithHttpsRule(^(WKContentRuleList *rule, NSError *error) {
        WKWebView *current = weakView;
        if (!current || objc_getAssociatedObject(current, &gProtectedRequestKey) != token) {
            completed(nil, [NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorCancelled userInfo:nil]);
            return;
        }
        lindoCancelProtectedRequest(current);
        if (!rule) {
            completed(nil, error ?: [NSError errorWithDomain:NSURLErrorDomain
                code:NSURLErrorAppTransportSecurityRequiresSecureConnection userInfo:nil]);
            return;
        }
        [current.configuration.userContentController addContentRuleList:rule];
        objc_setAssociatedObject(current, &gHttpsRuleInstalledKey, @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        completed([current loadRequest:request], nil);
    });
}

__attribute__((visibility("default"))) int lindo_macos_supports_wk_proxy(void) {
    if (@available(macOS 14.0, *)) {
        return 1;
    }
    return 0;
}

__attribute__((visibility("default"))) void lindo_macos_set_webkit_proxy(uint16_t port) {
    void (^applyBlock)(void) = ^{
        if (@available(macOS 14.0, *)) {
            WKWebsiteDataStore *store = WKWebsiteDataStore.defaultDataStore;
            if (!store) return;
            gWebKitEchProxyPort = 0;
            if (port > 0) {
                char portBuf[16];
                snprintf(portBuf, sizeof(portBuf), "%u", (unsigned int)port);
                nw_endpoint_t ep = nw_endpoint_create_host("127.0.0.1", portBuf);
                nw_proxy_config_t cfg = ep ? nw_proxy_config_create_http_connect(ep, NULL) : nil;
                if (cfg) {
                    nw_proxy_config_add_match_domain(cfg, "linux.do");
                    nw_proxy_config_add_match_domain(cfg, "ldstatic.com");
                    nw_proxy_config_add_match_domain(cfg, "idcflare.com");
                    nw_proxy_config_add_match_domain(cfg, "challenges.cloudflare.com");
                    nw_proxy_config_add_excluded_domain(cfg, "localhost");
                    store.proxyConfigurations = @[];
                    store.proxyConfigurations = @[cfg];
                    gWebKitEchProxyPort = port;
                }
            } else {
                store.proxyConfigurations = @[];
            }
        }
    };
    if ([NSThread isMainThread]) {
        applyBlock();
    } else {
        dispatch_async(dispatch_get_main_queue(), applyBlock);
    }
}

static uint64_t lindoFnv1a64(const void *bytes, size_t len) {
    const uint8_t *p = (const uint8_t *)bytes;
    uint64_t h = 14695981039346656037ULL;
    for (size_t i = 0; i < len; i++) {
        h ^= (uint64_t)p[i];
        h *= 1099511628211ULL;
    }
    return h;
}

static id lindoSanitizePropertyListForJson(id obj, NSUInteger depth) {
    if (!obj || obj == NSNull.null || depth > 16) return NSNull.null;
    if ([obj isKindOfClass:NSString.class]) return obj;
    if ([obj isKindOfClass:NSNumber.class]) {
        double d = [(NSNumber *)obj doubleValue];
        return (isnan(d) || isinf(d)) ? @0 : obj;
    }
    if ([obj isKindOfClass:NSData.class]) {
        return [(NSData *)obj base64EncodedStringWithOptions:0] ?: @"";
    }
    if ([obj isKindOfClass:NSDate.class]) {
        return [NSString stringWithFormat:@"%.6f", [(NSDate *)obj timeIntervalSince1970]];
    }
    if ([obj isKindOfClass:NSArray.class]) {
        NSArray *arr = (NSArray *)obj;
        NSMutableArray *out = [NSMutableArray arrayWithCapacity:arr.count];
        for (id item in arr) {
            [out addObject:lindoSanitizePropertyListForJson(item, depth + 1)];
        }
        return out;
    }
    if ([obj isKindOfClass:NSDictionary.class]) {
        NSDictionary *dict = (NSDictionary *)obj;
        NSMutableDictionary *out = [NSMutableDictionary dictionaryWithCapacity:dict.count];
        for (id key in dict) {
            NSString *strKey = [key isKindOfClass:NSString.class] ? (NSString *)key : ([key description] ?: @"");
            out[strKey] = lindoSanitizePropertyListForJson(dict[key], depth + 1);
        }
        return out;
    }
    return [obj description] ?: @"";
}

static NSString *lindoDigestDynamicStoreDictionary(NSDictionary *dns) {
    if (![dns isKindOfClass:NSDictionary.class] || dns.count == 0) {
        return @"";
    }
    @try {
        id sanitized = lindoSanitizePropertyListForJson(dns, 0);
        if ([sanitized isKindOfClass:NSDictionary.class] && [NSJSONSerialization isValidJSONObject:sanitized]) {
            NSData *canonical = [NSJSONSerialization dataWithJSONObject:sanitized
                                                                options:NSJSONWritingSortedKeys
                                                                  error:nil];
            if (canonical.length > 0) {
                uint64_t digest = lindoFnv1a64(canonical.bytes, canonical.length);
                return [NSString stringWithFormat:@"%016llx", (unsigned long long)digest];
            }
        }
        NSData *plist = [NSPropertyListSerialization dataWithPropertyList:dns
                                                                   format:NSPropertyListXMLFormat_v1_0
                                                                  options:0
                                                                    error:nil];
        if (plist.length > 0) {
            uint64_t digest = lindoFnv1a64(plist.bytes, plist.length);
            return [NSString stringWithFormat:@"%016llx", (unsigned long long)digest];
        }
    } @catch (NSException * _) {
    }
    return @"";
}

__attribute__((visibility("default"))) int lindo_macos_test_dns_digest_safety(void) {
    @autoreleasepool {
        const uint8_t rawBytes[] = {0xde, 0xad, 0xbe, 0xef, 0x00, 0x42};
        NSData *binaryBlob = [NSData dataWithBytes:rawBytes length:sizeof(rawBytes)];
        NSDate *stamp = [NSDate dateWithTimeIntervalSince1970:1700000000.125];
        NSString *longPadding = [@"" stringByPaddingToLength:140 withString:@"x" startingAtIndex:0];

        NSMutableDictionary *d1 = [NSMutableDictionary new];
        d1[@"State:/Network/Global/DNS"] = @{
            @"ServerAddresses": @[@"192.168.1.1"],
            @"VendorData": binaryBlob,
            @"UpdatedAt": stamp,
            @"BadMetric": @(NAN),
            @"Padding": longPadding,
        };
        d1[@"State:/Network/Service/AAAA-BBBB-CCCC/DNS"] = @{
            @"ServerAddresses": @[@"8.8.8.8", @"8.8.4.4"],
        };

        NSMutableDictionary *d2 = [NSMutableDictionary new];
        d2[@"State:/Network/Service/AAAA-BBBB-CCCC/DNS"] = @{
            @"ServerAddresses": @[@"8.8.8.8", @"8.8.4.4"],
        };
        d2[@"State:/Network/Global/DNS"] = @{
            @"Padding": longPadding,
            @"BadMetric": @(INFINITY),
            @"UpdatedAt": stamp,
            @"VendorData": binaryBlob,
            @"ServerAddresses": @[@"192.168.1.1"],
        };

        NSMutableDictionary *d3 = [d1 mutableCopy];
        d3[@"State:/Network/Service/AAAA-BBBB-CCCC/DNS"] = @{
            @"ServerAddresses": @[@"8.8.8.8", @"1.1.1.1"],
        };

        NSString *h1 = lindoDigestDynamicStoreDictionary(d1);
        NSString *h2 = lindoDigestDynamicStoreDictionary(d2);
        NSString *h3 = lindoDigestDynamicStoreDictionary(d3);
        if (h1.length != 16 || ![h1 isEqualToString:h2]) return 1;
        if ([h1 isEqualToString:h3]) return 2;
        return 0;
    }
}

// Follow the first route for this destination, including system exclusions. Do not
// execute PAC scripts or treat SOCKS or a later fallback as an HTTP CONNECT proxy.
static int lindoAttachmentProxy(NSURL *url, NSDictionary *settings, char *host, size_t len) {
    if (!url || !settings || !host || len == 0) return 0;
    NSArray *proxies = CFBridgingRelease(CFNetworkCopyProxiesForURL(
        (__bridge CFURLRef)url, (__bridge CFDictionaryRef)settings));
    NSDictionary *proxy = proxies.firstObject;
    NSString *type = proxy[(__bridge NSString *)kCFProxyTypeKey];
    if (![type isEqualToString:(__bridge NSString *)kCFProxyTypeHTTP] &&
        ![type isEqualToString:(__bridge NSString *)kCFProxyTypeHTTPS]) return 0;
    NSString *name = proxy[(__bridge NSString *)kCFProxyHostNameKey];
    NSInteger port = [proxy[(__bridge NSString *)kCFProxyPortNumberKey] integerValue];
    if (![name isKindOfClass:NSString.class] || !name.length || port < 1 || port > 65535) return 0;
    return [name getCString:host maxLength:len encoding:NSUTF8StringEncoding] ? (int)port : 0;
}

__attribute__((visibility("default"))) int lindo_macos_attachment_proxy(const char *origin, char *host, size_t len) {
    @autoreleasepool {
        NSURL *url = [NSURL URLWithString:[NSString stringWithUTF8String:origin]];
        NSDictionary *settings = CFBridgingRelease(CFNetworkCopySystemProxySettings());
        return lindoAttachmentProxy(url, settings, host, len);
    }
}

__attribute__((visibility("default"))) int lindo_macos_test_attachment_proxy(void) {
    @autoreleasepool {
        NSDictionary *settings = @{
            (__bridge NSString *)kCFNetworkProxiesHTTPSEnable: @1,
            (__bridge NSString *)kCFNetworkProxiesHTTPSProxy: @"127.0.0.1",
            (__bridge NSString *)kCFNetworkProxiesHTTPSPort: @9001,
            (__bridge NSString *)kCFNetworkProxiesExceptionsList: @[@"cdn.example.org"],
        };
        char host[64] = {0};
        NSURL *origin = [NSURL URLWithString:@"https://example.org"];
        NSURL *cdn = [NSURL URLWithString:@"https://cdn.example.org"];
        if (lindoAttachmentProxy(origin, settings, host, sizeof(host)) != 9001) return 1;
        if (strcmp(host, "127.0.0.1") != 0) return 2;
        if (lindoAttachmentProxy(cdn, settings, host, sizeof(host)) != 0) return 3;
        if (lindoAttachmentProxy(origin, settings, host, 2) != 0) return 4;
        return 0;
    }
}

__attribute__((visibility("default"))) void lindo_macos_detect_proxy_json(const char *local_ip_utf8, char *buf, size_t buf_len) {
    if (!buf || buf_len == 0) return;
    buf[0] = '\0';
    @autoreleasepool {
        BOOL sysProxy = NO;
        NSString *httpProxy = @"";
        NSDictionary *settings = CFBridgingRelease(CFNetworkCopySystemProxySettings());
        if ([settings isKindOfClass:NSDictionary.class]) {
            BOOL httpEn = [settings[(__bridge NSString *)kCFNetworkProxiesHTTPEnable] boolValue];
            BOOL httpsEn = [settings[(__bridge NSString *)kCFNetworkProxiesHTTPSEnable] boolValue];
            BOOL socksEn = [settings[(__bridge NSString *)kCFNetworkProxiesSOCKSEnable] boolValue];
            BOOL pacEn = [settings[(__bridge NSString *)kCFNetworkProxiesProxyAutoConfigEnable] boolValue];
            BOOL autoDisc = [settings[(__bridge NSString *)kCFNetworkProxiesProxyAutoDiscoveryEnable] boolValue];
            sysProxy = httpEn || httpsEn || socksEn || pacEn || autoDisc;
            if (httpEn) {
                NSString *h = settings[(__bridge NSString *)kCFNetworkProxiesHTTPProxy];
                NSNumber *p = settings[(__bridge NSString *)kCFNetworkProxiesHTTPPort];
                if ([h isKindOfClass:NSString.class] && h.length > 0 && p.intValue > 0) {
                    httpProxy = [NSString stringWithFormat:@"%@:%d", h, p.intValue];
                }
            } else if (httpsEn) {
                NSString *h = settings[(__bridge NSString *)kCFNetworkProxiesHTTPSProxy];
                NSNumber *p = settings[(__bridge NSString *)kCFNetworkProxiesHTTPSPort];
                if ([h isKindOfClass:NSString.class] && h.length > 0 && p.intValue > 0) {
                    httpProxy = [NSString stringWithFormat:@"%@:%d", h, p.intValue];
                }
            }
        }

        NSString *routeIface = @"";
        BOOL hasTunIface = NO;
        NSString *targetIp = (local_ip_utf8 && local_ip_utf8[0] != '\0')
            ? [NSString stringWithUTF8String:local_ip_utf8]
            : @"";
        if (targetIp.length > 0) {
            struct ifaddrs *ifap = NULL;
            if (getifaddrs(&ifap) == 0 && ifap != NULL) {
                for (struct ifaddrs *ifa = ifap; ifa != NULL; ifa = ifa->ifa_next) {
                    if (!ifa->ifa_addr || !ifa->ifa_name) continue;
                    if (ifa->ifa_addr->sa_family == AF_INET) {
                        char addrStr[INET_ADDRSTRLEN] = {0};
                        struct sockaddr_in *sin = (struct sockaddr_in *)ifa->ifa_addr;
                        if (inet_ntop(AF_INET, &sin->sin_addr, addrStr, sizeof(addrStr))) {
                            if ([targetIp isEqualToString:[NSString stringWithUTF8String:addrStr]]) {
                                routeIface = [NSString stringWithUTF8String:ifa->ifa_name] ?: @"";
                                break;
                            }
                        }
                    }
                }
                freeifaddrs(ifap);
            }
            NSString *lowerIface = routeIface.lowercaseString;
            if ([lowerIface hasPrefix:@"utun"] ||
                [lowerIface hasPrefix:@"ppp"] ||
                [lowerIface hasPrefix:@"ipsec"] ||
                [targetIp hasPrefix:@"198.18."] ||
                [targetIp hasPrefix:@"198.19."]) {
                hasTunIface = YES;
            }
        }

        CFDictionaryRef dnsState = SCDynamicStoreCopyMultiple(NULL, NULL,
            (__bridge CFArrayRef)@[@"State:/Network/Global/DNS", @"State:/Network/Service/[^/]+/DNS"]);
        NSDictionary *dns = CFBridgingRelease(dnsState);
        NSString *dnsConfiguration = lindoDigestDynamicStoreDictionary(dns);
        // Only accept a service signature for the actual IPv4 interface. Never export the
        // dynamic store's raw router address, Wi-Fi name, or network signature.
        NSDictionary *ipv4 = CFBridgingRelease(SCDynamicStoreCopyValue(NULL, CFSTR("State:/Network/Global/IPv4")));
        NSString *service = ipv4[@"PrimaryService"];
        NSString *identity = @"";
        if ([service isKindOfClass:NSString.class] && routeIface.length &&
            [routeIface isEqual:ipv4[@"PrimaryInterface"]]) {
            NSString *key = [NSString stringWithFormat:@"State:/Network/Service/%@/IPv4", service];
            NSDictionary *info = CFBridgingRelease(SCDynamicStoreCopyValue(NULL, (__bridge CFStringRef)key));
            id signature = info[@"NetworkSignatureHash"] ?: info[@"ARPResolvedHardwareAddress"];
            if (signature && [routeIface isEqual:info[@"InterfaceName"]]) {
                identity = lindoDigestDynamicStoreDictionary(@{@"signature":signature, @"interface":routeIface});
            }
        }
        NSDictionary *out = @{
            @"sysProxy": @(sysProxy),
            @"httpProxy": httpProxy,
            @"routeIface": routeIface,
            @"hasTunIface": @(hasTunIface),
            @"dnsConfiguration": dnsConfiguration,
            @"networkIdentity": identity,
        };
        NSData *jsonData = [NSJSONSerialization dataWithJSONObject:out options:0 error:nil];
        if (jsonData.length > 0) {
            size_t copyLen = MIN(jsonData.length, buf_len - 1);
            memcpy(buf, jsonData.bytes, copyLen);
            buf[copyLen] = '\0';
        }
    }
}

typedef void (*LindoBridgeReply)(long long request, const char *json);
static LindoBridgeReply gEventReply = NULL;
static void lindoNotifyBridgeRequestCompleted(long long request);

static void sendReply(LindoBridgeReply callback, long long request, id value, NSString *error) {
    if (request > 0) {
        lindoNotifyBridgeRequestCompleted(request);
    }
    if (!callback) return;
    NSMutableDictionary *payload = [NSMutableDictionary new];
    if (error) {
        payload[@"error"] = error;
    } else if (value && value != NSNull.null) {
        if (![NSJSONSerialization isValidJSONObject:@{@"value": value}]) {
            payload[@"error"] = @"Unsupported WebKit result type";
        } else {
            payload[@"value"] = value;
        }
    }
    NSData *data = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
    NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] ?: @"{\"error\":\"Invalid response\"}";
    callback(request, text.UTF8String);
}

static nw_path_monitor_t gNetPathMonitor = NULL;
static NSString *gLastNetPathSignature = nil;

static void installNetworkPathMonitorOnce(void) {
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        nw_path_monitor_t monitor = nw_path_monitor_create();
        if (!monitor) return;
        gNetPathMonitor = monitor;
        dispatch_queue_t q = dispatch_queue_create("do.linux.lindo.netpath", DISPATCH_QUEUE_SERIAL);
        nw_path_monitor_set_update_handler(monitor, ^(nw_path_t path) {
            nw_path_status_t st = nw_path_get_status(path);
            if (st != nw_path_status_satisfied) return;
            BOOL wifi = nw_path_uses_interface_type(path, nw_interface_type_wifi);
            BOOL wired = nw_path_uses_interface_type(path, nw_interface_type_wired);
            BOOL cell = nw_path_uses_interface_type(path, nw_interface_type_cellular);
            BOOL other = nw_path_uses_interface_type(path, nw_interface_type_other); // VPN / utun
            BOOL expensive = nw_path_is_expensive(path);
            NSString *sig = [NSString stringWithFormat:@"w%d_e%d_c%d_v%d_x%d", wifi, wired, cell, other, expensive];
            if (!gLastNetPathSignature) {
                gLastNetPathSignature = sig;
                return;
            }
            if (![gLastNetPathSignature isEqualToString:sig]) {
                gLastNetPathSignature = sig;
                if (gEventReply) {
                    sendReply(gEventReply, 0, @{ @"networkChanged": sig }, nil);
                }
            }
        });
        nw_path_monitor_set_queue(monitor, q);
        nw_path_monitor_start(monitor);
    });
}

static BOOL isEcosystemSubdomain(NSString *domain) {
    NSString *clean = domain.lowercaseString;
    if ([clean hasPrefix:@"."]) clean = [clean substringFromIndex:1];
    return [clean isEqualToString:@"connect.linux.do"] ||
           [clean isEqualToString:@"credit.linux.do"] ||
           [clean isEqualToString:@"cdk.linux.do"] ||
           [clean isEqualToString:@"hub.linux.do"] ||
           [clean isEqualToString:@"lottery.linux.do"];
}

static BOOL isForumHost(NSString *host) {
    NSString *h = host.lowercaseString;
    return [h isEqualToString:@"linux.do"] || [h hasSuffix:@".linux.do"];
}

// Match the installed macOS Safari version so WKWebView sends a 100% authentic macOS Safari User-Agent
// (a bare WKWebView omits `Version/... Safari/605.1.15`, which Cloudflare WAF flags as an embedded non-browser client).
static NSString *lindoSafariAppNameForUserAgent(void) {
    static NSString *cached = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        NSString *ver = nil;
        NSDictionary *plist = [NSDictionary dictionaryWithContentsOfFile:@"/Applications/Safari.app/Contents/Info.plist"];
        id rawVer = plist[@"CFBundleShortVersionString"];
        if ([rawVer isKindOfClass:NSString.class] && ((NSString *)rawVer).length > 0) {
            ver = (NSString *)rawVer;
        }
        if (!ver.length) {
            ver = @"18.3";
        }
        cached = [NSString stringWithFormat:@"Version/%@ Safari/605.1.15", ver];
    });
    return cached;
}

static NSString *lindoFullSafariUserAgent(void) {
    return [NSString stringWithFormat:@"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) %@",
            lindoSafariAppNameForUserAgent()];
}

static void appendDerLength(NSMutableData *out, NSUInteger len) {
    if (len < 128) {
        uint8_t b = (uint8_t)len;
        [out appendBytes:&b length:1];
    } else if (len <= 0xFF) {
        uint8_t b[2] = {0x81, (uint8_t)len};
        [out appendBytes:b length:2];
    } else {
        uint8_t b[3] = {0x82, (uint8_t)((len >> 8) & 0xFF), (uint8_t)(len & 0xFF)};
        [out appendBytes:b length:3];
    }
}

static NSData *wrapPkcs1PublicKeyInSpki(NSData *pkcs1) {
    // AlgorithmIdentifier for rsaEncryption: 30 0d 06 09 2a 86 48 86 f7 0d 01 01 01 05 00
    static const uint8_t algId[] = {
        0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86,
        0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00
    };
    NSMutableData *bitString = [NSMutableData data];
    uint8_t bitTag = 0x03;
    [bitString appendBytes:&bitTag length:1];
    appendDerLength(bitString, pkcs1.length + 1);
    uint8_t unusedBits = 0x00;
    [bitString appendBytes:&unusedBits length:1];
    [bitString appendData:pkcs1];

    NSMutableData *body = [NSMutableData dataWithBytes:algId length:sizeof(algId)];
    [body appendData:bitString];

    NSMutableData *spki = [NSMutableData data];
    uint8_t seqTag = 0x30;
    [spki appendBytes:&seqTag length:1];
    appendDerLength(spki, body.length);
    [spki appendData:body];
    return spki;
}

static NSString *lindoMimeForExtension(NSString *rawExt) {
    NSString *ext = rawExt.lowercaseString ?: @"";
    if ([ext isEqualToString:@"png"]) return @"image/png";
    if ([ext isEqualToString:@"jpg"] || [ext isEqualToString:@"jpeg"]) return @"image/jpeg";
    if ([ext isEqualToString:@"gif"]) return @"image/gif";
    if ([ext isEqualToString:@"webp"]) return @"image/webp";
    if ([ext isEqualToString:@"svg"]) return @"image/svg+xml";
    if ([ext isEqualToString:@"avif"]) return @"image/avif";
    if ([ext isEqualToString:@"bmp"]) return @"image/bmp";
    if ([ext isEqualToString:@"tif"] || [ext isEqualToString:@"tiff"]) return @"image/tiff";
    if ([ext isEqualToString:@"heic"]) return @"image/heic";
    if ([ext isEqualToString:@"heif"]) return @"image/heif";
    if ([ext isEqualToString:@"pdf"]) return @"application/pdf";
    if ([ext isEqualToString:@"txt"]) return @"text/plain";
    if ([ext isEqualToString:@"md"]) return @"text/markdown";
    if ([ext isEqualToString:@"json"]) return @"application/json";
    if ([ext isEqualToString:@"zip"]) return @"application/zip";
    if ([ext isEqualToString:@"mp4"]) return @"video/mp4";
    if ([ext isEqualToString:@"webm"]) return @"video/webm";
    if ([ext isEqualToString:@"mov"]) return @"video/quicktime";
    return @"application/octet-stream";
}

static BOOL lindoNeedsPngConversion(NSString *rawExt) {
    NSString *ext = rawExt.lowercaseString ?: @"";
    return [ext isEqualToString:@"tif"]
        || [ext isEqualToString:@"tiff"]
        || [ext isEqualToString:@"heic"]
        || [ext isEqualToString:@"heif"]
        || [ext isEqualToString:@"bmp"];
}

static NSData *lindoConvertImageDataToPng(NSData *rawData) {
    if (!rawData.length) return nil;
    @autoreleasepool {
        NSBitmapImageRep *bitmap = [NSBitmapImageRep imageRepWithData:rawData];
        if (!bitmap) {
            NSImage *img = [[NSImage alloc] initWithData:rawData];
            if (img) {
                CGImageRef cgImg = [img CGImageForProposedRect:NULL context:nil hints:nil];
                if (cgImg) {
                    bitmap = [[NSBitmapImageRep alloc] initWithCGImage:cgImg];
                }
            }
        }
        if (!bitmap) return nil;
        return [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    }
}

static NSString *lindoSniffImageExtension(NSData *raw) {
    if (raw.length < 12) return nil;
    const uint8_t *b = (const uint8_t *)raw.bytes;
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (b[0] == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47) return @"png";
    // JPEG: FF D8 FF
    if (b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF) return @"jpg";
    // GIF: GIF87a / GIF89a
    if (b[0] == 'G' && b[1] == 'I' && b[2] == 'F' && b[3] == '8') return @"gif";
    // WebP: RIFF....WEBP
    if (b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F' &&
        b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P') return @"webp";
    // BMP: BM
    if (b[0] == 'B' && b[1] == 'M') return @"bmp";
    // TIFF: II*\0 or MM\0*
    if ((b[0] == 'I' && b[1] == 'I' && b[2] == 0x2A && b[3] == 0x00) ||
        (b[0] == 'M' && b[1] == 'M' && b[2] == 0x00 && b[3] == 0x2A)) return @"tiff";
    // HEIC / HEIF / AVIF ISO BMFF ftyp box
    if (b[4] == 'f' && b[5] == 't' && b[6] == 'y' && b[7] == 'p') {
        if ((b[8] == 'h' && b[9] == 'e' && b[10] == 'i') ||
            (b[8] == 'm' && b[9] == 'i' && b[10] == 'f')) return @"heic";
        if (b[8] == 'a' && b[9] == 'v' && b[10] == 'i' && b[11] == 'f') return @"avif";
    }
    return nil;
}

static NSDictionary *lindoReadLocalMediaFile(NSString *path, NSUInteger maxBytes) {
    if (!path.length) return nil;
    NSFileManager *fm = [NSFileManager defaultManager];
    BOOL isDir = NO;
    if (![fm fileExistsAtPath:path isDirectory:&isDir] || isDir) return nil;
    NSDictionary *attrs = [fm attributesOfItemAtPath:path error:nil];
    unsigned long long fileSize = [attrs[NSFileSize] unsignedLongLongValue];
    if (fileSize == 0 || fileSize > (unsigned long long)maxBytes * 2ULL) return nil;

    NSData *raw = [NSData dataWithContentsOfFile:path];
    if (!raw.length) return nil;

    NSString *name = path.lastPathComponent ?: @"attachment";
    NSString *ext = name.pathExtension.lowercaseString ?: @"";
    NSData *finalData = raw;
    NSString *mime = lindoMimeForExtension(ext);

    // Feishu / Electron cache files sometimes omit extensions (e.g. `img_v3_...`); sniff magic bytes so they upload as images.
    if ([mime isEqualToString:@"application/octet-stream"]) {
        NSString *sniffedExt = lindoSniffImageExtension(raw);
        if (sniffedExt.length > 0) {
            ext = sniffedExt;
            mime = lindoMimeForExtension(ext);
            if (!name.pathExtension.length) {
                name = [NSString stringWithFormat:@"%@.%@", name, ext];
            }
        }
    }

    if (lindoNeedsPngConversion(ext)) {
        NSData *png = lindoConvertImageDataToPng(raw);
        if (png.length > 0 && png.length <= maxBytes) {
            finalData = png;
            mime = @"image/png";
            NSString *stem = [name stringByDeletingPathExtension];
            name = [NSString stringWithFormat:@"%@.png", stem.length ? stem : @"image"];
        }
    }
    if (finalData.length == 0 || finalData.length > maxBytes) return nil;
    return @{
        @"filename": name,
        @"mime": mime,
        @"dataBase64": [finalData base64EncodedStringWithOptions:0]
    };
}

@interface LindoBridgePanel : NSPanel
@end
@implementation LindoBridgePanel
- (BOOL)canBecomeKeyWindow { return self.isVisible; }
- (void)cancelOperation:(id)sender {
    if ([self.delegate respondsToSelector:@selector(windowShouldClose:)]) {
        [self.delegate windowShouldClose:self];
    }
}
- (BOOL)performKeyEquivalent:(NSEvent *)event {
    NSEventModifierFlags flags = event.modifierFlags & NSEventModifierFlagDeviceIndependentFlagsMask;
    NSString *key = event.charactersIgnoringModifiers.lowercaseString;
    if (flags == NSEventModifierFlagCommand) {
        if ([key isEqualToString:@"w"]) {
            if ([self.delegate respondsToSelector:@selector(windowShouldClose:)]) {
                [self.delegate windowShouldClose:self];
            }
            return YES;
        }
        if ([key isEqualToString:@"x"]) return [NSApp sendAction:@selector(cut:) to:nil from:self];
        if ([key isEqualToString:@"c"]) return [NSApp sendAction:@selector(copy:) to:nil from:self];
        if ([key isEqualToString:@"v"]) return [NSApp sendAction:@selector(paste:) to:nil from:self];
        if ([key isEqualToString:@"a"]) return [NSApp sendAction:@selector(selectAll:) to:nil from:self];
        if ([key isEqualToString:@"z"]) return [NSApp sendAction:NSSelectorFromString(@"undo:") to:nil from:self];
    } else if (flags == (NSEventModifierFlagCommand | NSEventModifierFlagShift)) {
        if ([key isEqualToString:@"z"]) return [NSApp sendAction:NSSelectorFromString(@"redo:") to:nil from:self];
    }
    return [super performKeyEquivalent:event];
}
@end

@interface LindoVerifyMaskView : NSView
@end
@implementation LindoVerifyMaskView
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (void)mouseDown:(NSEvent *)event {}
- (void)mouseUp:(NSEvent *)event {}
- (void)rightMouseDown:(NSEvent *)event {}
- (void)scrollWheel:(NSEvent *)event {}
@end

@class LindoBridgeHost;

@interface LindoCfScriptHandler : NSObject <WKScriptMessageHandler>
@property (weak) LindoBridgeHost *host;
@end

@interface LindoBridgeHost : NSObject <WKNavigationDelegate, WKUIDelegate, NSWindowDelegate>
@property WKWebView *web;
@property NSPanel *panel;
@property NSView *panelRoot;
@property NSView *headerBar;
@property NSView *webClipView;
@property NSImageView *shieldIconView;
@property NSTextField *headerTitleLabel;
@property NSButton *reloadBtn;
@property NSButton *closeBtn;
@property LindoVerifyMaskView *maskView;
@property NSProgressIndicator *maskSpinner;
@property NSTextField *maskLabel;
@property BOOL maskVisibleState;
@property BOOL maskDarkState;
@property NSString *maskMessageState;
@property BOOL loginModeState;
@property BOOL showingForumConnection;
@property BOOL challengeOriginReached;
@property BOOL challengeInteractiveRequired;
@property NSInteger lastMainFrameHttpStatus;
@property BOOL lastMainFrameWasCfChallenge;
@property BOOL lastMainFrameOriginCommitted;
@property BOOL userReloading;
@property NSUInteger reloadEpoch;
@property NSUInteger postChallengeNavs;
@property NSTimeInterval lastPostChallengeNavAt;
@property NSProgressIndicator *progress;
@property NSButton *browserAuthBtn;
@property BOOL cancelled;
@property BOOL processTerminated;
@property BOOL pendingHiddenRecoveryNeutralize;
@property NSString *navigationError;
@property WKNavigation *activeMainNavigation;
@property BOOL observedMainFrameChallenge;
// Navigation decisions only. Never collect frame URLs, query strings or page contents.
@property NSUInteger subframeAllowed;
@property NSUInteger subframeBlocked;
@property id<NSObject> activityToken;
@property NSMutableSet<NSNumber *> *activeBridgeRequests;
@property NSUInteger activityLeaseGen;
- (void)beginBridgeActivityForRequest:(long long)request;
- (void)endBridgeActivityForRequest:(long long)request;
- (void)scheduleBridgeActivityIdleRelease;
- (void)handleCfScriptEvent:(NSString *)eventName;
- (void)parkHiddenFrame;
- (void)neutralizeHiddenBridgeDocument:(WKWebView *)webView;
@end

@implementation LindoCfScriptHandler
- (void)userContentController:(WKUserContentController *)userContentController didReceiveScriptMessage:(WKScriptMessage *)message {
    if ([message.body isKindOfClass:NSString.class]) {
        [self.host handleCfScriptEvent:(NSString *)message.body];
    }
}
@end

@implementation LindoBridgeHost
- (instancetype)init {
    self = [super init];
    if (self) {
        // Scope App Nap suppression strictly to active bridge requests and visible verification/login panels
        // (with a 5s grace window) so backgrounded idle sessions allow macOS timer coalescing & App Nap.
        _activeBridgeRequests = [NSMutableSet new];
        _activityLeaseGen = 0;
        _activityToken = nil;
        WKWebsiteDataStore *store = WKWebsiteDataStore.defaultDataStore;
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.websiteDataStore = store;
        config.applicationNameForUserAgent = lindoSafariAppNameForUserAgent();

        WKUserContentController *ucc = [WKUserContentController new];
        LindoCfScriptHandler *cfHandler = [LindoCfScriptHandler new];
        cfHandler.host = self;
        // Register message handler & passive lifecycle observer strictly inside isolated `defaultClientWorld`
        // so `window.webkit` is never exposed to page scripts and zero DOM/CSS tampering ever touches `/challenge`.
        [ucc addScriptMessageHandler:cfHandler contentWorld:WKContentWorld.defaultClientWorld name:@"lindoCf"];

        NSString *cfLifecycleJs =
            @"(function(){"
             "  var sentInteractive=false;"
             "  function post(ev){try{window.webkit.messageHandlers.lindoCf.postMessage(ev);}catch(_){}}"
             "  function postInteractiveOnce(){if(!sentInteractive){sentInteractive=true;post('interactive');}}"
             "  window.addEventListener('message',function(e){"
             "    try{"
             "      var d=e&&e.data;"
             "      if(typeof d==='string'){"
             "        var t=d.trim();"
             "        if(t==='interactiveBegin'||t==='interactive-begin'||t==='interactiveTimeout'){postInteractiveOnce();return;}"
             "        if(t.charAt(0)==='{'){d=JSON.parse(t);}"
             "      }"
             "      if(d&&d.source==='cloudflare-challenge'&&(d.event==='interactiveBegin'||d.event==='interactiveTimeout')){"
             "        postInteractiveOnce();"
             "      }"
             "    }catch(_){}"
             "  },false);"
             "  function onLeave(){"
             "    if(location.origin==='https://linux.do'&&location.pathname.indexOf('/challenge')===0){"
             "      post('unloading');"
             "    }"
             "  }"
             "  window.addEventListener('beforeunload',onLeave,true);"
             "  window.addEventListener('pagehide',onLeave,true);"
             "})();";
        WKUserScript *lifecycleScript = [[WKUserScript alloc] initWithSource:cfLifecycleJs
                                                               injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                                                            forMainFrameOnly:YES
                                                              inContentWorld:WKContentWorld.defaultClientWorld];
        [ucc addUserScript:lifecycleScript];
        config.userContentController = ucc;

        // Keep `_web` unparented at a real desktop viewport during initial hidden navigation so
        // Cloudflare's invisible JS challenge never fingerprints a 1x1 viewport; `parkHiddenFrame`
        // shrinks `_web` to 1x1 once `origin_ready` settles & neutralizes or when `hide` runs.
        _web = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 1024, 700) configuration:config];
        if ([_web respondsToSelector:NSSelectorFromString(@"_setDrawsBackground:")]) {
            @try {
                [_web setValue:@NO forKey:@"drawsBackground"];
            } @catch (NSException *ignored) {}
        }
        if (@available(macOS 12.0, *)) {
            if ([_web respondsToSelector:@selector(setUnderPageBackgroundColor:)]) {
                [_web setUnderPageBackgroundColor:[NSColor colorWithRed:0.094 green:0.114 blue:0.153 alpha:1.0]];
            }
        }
        _web.navigationDelegate = self;
        _web.UIDelegate = self;
        _maskVisibleState = NO;
        _maskDarkState = YES;
        _maskMessageState = @"校验连接中…";
        _loginModeState = NO;
        _challengeOriginReached = NO;
        _challengeInteractiveRequired = NO;
        _lastMainFrameHttpStatus = 0;
        _lastMainFrameWasCfChallenge = NO;
        _lastMainFrameOriginCommitted = NO;
        _userReloading = NO;
        _reloadEpoch = 0;
        _postChallengeNavs = 0;
        _lastPostChallengeNavAt = 0.0;
        _pendingHiddenRecoveryNeutralize = NO;
    }
    return self;
}

- (BOOL)isHoldingPostChallengeMask {
    if (self.postChallengeNavs < 1 || self.lastPostChallengeNavAt <= 0.0) return NO;
    NSTimeInterval elapsed = NSDate.date.timeIntervalSince1970 - self.lastPostChallengeNavAt;
    return elapsed >= 0.0 && elapsed < 4.5;
}

- (void)handleCfScriptEvent:(NSString *)eventName {
    if ([eventName isEqualToString:@"interactive"]) {
        self.challengeInteractiveRequired = YES;
        self.userReloading = NO;
        if (!self.loginModeState && _panel && _panel.isVisible && !self.challengeOriginReached && ![self isHoldingPostChallengeMask]) {
            [self setVerifyMask:NO dark:self.maskDarkState message:@""];
        }
        if (gEventReply) {
            sendReply(gEventReply, 0, @{ @"cfVerifyEvent": @"interactive" }, nil);
        }
    } else if ([eventName isEqualToString:@"unloading"]) {
        if (!self.loginModeState && !self.userReloading) {
            // Instant 0ms mask cover BEFORE the post-challenge 404 navigation even starts!
            [self setVerifyMask:YES dark:self.maskDarkState message:@"正在确认验证结果…"];
        }
    }
}

- (void)layoutCardForMode:(BOOL)loginMode dark:(BOOL)dark owner:(NSWindow *)owner {
    CGFloat cardW = loginMode ? 540.0 : 480.0;
    CGFloat cardH = loginMode ? 620.0 : 380.0;
    if (owner) {
        if (loginMode) {
            cardW = MAX(440.0, MIN(580.0, owner.frame.size.width - 64.0));
            cardH = MAX(480.0, MIN(640.0, owner.frame.size.height - 72.0));
        } else {
            cardW = MAX(420.0, MIN(500.0, owner.frame.size.width - 80.0));
            cardH = MAX(340.0, MIN(420.0, owner.frame.size.height - 96.0));
        }
    }
    CGFloat headerH = 40.0;
    CGFloat bodyH = MAX(260.0, cardH - headerH);

    _panel.minSize = loginMode ? NSMakeSize(420, 460) : NSMakeSize(400, 320);
    _panel.maxSize = NSMakeSize(900, 900);
    [_panel setContentSize:NSMakeSize(cardW, cardH)];

    NSColor *cardBg = dark
        ? [NSColor colorWithRed:0.094 green:0.114 blue:0.153 alpha:1.0] // #181D27
        : [NSColor colorWithRed:0.976 green:0.980 blue:0.988 alpha:1.0]; // #F9FAFC
    NSColor *titleFg = dark
        ? [NSColor colorWithRed:0.933 green:0.945 blue:0.969 alpha:1.0]
        : [NSColor colorWithRed:0.090 green:0.110 blue:0.149 alpha:1.0];
    NSColor *mutedFg = dark
        ? [NSColor colorWithRed:0.545 green:0.584 blue:0.659 alpha:1.0]
        : [NSColor colorWithRed:0.420 green:0.455 blue:0.522 alpha:1.0];

    _panelRoot.frame = NSMakeRect(0, 0, cardW, cardH);
    _panelRoot.layer.backgroundColor = cardBg.CGColor;
    _web.appearance = [NSAppearance appearanceNamed:dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    if (@available(macOS 12.0, *)) {
        if ([_web respondsToSelector:@selector(setUnderPageBackgroundColor:)]) {
            [_web setUnderPageBackgroundColor:cardBg];
        }
    }

    // Seamless borderless header (ZERO horizontal divider line between header & content!)
    _headerBar.frame = NSMakeRect(0, bodyH, cardW, headerH);
    _shieldIconView.contentTintColor = dark
        ? [NSColor colorWithRed:0.835 green:0.863 blue:0.910 alpha:1.0]
        : [NSColor colorWithRed:0.250 green:0.290 blue:0.360 alpha:1.0];
    _shieldIconView.frame = NSMakeRect(15, 12, 15, 15);

    _headerTitleLabel.stringValue = loginMode && !self.showingForumConnection ? @"登录 LINUX DO" : @"安全确认";
    _headerTitleLabel.textColor = titleFg;
    _headerTitleLabel.frame = NSMakeRect(36, 11, loginMode ? 180 : 240, 18);

    _closeBtn.contentTintColor = mutedFg;
    _closeBtn.frame = NSMakeRect(cardW - 34, 8, 24, 24);
    _reloadBtn.contentTintColor = mutedFg;
    _reloadBtn.frame = NSMakeRect(cardW - 60, 8, 24, 24);
    _progress.frame = NSMakeRect(cardW - 82, 12, 16, 16);

    _browserAuthBtn.hidden = !loginMode || self.showingForumConnection;
    if (loginMode) {
        _browserAuthBtn.frame = NSMakeRect(cardW - 246, 6, 160, 28);
    }

    _webClipView.frame = NSMakeRect(0, 0, cardW, bodyH);
    _maskView.frame = NSMakeRect(0, 0, cardW, bodyH);
    _maskSpinner.frame = NSMakeRect(round((cardW - 18.0) * 0.5), round(bodyH * 0.5 + 6.0), 18, 18);
    _maskLabel.frame = NSMakeRect(16, round(bodyH * 0.5 - 20.0), cardW - 32.0, 18);

    if (_web.superview != _webClipView) {
        [_webClipView addSubview:_web];
    }
    // Always fill the card body naturally so Cloudflare's challenge page is never clipped or shifted off-screen.
    _web.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [_web setFrame:NSMakeRect(0, 0, cardW, bodyH)];
}

- (void)ensurePanelCreated {
    if (_panel) return;
    _panel = [[LindoBridgePanel alloc]
        initWithContentRect:NSMakeRect(0, 0, 480, 380)
                  styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable | NSWindowStyleMaskFullSizeContentView
                    backing:NSBackingStoreBuffered
                      defer:YES];
    _panel.title = @"安全确认";
    _panel.titleVisibility = NSWindowTitleHidden;
    _panel.titlebarAppearsTransparent = YES;
    _panel.movableByWindowBackground = YES;
    _panel.releasedWhenClosed = NO;
    _panel.delegate = self;
    _panel.hidesOnDeactivate = NO;
    [_panel standardWindowButton:NSWindowCloseButton].hidden = YES;
    [_panel standardWindowButton:NSWindowMiniaturizeButton].hidden = YES;
    [_panel standardWindowButton:NSWindowZoomButton].hidden = YES;

    NSView *root = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 480, 380)];
    root.wantsLayer = YES;
    root.layer.backgroundColor = [NSColor colorWithRed:0.094 green:0.114 blue:0.153 alpha:1.0].CGColor;
    _panelRoot = root;

    _webClipView = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 480, 340)];
    _webClipView.wantsLayer = YES;
    _webClipView.layer.masksToBounds = YES;
    _webClipView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [root addSubview:_webClipView];

    _maskView = [[LindoVerifyMaskView alloc] initWithFrame:NSMakeRect(0, 0, 480, 340)];
    _maskView.wantsLayer = YES;
    _maskView.layer.backgroundColor = [NSColor colorWithRed:0.094 green:0.114 blue:0.153 alpha:1.0].CGColor;
    _maskView.layer.zPosition = 100.0;
    _maskView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    _maskView.hidden = YES;

    _maskSpinner = [[NSProgressIndicator alloc] initWithFrame:NSMakeRect(231, 176, 18, 18)];
    _maskSpinner.style = NSProgressIndicatorStyleSpinning;
    _maskSpinner.controlSize = NSControlSizeSmall;
    _maskSpinner.displayedWhenStopped = NO;
    _maskSpinner.autoresizingMask = NSViewMinXMargin | NSViewMaxXMargin | NSViewMinYMargin | NSViewMaxYMargin;
    [_maskView addSubview:_maskSpinner];

    _maskLabel = [NSTextField labelWithString:@"校验连接中…"];
    _maskLabel.textColor = NSColor.secondaryLabelColor;
    _maskLabel.font = [NSFont systemFontOfSize:12.2 weight:NSFontWeightMedium];
    _maskLabel.alignment = NSTextAlignmentCenter;
    _maskLabel.frame = NSMakeRect(16, 150, 448, 18);
    _maskLabel.autoresizingMask = NSViewWidthSizable | NSViewMinYMargin | NSViewMaxYMargin;
    [_maskView addSubview:_maskLabel];

    [root addSubview:_maskView];

    // Borderless top header bar (zero hairline between header & content!)
    NSView *bar = [[NSView alloc] initWithFrame:NSMakeRect(0, 340, 480, 40)];
    bar.autoresizingMask = NSViewWidthSizable | NSViewMinYMargin;
    _headerBar = bar;

    NSImage *shieldImg = [NSImage imageWithSystemSymbolName:@"checkmark.shield" accessibilityDescription:@"安全确认"];
    if (!shieldImg) {
        shieldImg = [NSImage imageWithSystemSymbolName:@"lock.shield" accessibilityDescription:@"安全确认"];
    }
    _shieldIconView = [NSImageView imageViewWithImage:shieldImg];
    _shieldIconView.imageScaling = NSImageScaleProportionallyUpOrDown;
    [bar addSubview:_shieldIconView];

    _headerTitleLabel = [NSTextField labelWithString:@"安全确认"];
    _headerTitleLabel.font = [NSFont systemFontOfSize:13 weight:NSFontWeightSemibold];
    _headerTitleLabel.alignment = NSTextAlignmentLeft;
    [bar addSubview:_headerTitleLabel];

    _browserAuthBtn = [NSButton buttonWithTitle:@"切换默认浏览器一键授权 ↗"
                                         target:self
                                         action:@selector(switchToBrowserAuth:)];
    _browserAuthBtn.bordered = NO;
    _browserAuthBtn.font = [NSFont systemFontOfSize:11.5 weight:NSFontWeightMedium];
    _browserAuthBtn.contentTintColor = [NSColor colorWithRed:0.988 green:0.827 blue:0.302 alpha:1.0];
    _browserAuthBtn.hidden = YES;
    _browserAuthBtn.autoresizingMask = NSViewMinXMargin;
    [bar addSubview:_browserAuthBtn];

    _progress = [[NSProgressIndicator alloc] initWithFrame:NSMakeRect(398, 12, 16, 16)];
    _progress.style = NSProgressIndicatorStyleSpinning;
    _progress.controlSize = NSControlSizeSmall;
    _progress.displayedWhenStopped = NO;
    _progress.autoresizingMask = NSViewMinXMargin;
    [bar addSubview:_progress];

    NSImageSymbolConfiguration *btnSymCfg = [NSImageSymbolConfiguration configurationWithPointSize:11.5 weight:NSFontWeightMedium];
    NSImage *reloadImg = [[NSImage imageWithSystemSymbolName:@"arrow.clockwise" accessibilityDescription:@"重新加载"] imageWithSymbolConfiguration:btnSymCfg];
    _reloadBtn = [NSButton buttonWithImage:reloadImg target:self action:@selector(reloadPage:)];
    _reloadBtn.bordered = NO;
    _reloadBtn.autoresizingMask = NSViewMinXMargin;
    [bar addSubview:_reloadBtn];

    NSImage *closeImg = [[NSImage imageWithSystemSymbolName:@"xmark" accessibilityDescription:@"关闭"] imageWithSymbolConfiguration:btnSymCfg];
    _closeBtn = [NSButton buttonWithImage:closeImg target:self action:@selector(closePanel:)];
    _closeBtn.bordered = NO;
    _closeBtn.autoresizingMask = NSViewMinXMargin;
    [bar addSubview:_closeBtn];

    [root addSubview:bar];
    _panel.contentView = root;
}

- (void)handleGetURLEvent:(NSAppleEventDescriptor *)event withReplyEvent:(NSAppleEventDescriptor *)replyEvent {
    NSString *urlStr = [[event paramDescriptorForKeyword:keyDirectObject] stringValue];
    if (urlStr.length > 0 && gEventReply != NULL) {
        [NSApp activateIgnoringOtherApps:YES];
        sendReply(gEventReply, 0, @{@"redirect": urlStr}, nil);
    }
}

- (void)reloadPage:(id)sender {
    self.pendingHiddenRecoveryNeutralize = NO;
    if (!self.loginModeState && !self.showingForumConnection) {
        self.userReloading = YES;
        self.reloadEpoch += 1;
        self.challengeOriginReached = NO;
        self.challengeInteractiveRequired = NO;
        self.lastMainFrameHttpStatus = 0;
        self.lastMainFrameWasCfChallenge = NO;
        self.lastMainFrameOriginCommitted = NO;
        self.postChallengeNavs = 0;
        self.lastPostChallengeNavAt = 0.0;
        self.navigationError = nil;
        [self setVerifyMask:YES dark:self.maskDarkState message:@"正在重新加载验证…"];
        NSURL *challengeUrl = [NSURL URLWithString:@"https://linux.do/challenge"];
        if (challengeUrl) {
            [_web stopLoading];
            NSURLRequest *req = [NSURLRequest requestWithURL:challengeUrl
                                                 cachePolicy:NSURLRequestReloadIgnoringLocalCacheData
                                             timeoutInterval:20.0];
            [_web loadRequest:req];
            return;
        }
    }
    [_web reload];
}
- (void)switchToBrowserAuth:(id)sender {
    self.cancelled = YES;
    [self hide];
    if (gEventReply != NULL) {
        sendReply(gEventReply, 0, @{@"browserAuth": @YES}, nil);
    }
}
- (void)closePanel:(id)sender { [self windowShouldClose:_panel]; }
- (void)applyMaskVisuals {
    NSColor *bg = _maskDarkState
        ? [NSColor colorWithRed:0.094 green:0.114 blue:0.153 alpha:1.0]
        : [NSColor colorWithRed:0.976 green:0.980 blue:0.988 alpha:1.0];
    _web.appearance = [NSAppearance appearanceNamed:_maskDarkState ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    if (@available(macOS 12.0, *)) {
        if ([_web respondsToSelector:@selector(setUnderPageBackgroundColor:)]) {
            [_web setUnderPageBackgroundColor:bg];
        }
    }
    if (!_maskView) return;
    _maskView.layer.backgroundColor = bg.CGColor;
    _maskLabel.textColor = _maskDarkState
        ? [NSColor colorWithRed:0.640 green:0.675 blue:0.740 alpha:1.0]
        : [NSColor colorWithRed:0.322 green:0.345 blue:0.400 alpha:1.0];
    if (_maskMessageState.length > 0) {
        _maskLabel.stringValue = _maskMessageState;
    }
    if (_maskVisibleState) {
        _maskView.hidden = NO;
        // Keep WKWebView at full alpha while loading Turnstile behind the opaque mask so WebKit never throttles
        // timers/rendering/IntersectionObserver; only drop alpha to 0 once origin is reached (post-verification).
        _web.alphaValue = self.challengeOriginReached ? 0.0 : 1.0;
        if (_panel && _panel.isVisible) {
            [_maskSpinner startAnimation:nil];
        }
    } else {
        [_maskSpinner stopAnimation:nil];
        _web.alphaValue = 1.0;
        _maskView.hidden = YES;
    }
}
- (void)setVerifyMask:(BOOL)visible dark:(BOOL)dark message:(NSString *)msg {
    _maskVisibleState = visible && self.panel.isVisible && !self.loginModeState && !self.showingForumConnection;
    _maskDarkState = dark;
    if (!visible) {
        _lastPostChallengeNavAt = 0.0;
    }
    if (msg.length > 0) {
        _maskMessageState = [msg copy];
    }
    [self applyMaskVisuals];
}
- (void)parkHiddenFrame {
    lindoCancelProtectedRequest(_web);
    if (_panel && _panel.isVisible) return;
    if (_web.superview) {
        [_web removeFromSuperview];
    }
    [_web setFrame:NSMakeRect(0, 0, 1, 1)];
}
- (void)hide {
    _maskVisibleState = NO;
    _loginModeState = NO;
    _showingForumConnection = NO;
    _postChallengeNavs = 0;
    _lastPostChallengeNavAt = 0.0;
    _web.alphaValue = 1.0;
    if (_maskSpinner) [_maskSpinner stopAnimation:nil];
    if (_progress) [_progress stopAnimation:nil];
    if (_maskView) _maskView.hidden = YES;
    if (_panel) {
        if (_panel.sheetParent) [_panel.sheetParent endSheet:_panel];
        [_panel orderOut:nil];
    }
    [self parkHiddenFrame];
    [self scheduleBridgeActivityIdleRelease];
}
- (void)beginBridgeActivityForRequest:(long long)request {
    if (request > 0) {
        [_activeBridgeRequests addObject:@(request)];
    }
    _activityLeaseGen += 1;
    if (!_activityToken) {
        _activityToken = [[NSProcessInfo processInfo]
            beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep
                              reason:@"Lindo active network bridge"];
    }
}
- (void)endBridgeActivityForRequest:(long long)request {
    if (request > 0) {
        [_activeBridgeRequests removeObject:@(request)];
    }
    [self scheduleBridgeActivityIdleRelease];
}
- (void)scheduleBridgeActivityIdleRelease {
    if (_activeBridgeRequests.count > 0 || (_panel && _panel.isVisible)) {
        return;
    }
    NSUInteger gen = ++_activityLeaseGen;
    __weak typeof(self) weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(5.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        LindoBridgeHost *strongSelf = weakSelf;
        if (!strongSelf) return;
        if (strongSelf.activityLeaseGen != gen) return;
        if (strongSelf.activeBridgeRequests.count > 0) return;
        if (strongSelf.panel && strongSelf.panel.isVisible) return;
        if (strongSelf.activityToken) {
            [[NSProcessInfo processInfo] endActivity:strongSelf.activityToken];
            strongSelf.activityToken = nil;
        }
    });
}
- (BOOL)windowShouldClose:(NSWindow *)sender {
    self.cancelled = YES;
    [self hide];
    if (gEventReply) {
        sendReply(gEventReply, 0, @{ @"cfVerifyEvent": @"cancelled" }, nil);
    }
    return NO;
}
- (void)show:(BOOL)dark loginMode:(BOOL)loginMode {
    [self beginBridgeActivityForRequest:0];
    self.pendingHiddenRecoveryNeutralize = NO;
    self.cancelled = NO;
    // Keep `loginModeState` strictly for genuine login/OTP flows so showing the interactive
    // verification sheet (`showingForumConnection == YES`) never disables challenge response tracking!
    self.loginModeState = loginMode;
    BOOL useInteractiveSheet = loginMode || self.showingForumConnection;
    // Both /login, OTP confirmation, and interactive forum verification need direct WebView input.
    if (useInteractiveSheet) self.maskVisibleState = NO;
    self.maskDarkState = dark;
    [self ensurePanelCreated];
    _panel.appearance = [NSAppearance appearanceNamed:dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];

    NSWindow *owner = NSApp.keyWindow;
    if (!owner || owner == _panel || [owner isKindOfClass:NSPanel.class]) {
        owner = nil;
        for (NSWindow *candidate in NSApp.orderedWindows) {
            if (candidate != _panel && candidate.isVisible && ![candidate isKindOfClass:NSPanel.class]) {
                owner = candidate;
                break;
            }
        }
    }

    [self layoutCardForMode:useInteractiveSheet dark:dark owner:owner];
    [self applyMaskVisuals];
    [NSApp activateIgnoringOtherApps:YES];

    if (_panel.isVisible) {
        [_panel makeKeyAndOrderFront:nil];
        [_panel makeFirstResponder:_web];
        if (_maskVisibleState) [_maskSpinner startAnimation:nil];
        return;
    }
    if (owner && owner != _panel && !owner.attachedSheet) {
        [owner beginSheet:_panel completionHandler:nil];
        [_panel makeFirstResponder:_web];
    } else {
        [_panel center];
        [_panel makeKeyAndOrderFront:nil];
        [_panel makeFirstResponder:_web];
    }
    if (_maskVisibleState) [_maskSpinner startAnimation:nil];
}

- (void)webView:(WKWebView *)webView didStartProvisionalNavigation:(WKNavigation *)nav {
    self.activeMainNavigation = nav;
    self.navigationError = nil;
    self.processTerminated = NO;
    self.lastMainFrameHttpStatus = 0;
    self.lastMainFrameWasCfChallenge = NO;
    self.lastMainFrameOriginCommitted = NO;
    if (_panel && _panel.isVisible) {
        [_progress startAnimation:nil];
    }
}
- (void)webView:(WKWebView *)webView didCommitNavigation:(WKNavigation *)nav {
    if (nav != self.activeMainNavigation) return;
    self.userReloading = NO;
    NSString *host = webView.URL.host ?: @"";
    if (isForumHost(host) && !self.lastMainFrameWasCfChallenge &&
        (self.lastMainFrameHttpStatus == 0 || (self.lastMainFrameHttpStatus >= 200 && self.lastMainFrameHttpStatus < 400))) {
        self.lastMainFrameOriginCommitted = YES;
    }
    if (gEventReply) {
        sendReply(gEventReply, 0, @{ @"cfVerifyEvent": @"committed" }, nil);
    }
    if (_panel && _panel.isVisible) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(450 * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
            if (!self.panel || !self.panel.isVisible) return;
            [webView evaluateJavaScript:@"Boolean(document.querySelector('meta[name=\"csrf-token\"]') || document.getElementById('data-preloaded'))"
                      completionHandler:^(id res, NSError *err) {
                if (!err && [res respondsToSelector:@selector(boolValue)] && [res boolValue]) {
                    [self.progress stopAnimation:nil];
                }
            }];
        });
    }
}
- (void)neutralizeHiddenBridgeDocument:(WKWebView *)webView {
    static NSString *const kNeutralizeJs =
        @"(function(){"
         "  try{"
         "    if(location.origin!=='https://linux.do'||location.hostname!=='linux.do')return;"
         "    var p=(location.pathname||'').toLowerCase();"
         "    if(/^\\/(?:challenge|login|session\\/otp)(?:\\/|$)/.test(p))return;"
         "    if(document.querySelector('#challenge-running,#challenge-stage,#challenge-form,.cf-turnstile,iframe[src^=\"https://challenges.cloudflare.com/\"]'))return;"
         "    if(/^(Just a moment|请稍候|Attention Required!?|Security Check)(?:\\.{3}|…|\\s*\\|\\s*Cloudflare)?$/i.test((document.title||'').trim()))return;"
         "    try{var cm=document.querySelector('meta[name=\"csrf-token\"]');var cv=cm&&cm.content||'';if(cv&&!window.__lindoIgnoreDomCsrf&&!window.__lindoCsrf){window.__lindoCsrf=cv;}}catch(_){}"
         "    try{window.stop();}catch(_){}"
         "    try{if(window.MessageBus&&typeof window.MessageBus.stop==='function'){window.MessageBus.stop();if(Array.isArray(window.MessageBus.callbacks))window.MessageBus.callbacks.length=0;}}catch(_){}"
         "    try{if(typeof document.getAnimations==='function'){document.getAnimations().forEach(function(a){try{a.cancel();}catch(_){}});}}catch(_){}"
         "    try{document.querySelectorAll('video,audio').forEach(function(m){try{if(typeof m.pause==='function')m.pause();if(m.srcObject&&typeof m.srcObject.getTracks==='function'){m.srcObject.getTracks().forEach(function(t){try{t.stop();}catch(_){}});}m.srcObject=null;m.removeAttribute('src');if(typeof m.load==='function')m.load();}catch(_){}});}catch(_){}"
         "    try{document.querySelectorAll('style:not(#__lindo_bridge_quiet),link[rel=\"stylesheet\"],link[rel=\"preload\"],link[rel=\"modulepreload\"],img,picture,video,audio,iframe,svg,script,canvas').forEach(function(el){try{if(el.tagName==='IMG'){el.removeAttribute('src');el.removeAttribute('srcset');}else if(el.tagName==='IFRAME'){el.src='about:blank';}else if(el.tagName==='LINK'){el.disabled=true;}el.remove();}catch(_){}});}catch(_){}"
         "    try{if(document.body){document.body.replaceChildren();document.body.removeAttribute('style');}if(document.documentElement){document.documentElement.removeAttribute('style');}}catch(_){}"
         "    try{var h=document.head||document.documentElement;if(h){if(!document.querySelector('meta[name=\"lindo-bridge-document\"]')){var mm=document.createElement('meta');mm.setAttribute('name','lindo-bridge-document');mm.setAttribute('content','1');h.appendChild(mm);}if(!document.getElementById('__lindo_bridge_quiet')){var ss=document.createElement('style');ss.id='__lindo_bridge_quiet';ss.textContent='*{animation:none!important;transition:none!important;}';h.appendChild(ss);}}}catch(_){}"
         "  }catch(_){}"
         "})();";
    [webView evaluateJavaScript:kNeutralizeJs completionHandler:nil];
}
- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)nav {
    if (nav != self.activeMainNavigation) return;
    if (_progress) [_progress stopAnimation:nil];
    if (gEventReply) {
        sendReply(gEventReply, 0, @{ @"cfVerifyEvent": @"finished" }, nil);
    }
    if (self.pendingHiddenRecoveryNeutralize) {
        if (_panel && _panel.isVisible) {
            self.pendingHiddenRecoveryNeutralize = NO;
        } else if (!self.lastMainFrameWasCfChallenge) {
            self.pendingHiddenRecoveryNeutralize = NO;
            NSString *host = webView.URL.host.lowercaseString ?: @"";
            NSString *path = webView.URL.path.lowercaseString ?: @"";
            BOOL protectedPath = [path isEqualToString:@"/challenge"] || [path hasPrefix:@"/challenge/"] ||
                                 [path isEqualToString:@"/login"] || [path hasPrefix:@"/login/"] ||
                                 [path isEqualToString:@"/session/otp"] || [path hasPrefix:@"/session/otp/"];
            if ([host isEqualToString:@"linux.do"] && !protectedPath) {
                [self parkHiddenFrame];
                [self neutralizeHiddenBridgeDocument:webView];
            }
        }
    }
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView {
    if (_progress) [_progress stopAnimation:nil];
    self.processTerminated = YES;
    BOOL isHidden = (!_panel || !_panel.isVisible);
    self.pendingHiddenRecoveryNeutralize = isHidden;
    if (gEventReply) {
        NSString *host = webView.URL.host ?: @"";
        NSString *path = webView.URL.path ?: @"";
        if ([path hasPrefix:@"/session/otp/"]) {
            path = @"/session/otp/<REDACTED>";
        }
        sendReply(gEventReply, 0, @{
            @"bridgeDiag": @{
                @"level": @"WARN",
                @"category": @"BRIDGE",
                @"tag": @"WebKitTerminate",
                @"summary": @"macOS WebKit 内容进程异常终止，正在后台恢复",
                @"detail": [NSString stringWithFormat:@"hidden=%@ host=%@ path=%@",
                    isHidden ? @"true" : @"false", host, path]
            }
        }, nil);
    }
    if (isHidden) {
        if (_web.superview) {
            [_web removeFromSuperview];
        }
        // Keep desktop viewport during hidden `/about` recovery so an invisible CF challenge can auto-pass;
        // `didFinishNavigation:` parks `_web` back to 1x1 once the recovered document neutralizes.
        [_web setFrame:NSMakeRect(0, 0, 1024, 700)];
    }
    NSURL *recoverUrl = [NSURL URLWithString:@"https://linux.do/about"];
    if (recoverUrl) {
        __weak typeof(self) weakSelf = self;
        lindoLoadProtectedRequest(webView, [NSURLRequest requestWithURL:recoverUrl], ^(WKNavigation *navigation, NSError *error) {
            if (navigation) weakSelf.activeMainNavigation = navigation;
            if (error && error.code != NSURLErrorCancelled) [weakSelf failNavigation:error];
        });
    }
}
- (void)failNavigation:(NSError *)error {
    if (_progress) [_progress stopAnimation:nil];
    self.pendingHiddenRecoveryNeutralize = NO;
    if ([error.domain isEqualToString:NSURLErrorDomain] && error.code == NSURLErrorCancelled) return;
    if ([error.domain isEqualToString:@"WebKitErrorDomain"] && error.code == 102) return;
    self.userReloading = NO;
    self.navigationError = error.localizedDescription ?: @"Navigation failed";
    if (!self.loginModeState && _panel && _panel.isVisible && _maskVisibleState) {
        [self setVerifyMask:YES dark:self.maskDarkState message:@"连接中断，请点右上角刷新重试"];
    }
    if (gEventReply) {
        NSString *domain = error.domain ?: @"unknown";
        NSString *host = _web.URL.host ?: @"";
        BOOL visible = (_panel && _panel.isVisible);
        sendReply(gEventReply, 0, @{
            @"cfVerifyEvent": @"failed",
            @"bridgeDiag": @{
                @"level": @"WARN",
                @"category": @"BRIDGE",
                @"tag": @"WebKitNavFail",
                @"summary": [NSString stringWithFormat:@"macOS WebKit 导航失败 (%@ code=%ld)", domain, (long)error.code],
                @"detail": [NSString stringWithFormat:@"domain=%@ code=%ld host=%@ visible=%@",
                    domain, (long)error.code, host, visible ? @"true" : @"false"]
            }
        }, nil);
    }
}
- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)nav withError:(NSError *)error {
    if (nav == self.activeMainNavigation) [self failNavigation:error];
}
- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)nav withError:(NSError *)error {
    if (nav == self.activeMainNavigation) [self failNavigation:error];
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decision {
    if (action.targetFrame && !action.targetFrame.isMainFrame) {
        BOOL allowed = lindoIsProtectedSubframeNavigation(action.request.URL);
        if (allowed) self.subframeAllowed += 1;
        else self.subframeBlocked += 1;
        decision(allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
        return;
    }
    NSURL *url = action.request.URL;
    NSString *scheme = url.scheme.lowercaseString;
    if ([scheme isEqualToString:@"discourse"] || [scheme isEqualToString:@"lindo"]) {
        self.cancelled = YES;
        [self hide];
        if (gEventReply) sendReply(gEventReply, 0, @{@"redirect": url.absoluteString, @"leftSiteWindow": @YES}, nil);
        decision(WKNavigationActionPolicyCancel);
        return;
    }
    BOOL allowed = lindoIsProtectedNavigation(url);
    // If we already displayed Turnstile and main frame is navigating back to `/challenge` (or `/` main-site fallback), cover immediately before request!
    NSString *navHost = url.host.lowercaseString ?: @"";
    NSString *navPath = url.path ?: @"";
    BOOL isPostTurnstileOriginPath = [navPath hasPrefix:@"/challenge"] || [navPath isEqualToString:@"/"] || navPath.length == 0;
    if (allowed && !self.loginModeState && !self.showingForumConnection && !self.userReloading && self.challengeInteractiveRequired && isForumHost(navHost) && isPostTurnstileOriginPath) {
        self.postChallengeNavs += 1;
        self.lastPostChallengeNavAt = NSDate.date.timeIntervalSince1970;
        [self setVerifyMask:YES dark:self.maskDarkState message:@"正在确认验证结果…"];
    }
    decision(allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationResponse:(WKNavigationResponse *)navigationResponse decisionHandler:(void (^)(WKNavigationResponsePolicy))decisionHandler {
    if (navigationResponse.isForMainFrame && [navigationResponse.response isKindOfClass:NSHTTPURLResponse.class]) {
        NSHTTPURLResponse *http = (NSHTTPURLResponse *)navigationResponse.response;
        NSString *host = http.URL.host.lowercaseString ?: @"";
        NSString *path = http.URL.path ?: @"";
        NSString *cfRaw = nil;
        for (NSString *k in http.allHeaderFields) {
            if ([k.lowercaseString isEqualToString:@"cf-mitigated"]) {
                id v = http.allHeaderFields[k];
                if ([v isKindOfClass:NSString.class]) cfRaw = [(NSString *)v lowercaseString];
                break;
            }
        }
        BOOL isCfChallenge = (cfRaw != nil && [cfRaw rangeOfString:@"challenge"].location != NSNotFound);
        self.lastMainFrameHttpStatus = http.statusCode;
        self.lastMainFrameWasCfChallenge = isCfChallenge;
        if (!self.loginModeState && isForumHost(host)) {
            if (isCfChallenge) {
                self.observedMainFrameChallenge = YES;
                self.challengeOriginReached = NO;
                self.lastMainFrameOriginCommitted = NO;
                if (_maskVisibleState && [_maskMessageState isEqualToString:@"正在确认验证结果…"] && ![self isHoldingPostChallengeMask]) {
                    [self setVerifyMask:YES dark:self.maskDarkState message:@"校验连接中…"];
                }
            } else if ([path isEqualToString:@"/challenge"] && http.statusCode == 404) {
                self.challengeOriginReached = YES;
                [self setVerifyMask:YES dark:self.maskDarkState message:@"正在确认验证结果…"];
                if (gEventReply) {
                    sendReply(gEventReply, 0, @{ @"cfVerifyEvent": @"origin404" }, nil);
                }
            } else if (http.statusCode >= 200 && http.statusCode < 400) {
                [self setVerifyMask:YES dark:self.maskDarkState message:@"正在确认验证结果…"];
                if (gEventReply) {
                    sendReply(gEventReply, 0, @{ @"cfVerifyEvent": @"forumResponse" }, nil);
                }
            } else if (http.statusCode == 404) {
                [self setVerifyMask:YES dark:self.maskDarkState message:@"正在确认验证结果…"];
            } else if (http.statusCode >= 500) {
                self.challengeOriginReached = NO;
                [self setVerifyMask:YES dark:self.maskDarkState message:@"站点临时繁忙，请点右上角刷新重试"];
            }
        }
    }
    decisionHandler(WKNavigationResponsePolicyAllow);
}

- (WKWebView *)webView:(WKWebView *)webView createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    if (!action.targetFrame && [action.request.URL.scheme.lowercaseString isEqualToString:@"https"]) {
        [webView loadRequest:action.request];
    }
    return nil;
}
- (void)webView:(WKWebView *)webView didReceiveAuthenticationChallenge:(NSURLAuthenticationChallenge *)challenge completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential * _Nullable))completionHandler {
    lindoHandleWebKitAuthChallenge(challenge, completionHandler);
}
@end

static LindoBridgeHost *gHost = nil;

static void lindoNotifyBridgeRequestCompleted(long long request) {
    if (request <= 0) return;
    if ([NSThread isMainThread]) {
        if (gHost) [gHost endBridgeActivityForRequest:request];
    } else {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (gHost) [gHost endBridgeActivityForRequest:request];
        });
    }
}

@interface LindoBrowseWindow : NSWindow
@property (weak) WKWebView *webRef;
@end
@implementation LindoBrowseWindow
- (BOOL)performKeyEquivalent:(NSEvent *)event {
    NSEventModifierFlags flags = event.modifierFlags & NSEventModifierFlagDeviceIndependentFlagsMask;
    NSString *key = event.charactersIgnoringModifiers.lowercaseString;
    if (flags == NSEventModifierFlagCommand) {
        if ([key isEqualToString:@"w"]) { [self performClose:nil]; return YES; }
        if ([key isEqualToString:@"r"]) { [self.webRef reload]; return YES; }
        if ([key isEqualToString:@"["]) { if (self.webRef.canGoBack) [self.webRef goBack]; return YES; }
        if ([key isEqualToString:@"]"]) { if (self.webRef.canGoForward) [self.webRef goForward]; return YES; }
        if ([key isEqualToString:@"x"]) return [NSApp sendAction:@selector(cut:) to:nil from:self];
        if ([key isEqualToString:@"c"]) return [NSApp sendAction:@selector(copy:) to:nil from:self];
        if ([key isEqualToString:@"v"]) return [NSApp sendAction:@selector(paste:) to:nil from:self];
        if ([key isEqualToString:@"a"]) return [NSApp sendAction:@selector(selectAll:) to:nil from:self];
        if ([key isEqualToString:@"z"]) return [NSApp sendAction:NSSelectorFromString(@"undo:") to:nil from:self];
    } else if (flags == (NSEventModifierFlagCommand | NSEventModifierFlagShift)) {
        if ([key isEqualToString:@"z"]) return [NSApp sendAction:NSSelectorFromString(@"redo:") to:nil from:self];
    }
    return [super performKeyEquivalent:event];
}
- (void)cancelOperation:(id)sender {
    [self performClose:sender];
}
@end

@interface LindoAttachmentSave : NSObject
@property NSSavePanel *panel;
@property NSURL *destination;
@property NSURL *stagedFile;
@property BOOL replacingFile;
@end

@implementation LindoAttachmentSave
@end

@interface LindoBrowseHost : NSObject <WKNavigationDelegate, WKUIDelegate, NSWindowDelegate, WKDownloadDelegate>
@property WKWebView *web;
@property LindoBrowseWindow *window;
@property NSProgressIndicator *progress;
@property NSTextField *titleLabel;
@property NSButton *backBtn;
@property NSButton *fwdBtn;
@property WKNavigation *pendingOpen;
@property BOOL pendingCompact;
@property BOOL currentCompact;
@property NSMapTable<WKDownload *, LindoAttachmentSave *> *downloads API_AVAILABLE(macos(11.3));
@property BOOL invalidated;
- (void)invalidate;
@end

@implementation LindoBrowseHost
- (instancetype)init {
    return [self initWithDataStore:WKWebsiteDataStore.defaultDataStore];
}
- (instancetype)initWithDataStore:(WKWebsiteDataStore *)store {
    self = [super init];
    if (self) {
        if (@available(macOS 11.3, *)) {
            _downloads = NSMapTable.strongToStrongObjectsMapTable;
        }
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.websiteDataStore = store;
        config.applicationNameForUserAgent = lindoSafariAppNameForUserAgent();

        NSRect initRect = NSMakeRect(0, 0, 1120, 780);
        _web = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 1120, 736) configuration:config];
        _web.navigationDelegate = self;
        _web.UIDelegate = self;
        _web.allowsBackForwardNavigationGestures = YES;
        _web.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;

        _window = [[LindoBrowseWindow alloc]
            initWithContentRect:initRect
                      styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable | NSWindowStyleMaskFullSizeContentView
                        backing:NSBackingStoreBuffered
                          defer:NO];
        _window.webRef = _web;
        _window.releasedWhenClosed = NO;
        _window.delegate = self;
        _window.titleVisibility = NSWindowTitleHidden;
        _window.titlebarAppearsTransparent = YES;
        _window.minSize = NSMakeSize(720, 520);

        NSView *root = [[NSView alloc] initWithFrame:initRect];
        root.wantsLayer = YES;
        root.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        [_web setFrame:NSMakeRect(0, 0, 1120, 736)];
        [root addSubview:_web];

        NSView *bar = [[NSView alloc] initWithFrame:NSMakeRect(0, 736, 1120, 44)];
        bar.autoresizingMask = NSViewWidthSizable | NSViewMinYMargin;

        _backBtn = [NSButton buttonWithImage:[NSImage imageWithSystemSymbolName:@"chevron.left" accessibilityDescription:@"后退"]
                                      target:self
                                      action:@selector(goBack:)];
        _backBtn.bordered = NO;
        _backBtn.frame = NSMakeRect(84, 8, 28, 28);
        _backBtn.enabled = NO;
        [bar addSubview:_backBtn];

        _fwdBtn = [NSButton buttonWithImage:[NSImage imageWithSystemSymbolName:@"chevron.right" accessibilityDescription:@"前进"]
                                     target:self
                                     action:@selector(goForward:)];
        _fwdBtn.bordered = NO;
        _fwdBtn.frame = NSMakeRect(114, 8, 28, 28);
        _fwdBtn.enabled = NO;
        [bar addSubview:_fwdBtn];

        _titleLabel = [NSTextField labelWithString:@"LINUX DO"];
        _titleLabel.textColor = NSColor.secondaryLabelColor;
        _titleLabel.font = [NSFont systemFontOfSize:12.5 weight:NSFontWeightMedium];
        _titleLabel.alignment = NSTextAlignmentCenter;
        _titleLabel.lineBreakMode = NSLineBreakByTruncatingTail;
        _titleLabel.frame = NSMakeRect(160, 13, 800, 18);
        _titleLabel.autoresizingMask = NSViewWidthSizable;
        [bar addSubview:_titleLabel];

        _progress = [[NSProgressIndicator alloc] initWithFrame:NSMakeRect(1016, 13, 16, 16)];
        _progress.style = NSProgressIndicatorStyleSpinning;
        _progress.controlSize = NSControlSizeSmall;
        _progress.displayedWhenStopped = NO;
        _progress.autoresizingMask = NSViewMinXMargin;
        [bar addSubview:_progress];

        NSButton *reload = [NSButton buttonWithImage:[NSImage imageWithSystemSymbolName:@"arrow.clockwise" accessibilityDescription:@"刷新"]
                                              target:self
                                              action:@selector(reloadPage:)];
        reload.bordered = NO;
        reload.frame = NSMakeRect(1042, 8, 28, 28);
        reload.autoresizingMask = NSViewMinXMargin;
        [bar addSubview:reload];

        NSButton *openExt = [NSButton buttonWithImage:[NSImage imageWithSystemSymbolName:@"safari" accessibilityDescription:@"在默认浏览器中打开"]
                                               target:self
                                               action:@selector(openExternal:)];
        openExt.bordered = NO;
        openExt.toolTip = @"在系统默认浏览器中打开";
        openExt.frame = NSMakeRect(1078, 8, 28, 28);
        openExt.autoresizingMask = NSViewMinXMargin;
        [bar addSubview:openExt];

        [root addSubview:bar];
        _window.contentView = root;
    }
    return self;
}

- (void)syncNavState {
    _backBtn.enabled = _web.canGoBack;
    _fwdBtn.enabled = _web.canGoForward;
    NSString *pageTitle = _web.title;
    NSString *host = _web.URL.host ?: @"linux.do";
    if (pageTitle.length > 0) {
        _titleLabel.stringValue = [NSString stringWithFormat:@"%@ · %@", pageTitle, host];
    } else {
        _titleLabel.stringValue = host;
    }
}

- (void)goBack:(id)sender { if (_web.canGoBack) [_web goBack]; }
- (void)goForward:(id)sender { if (_web.canGoForward) [_web goForward]; }
- (void)reloadPage:(id)sender { [_web reload]; }
- (void)openExternal:(id)sender {
    NSURL *u = _web.URL;
    if (u) [[NSWorkspace sharedWorkspace] openURL:u];
}

- (void)openUrl:(NSURL *)url dark:(BOOL)dark compact:(BOOL)compact {
    NSColor *bg = dark
        ? [NSColor colorWithRed:0.063 green:0.071 blue:0.090 alpha:1.0]
        : [NSColor colorWithRed:0.97 green:0.975 blue:0.985 alpha:1.0];
    _window.appearance = [NSAppearance appearanceNamed:dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    _window.contentView.layer.backgroundColor = bg.CGColor;
    if (@available(macOS 12.0, *)) {
        if ([_web respondsToSelector:@selector(setUnderPageBackgroundColor:)]) {
            [_web setUnderPageBackgroundColor:bg];
        }
    }
    _pendingCompact = compact;
    _titleLabel.stringValue = url.host ?: @"linux.do";
    // Attachment responses never commit a document. Keep the previous page in the
    // background until the requested navigation actually has a page to present.
    __weak LindoBrowseHost *weakSelf = self;
    lindoLoadProtectedRequest(_web, [NSURLRequest requestWithURL:url], ^(WKNavigation *navigation, NSError *error) {
        LindoBrowseHost *browser = weakSelf;
        if (!browser) return;
        if (error) {
            if (error.code != NSURLErrorCancelled) {
                [browser reportError:@"页面暂时无法打开" detail:error.localizedDescription];
            }
            return;
        }
        browser.pendingOpen = navigation;
    });
}
- (void)presentPage {
    BOOL modeChanged = (_currentCompact != _pendingCompact);
    _currentCompact = _pendingCompact;
    _window.minSize = _currentCompact ? NSMakeSize(380, 520) : NSMakeSize(720, 520);
    if (!_window.isVisible || modeChanged) {
        NSScreen *screen = NSScreen.mainScreen;
        if (screen) {
            NSRect vis = screen.visibleFrame;
            CGFloat w = _currentCompact
                ? MIN(460.0, MAX(380.0, vis.size.width * 0.92))
                : MIN(1160.0, MAX(820.0, vis.size.width * 0.80));
            CGFloat h = _currentCompact
                ? MIN(680.0, MAX(520.0, vis.size.height * 0.86))
                : MIN(820.0, MAX(580.0, vis.size.height * 0.84));
            [_window setFrame:NSMakeRect(
                vis.origin.x + (vis.size.width - w) * 0.5,
                vis.origin.y + (vis.size.height - h) * 0.5,
                w,
                h
            ) display:YES];
        } else {
            [_window center];
        }
    }
    [NSApp activateIgnoringOtherApps:YES];
    [_window makeKeyAndOrderFront:nil];
    [_window makeFirstResponder:_web];
}

- (void)webView:(WKWebView *)webView didStartProvisionalNavigation:(WKNavigation *)nav {
    [_progress startAnimation:nil];
    [self syncNavState];
}
- (void)parkWebViewToBlankIfNoDownloads {
    lindoCancelProtectedRequest(_web);
    BOOL hasActiveDownloads = NO;
    if (@available(macOS 11.3, *)) {
        hasActiveDownloads = (_downloads.count > 0);
    }
    if (hasActiveDownloads) return;
    [_progress stopAnimation:nil];
    [_web stopLoading];
    NSString *cur = _web.URL.absoluteString ?: @"";
    if (![cur isEqualToString:@"about:blank"]) {
        [_web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:@"about:blank"]]];
    }
}
- (void)windowWillClose:(NSNotification *)notification {
    _pendingOpen = nil;
    // Unload closed in-app Chat / Red Envelope / Connect SPAs so hidden Discourse pages do not burn CPU.
    [self parkWebViewToBlankIfNoDownloads];
}
- (void)webView:(WKWebView *)webView didCommitNavigation:(WKNavigation *)nav {
    if (!_invalidated && nav == _pendingOpen) {
        _pendingOpen = nil;
        [self presentPage];
    }
    [self syncNavState];
}
- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)nav {
    [_progress stopAnimation:nil];
    [self syncNavState];
}
- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)nav withError:(NSError *)error {
    [_progress stopAnimation:nil];
    [self syncNavState];
}
- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)nav withError:(NSError *)error {
    [_progress stopAnimation:nil];
    if (nav == _pendingOpen) {
        _pendingOpen = nil;
        BOOL cancelled = [error.domain isEqual:NSURLErrorDomain] && error.code == NSURLErrorCancelled;
        BOOL handledByPolicy = error.code == 102 &&
            ([error.domain isEqual:@"WebKitErrorDomain"] || [error.domain isEqual:WKErrorDomain]);
        if (!cancelled && !handledByPolicy) [self reportError:@"链接未能打开" detail:error.localizedDescription];
    }
    [self syncNavState];
}
- (void)reportError:(NSString *)title detail:(NSString *)detail {
    if (_invalidated) return;
    NSAlert *alert = [NSAlert new];
    alert.messageText = title;
    alert.informativeText = detail ?: @"请稍后重试。";
    [alert addButtonWithTitle:@"好"];
    if (NSApp.keyWindow) [alert beginSheetModalForWindow:NSApp.keyWindow completionHandler:nil];
    else [alert runModal];
}
- (void)presentSavePanel:(NSSavePanel *)panel completion:(void (^)(NSURL *))completion {
    void (^finish)(NSModalResponse) = ^(NSModalResponse result) {
        completion(result == NSModalResponseOK ? panel.URL : nil);
    };
    NSWindow *parent = NSApp.mainWindow;
    if (parent.isVisible) [panel beginSheetModalForWindow:parent completionHandler:finish];
    else [panel beginWithCompletionHandler:finish];
}
- (void)revealFile:(NSURL *)url {
    [[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:@[url]];
}
- (void)invalidate {
    _invalidated = YES;
    _pendingOpen = nil;
    [_web stopLoading];
    if (@available(macOS 11.3, *)) {
        for (WKDownload *download in _downloads.keyEnumerator.allObjects) {
            download.delegate = nil;
            LindoAttachmentSave *save = [_downloads objectForKey:download];
            if (save.panel) {
                [save.panel cancel:nil];
            } else {
                NSURL *stage = save.stagedFile;
                [download cancel:^(__unused NSData *resumeData) {
                    if (stage) [NSFileManager.defaultManager removeItemAtURL:stage.URLByDeletingLastPathComponent error:nil];
                }];
            }
        }
        [_downloads removeAllObjects];
    }
    [_window close];
}
- (void)webView:(WKWebView *)webView decidePolicyForNavigationResponse:(WKNavigationResponse *)nav
    decisionHandler:(void (^)(WKNavigationResponsePolicy))decision {
    NSHTTPURLResponse *http = [nav.response isKindOfClass:NSHTTPURLResponse.class] ? (id)nav.response : nil;
    NSString *disposition = [[[[http valueForHTTPHeaderField:@"Content-Disposition"] componentsSeparatedByString:@";"] firstObject]
        stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
    NSString *mime = nav.response.MIMEType.lowercaseString;
    BOOL attachment = [disposition.lowercaseString isEqual:@"attachment"] || !nav.canShowMIMEType ||
        [mime isEqual:@"application/zip"] || [mime isEqual:@"application/x-zip-compressed"] ||
        [mime isEqual:@"application/octet-stream"];
    if (!nav.isForMainFrame || !http || !attachment) {
        decision(WKNavigationResponsePolicyAllow);
        return;
    }
    if (_invalidated || http.statusCode < 200 || http.statusCode >= 300) {
        decision(WKNavigationResponsePolicyCancel);
        if (!_invalidated) [self reportError:@"文件未能下载" detail:[NSString stringWithFormat:@"站点返回 HTTP %ld。请检查链接是否仍然有效。", (long)http.statusCode]];
        return;
    }
    if (@available(macOS 11.3, *)) {
        decision(WKNavigationResponsePolicyDownload);
    } else {
        decision(WKNavigationResponsePolicyCancel);
        NSAlert *alert = [NSAlert new];
        alert.messageText = @"请使用默认浏览器下载文件";
        alert.informativeText = @"当前 macOS 版本的内置网页窗口不支持附件下载。";
        [alert addButtonWithTitle:@"在浏览器打开"];
        [alert addButtonWithTitle:@"取消"];
        if ([alert runModal] == NSAlertFirstButtonReturn) [NSWorkspace.sharedWorkspace openURL:http.URL];
    }
}
- (void)webView:(WKWebView *)webView navigationResponse:(WKNavigationResponse *)response
    didBecomeDownload:(WKDownload *)download API_AVAILABLE(macos(11.3)) {
    if (_invalidated) { [download cancel:nil]; return; }
    download.delegate = self;
}
- (void)download:(WKDownload *)download decideDestinationUsingResponse:(NSURLResponse *)response
    suggestedFilename:(NSString *)suggestedFilename completionHandler:(void (^)(NSURL *))completion API_AVAILABLE(macos(11.3)) {
    if (_invalidated) { completion(nil); return; }
    NSString *name = [[suggestedFilename.lastPathComponent componentsSeparatedByCharactersInSet:
        [NSCharacterSet characterSetWithCharactersInString:@":\\/"]] componentsJoinedByString:@"_"];
    name = [[name componentsSeparatedByCharactersInSet:NSCharacterSet.controlCharacterSet] componentsJoinedByString:@"_"];
    if (!name.length || [name hasPrefix:@"."] || [name lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 240) name = @"download";
    LindoAttachmentSave *save = [LindoAttachmentSave new];
    save.panel = [NSSavePanel savePanel];
    save.panel.nameFieldStringValue = name;
    save.panel.canCreateDirectories = YES;
    [_downloads setObject:save forKey:download];
    [self presentSavePanel:save.panel completion:^(NSURL *destination) {
        save.panel = nil;
        if (!destination || self.invalidated || [self.downloads objectForKey:download] != save) {
            [self.downloads removeObjectForKey:download];
            completion(nil);
            return;
        }
        NSFileManager *fm = NSFileManager.defaultManager;
        save.destination = destination;
        // The save panel handles the user's overwrite confirmation. Keep the existing
        // file intact until WebKit has finished downloading on the same volume.
        BOOL isDirectory = NO;
        save.replacingFile = [fm fileExistsAtPath:destination.path isDirectory:&isDirectory] && !isDirectory;
        NSError *error = nil;
        NSURL *temp = [fm URLForDirectory:NSItemReplacementDirectory inDomain:NSUserDomainMask
                        appropriateForURL:destination.URLByDeletingLastPathComponent create:YES error:&error];
        if (!temp) {
            [self.downloads removeObjectForKey:download];
            completion(nil);
            [self reportError:@"无法准备保存位置" detail:error.localizedDescription];
            return;
        }
        save.stagedFile = [temp URLByAppendingPathComponent:name isDirectory:NO];
        completion(save.stagedFile);
    }];
}
- (void)downloadDidFinish:(WKDownload *)download API_AVAILABLE(macos(11.3)) {
    LindoAttachmentSave *save = [_downloads objectForKey:download];
    if (!save.stagedFile) return;
    [_downloads removeObjectForKey:download];
    NSFileManager *fm = NSFileManager.defaultManager;
    NSError *error = nil;
    BOOL saved;
    BOOL isDirectory = NO;
    if (save.replacingFile && [fm fileExistsAtPath:save.destination.path isDirectory:&isDirectory] && !isDirectory) {
        saved = [fm replaceItemAtURL:save.destination withItemAtURL:save.stagedFile backupItemName:nil
                             options:NSFileManagerItemReplacementUsingNewMetadataOnly resultingItemURL:NULL error:&error];
    } else {
        saved = [fm moveItemAtURL:save.stagedFile toURL:save.destination error:&error];
    }
    [fm removeItemAtURL:save.stagedFile.URLByDeletingLastPathComponent error:nil];
    if (saved) [self revealFile:save.destination];
    else [self reportError:@"文件未能保存" detail:error.localizedDescription];
    if (!_window.isVisible) {
        [self parkWebViewToBlankIfNoDownloads];
    }
}
- (void)download:(WKDownload *)download didFailWithError:(NSError *)error resumeData:(NSData *)resumeData API_AVAILABLE(macos(11.3)) {
    LindoAttachmentSave *save = [_downloads objectForKey:download];
    if (!save) return;
    [_downloads removeObjectForKey:download];
    [save.panel cancel:nil];
    if (save.stagedFile) [NSFileManager.defaultManager removeItemAtURL:save.stagedFile.URLByDeletingLastPathComponent error:nil];
    if (![error.domain isEqual:NSURLErrorDomain] || error.code != NSURLErrorCancelled)
        [self reportError:@"下载未完成" detail:error.localizedDescription];
    if (!_window.isVisible) {
        [self parkWebViewToBlankIfNoDownloads];
    }
}
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decision {
    if (action.targetFrame && !action.targetFrame.isMainFrame) {
        decision(lindoIsProtectedSubframeNavigation(action.request.URL) ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
        return;
    }
    NSURL *url = action.request.URL;
    NSString *scheme = url.scheme.lowercaseString;
    if ([scheme isEqualToString:@"discourse"] || [scheme isEqualToString:@"lindo"]) {
        if (gEventReply) sendReply(gEventReply, 0, @{@"redirect": url.absoluteString}, nil);
        _pendingOpen = nil;
        [_window orderOut:nil];
        [self parkWebViewToBlankIfNoDownloads];
        decision(WKNavigationActionPolicyCancel);
        return;
    }
    decision(lindoIsProtectedNavigation(url) ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (WKWebView *)webView:(WKWebView *)webView createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    if (!action.targetFrame && action.request.URL) {
        [webView loadRequest:action.request];
    }
    return nil;
}
- (void)webView:(WKWebView *)webView didReceiveAuthenticationChallenge:(NSURLAuthenticationChallenge *)challenge completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential * _Nullable))completionHandler {
    lindoHandleWebKitAuthChallenge(challenge, completionHandler);
}
@end

static LindoBrowseHost *gBrowser = nil;

static id gFeatNear60Fps = nil;
static id gFeatCustomFrameRate = nil;
static BOOL gHighRefreshFeaturesResolved = NO;

static void resolveHighRefreshFeatureRefs(void) {
    if (gHighRefreshFeaturesResolved) return;
    gHighRefreshFeaturesResolved = YES;
    SEL featSel = NSSelectorFromString(@"_features");
    if (![WKPreferences respondsToSelector:featSel]) return;
    #pragma clang diagnostic push
    #pragma clang diagnostic ignored "-Warc-performSelector-leaks"
    NSArray *features = [WKPreferences performSelector:featSel];
    for (id feat in features) {
        NSString *key = [feat valueForKey:@"key"];
        if ([key isEqualToString:@"PreferPageRenderingUpdatesNear60FPSEnabled"]) {
            gFeatNear60Fps = feat;
        } else if ([key isEqualToString:@"WebAnimationsCustomFrameRateEnabled"]) {
            gFeatCustomFrameRate = feat;
        }
    }
    #pragma clang diagnostic pop
}

static BOOL isWebKitFeatureEnabled(WKPreferences *prefs, id feat, BOOL fallback) {
    if (!prefs || !feat) return fallback;
    SEL getSel = NSSelectorFromString(@"_isEnabledForFeature:");
    if (![prefs respondsToSelector:getSel]) return fallback;
    NSMethodSignature *sig = [prefs methodSignatureForSelector:getSel];
    if (!sig) return fallback;
    NSInvocation *inv = [NSInvocation invocationWithMethodSignature:sig];
    inv.target = prefs;
    inv.selector = getSel;
    id featVar = feat;
    [inv setArgument:&featVar atIndex:2];
    [inv invoke];
    BOOL enabled = fallback;
    [inv getReturnValue:&enabled];
    return enabled;
}

static void setWebKitFeatureEnabled(WKPreferences *prefs, id feat, BOOL enable) {
    if (!prefs || !feat) return;
    SEL setSel = NSSelectorFromString(@"_setEnabled:forFeature:");
    if (![prefs respondsToSelector:setSel]) return;
    NSMethodSignature *sig = [prefs methodSignatureForSelector:setSel];
    if (!sig) return;
    NSInvocation *inv = [NSInvocation invocationWithMethodSignature:sig];
    inv.target = prefs;
    inv.selector = setSel;
    id featVar = feat;
    [inv setArgument:&enable atIndex:2];
    [inv setArgument:&featVar atIndex:3];
    [inv invoke];
}

static void unlockHighRefreshRateForWebView(WKWebView *wv) {
    if (!wv) return;
    WKPreferences *prefs = wv.configuration.preferences;
    if (!prefs) return;
    resolveHighRefreshFeatureRefs();
    if (gFeatNear60Fps && isWebKitFeatureEnabled(prefs, gFeatNear60Fps, YES)) {
        setWebKitFeatureEnabled(prefs, gFeatNear60Fps, NO);
    }
    if (gFeatCustomFrameRate && !isWebKitFeatureEnabled(prefs, gFeatCustomFrameRate, NO)) {
        setWebKitFeatureEnabled(prefs, gFeatCustomFrameRate, YES);
    }
}

static WKWebView *findFirstWKWebView(NSView *view) {
    if (!view) return nil;
    if ([view isKindOfClass:[WKWebView class]]) {
        return (WKWebView *)view;
    }
    for (NSView *sub in view.subviews) {
        WKWebView *found = findFirstWKWebView(sub);
        if (found) return found;
    }
    return nil;
}

static void unlockAllAppWebViews(void) {
    for (NSWindow *win in [NSApp windows]) {
        // Never unlock 144Hz/240Hz display updates on the hidden background network bridge panel (`gHost.panel`)!
        if (gHost && win == gHost.panel) continue;
        // Guarantee background clicks/drags never initiate AppKit window moves during screenshot selection!
        win.movableByWindowBackground = NO;
        WKWebView *wv = findFirstWKWebView(win.contentView);
        if (wv) {
            unlockHighRefreshRateForWebView(wv);
        }
    }
    if (gBrowser && gBrowser.web) unlockHighRefreshRateForWebView(gBrowser.web);
}

static void registerDefaultUrlSchemesForCurrentBundle(void) {
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        NSBundle *mainBundle = [NSBundle mainBundle];
        NSURL *bundleUrl = mainBundle.bundleURL;
        if (bundleUrl && [bundleUrl.path hasSuffix:@".app"]) {
            LSRegisterURL((__bridge CFURLRef)bundleUrl, true);
        }
        NSString *bundleId = mainBundle.bundleIdentifier;
        if (bundleId.length > 0) {
            #pragma clang diagnostic push
            #pragma clang diagnostic ignored "-Wdeprecated-declarations"
            LSSetDefaultHandlerForURLScheme(CFSTR("discourse"), (__bridge CFStringRef)bundleId);
            LSSetDefaultHandlerForURLScheme(CFSTR("lindo"), (__bridge CFStringRef)bundleId);
            #pragma clang diagnostic pop
        }
    });
}

__attribute__((visibility("default"))) void lindo_bridge_enable_high_refresh(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        registerDefaultUrlSchemesForCurrentBundle();
        unlockAllAppWebViews();
    });
}

static void purgeSharedStorageAuthCookies(BOOL includePendingOAuth) {
    NSHTTPCookieStorage *shared = [NSHTTPCookieStorage sharedHTTPCookieStorage];
    NSArray<NSHTTPCookie *> *all = [shared.cookies copy];
    NSSet<NSString *> *authNames = includePendingOAuth
        ? [NSSet setWithObjects:@"_t", @"_forum_session", @"authentication_data", @"_rt", nil]
        : [NSSet setWithObjects:@"_t", @"_forum_session", nil];
    for (NSHTTPCookie *c in all) {
        NSString *dom = [c.domain hasPrefix:@"."] ? [c.domain substringFromIndex:1] : c.domain;
        if ([ dom.lowercaseString isEqualToString:@"linux.do"] && [authNames containsObject:c.name]) {
            [shared deleteCookie:c];
        }
    }
}



static NSHTTPCookie *makeHostOnlyForumCookie(NSString *name, NSString *value, BOOL persistent) {
    if (!name.length || !value.length) return nil;
    NSURL *originUrl = [NSURL URLWithString:@"https://linux.do/"];
    NSString *maxAgePart = persistent ? @"; Max-Age=5184000" : @"";
    NSString *header = [NSString stringWithFormat:@"%@=%@; Path=/%@; Secure; HttpOnly; SameSite=Lax", name, value, maxAgePart];
    NSArray<NSHTTPCookie *> *parsed = [NSHTTPCookie cookiesWithResponseHeaderFields:@{@"Set-Cookie": header} forURL:originUrl];
    if (parsed.count > 0) {
        return parsed.firstObject;
    }
    // Fallback without NSHTTPCookieDomain so Foundation infers host-only from OriginURL
    NSMutableDictionary *props = [NSMutableDictionary dictionaryWithDictionary:@{
        NSHTTPCookieName: name,
        NSHTTPCookieValue: value,
        NSHTTPCookieOriginURL: originUrl,
        NSHTTPCookiePath: @"/",
        NSHTTPCookieSecure: @"TRUE",
        @"HttpOnly": @"TRUE"
    }];
    if (persistent) {
        props[NSHTTPCookieExpires] = [NSDate dateWithTimeIntervalSinceNow:86400 * 60];
    }
    return [NSHTTPCookie cookieWithProperties:props];
}

__attribute__((visibility("default"))) void lindo_bridge_set_event_callback(LindoBridgeReply callback) {
    gEventReply = callback;
}

// Tauri preview builds can override both fields without changing Cargo.toml.
// Copy once so the pointer exported to Rust remains valid for the process lifetime.
__attribute__((visibility("default"))) const char *lindo_network_build_id(void) {
    static const char *buildId;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        NSDictionary *info = NSBundle.mainBundle.infoDictionary;
        NSString *version = info[@"CFBundleShortVersionString"];
        NSString *build = info[@"CFBundleVersion"];
        if (version.length && build.length) {
            buildId = strdup([NSString stringWithFormat:@"%@|%@", version, build].UTF8String);
        }
    });
    return buildId;
}

// On a cold persistent profile getAllCookies can return an empty array until WebKit
// opens its on-disk store. Wait for a local cookie query before either sweeping
// clearance or falling back to a saved _t. No document or network request is needed.
static void prepareBridgeCookieStore(WKWebsiteDataStore *dataStore, dispatch_block_t ready) {
    static __weak WKWebsiteDataStore *prepared;
    if (prepared == dataStore) {
        ready();
        return;
    }
    [dataStore fetchDataRecordsOfTypes:[NSSet setWithObject:WKWebsiteDataTypeCookies]
                     completionHandler:^(NSArray<WKWebsiteDataRecord *> *records) {
        (void)records;
        prepared = dataStore;
        ready();
    }];
}

// Account changes and cookie reads may run before the background "init" command.
static void readBridgeCookies(WKWebsiteDataStore *data, void (^done)(NSArray<NSHTTPCookie *> *)) {
    prepareBridgeCookieStore(data, ^{
        [data.httpCookieStore getAllCookies:done];
    });
}

static void deleteBridgeCookies(WKWebsiteDataStore *data, BOOL (^matches)(NSHTTPCookie *), dispatch_block_t done) {
    readBridgeCookies(data, ^(NSArray<NSHTTPCookie *> *cookies) {
        dispatch_group_t group = dispatch_group_create();
        for (NSHTTPCookie *cookie in cookies) {
            if (!matches(cookie)) continue;
            dispatch_group_enter(group);
            [data.httpCookieStore deleteCookie:cookie completionHandler:^{ dispatch_group_leave(group); }];
        }
        dispatch_group_notify(group, dispatch_get_main_queue(), done);
    });
}

static void clearForumClearance(WKWebsiteDataStore *data, dispatch_block_t done) {
    deleteBridgeCookies(data, ^BOOL(NSHTTPCookie *cookie) {
        NSString *domain = cookie.domain.lowercaseString;
        return [cookie.name isEqualToString:@"cf_clearance"] &&
            ([domain isEqualToString:@"linux.do"] || [domain isEqualToString:@".linux.do"]);
    }, done);
}

static void clearAccountSubdomains(WKWebsiteDataStore *data, dispatch_block_t done) {
    deleteBridgeCookies(data, ^BOOL(NSHTTPCookie *cookie) {
        return isEcosystemSubdomain(cookie.domain);
    }, done);
}

__attribute__((visibility("default"))) void lindo_bridge_command(long long request, const char *raw, LindoBridgeReply callback) {
    NSString *input = raw ? [NSString stringWithUTF8String:raw] : @"{}";
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!gHost) gHost = [LindoBridgeHost new];
        [gHost beginBridgeActivityForRequest:request];
        NSDictionary *c = [NSJSONSerialization JSONObjectWithData:[input dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
        NSString *method = c[@"method"] ?: @"";
        NSDictionary *p = c[@"params"] ?: @{};
        WKWebsiteDataStore *dataStore = gHost.web.configuration.websiteDataStore;
        WKHTTPCookieStore *store = dataStore.httpCookieStore;

        if ([method isEqualToString:@"init"]) {
            gHost.cancelled = NO;
            registerDefaultUrlSchemesForCurrentBundle();
            purgeSharedStorageAuthCookies(NO);
            unlockAllAppWebViews();
            installNetworkPathMonitorOnce();
            prepareBridgeCookieStore(dataStore, ^{
                sendReply(callback, request, @{}, nil);
            });
        } else if ([method isEqualToString:@"resetAccountBrowser"]) {
            [gBrowser invalidate];
            gBrowser = nil;
            clearAccountSubdomains(dataStore, ^{ sendReply(callback, request, @{}, nil); });
        } else if ([method isEqualToString:@"openBrowser"]) {
            NSURL *url = [NSURL URLWithString:p[@"url"] ?: @""];
            BOOL valid = [url.scheme isEqualToString:@"https"] && isForumHost(url.host);
            if (!valid) {
                sendReply(callback, request, nil, @"Invalid browser URL");
                return;
            }
            if (!gBrowser) gBrowser = [LindoBrowseHost new];
            [gBrowser openUrl:url dark:[p[@"dark"] boolValue] compact:[p[@"compact"] boolValue]];
            sendReply(callback, request, @{}, nil);
        } else if ([method isEqualToString:@"show"]) {
            gHost.showingForumConnection = [p[@"forumConnection"] boolValue];
            [gHost show:[p[@"dark"] boolValue] loginMode:[p[@"login"] boolValue]];
            sendReply(callback, request, @{}, nil);
        } else if ([method isEqualToString:@"hide"]) {
            [gHost hide];
            sendReply(callback, request, @{}, nil);
        } else if ([method isEqualToString:@"parkHiddenFrame"]) {
            [gHost parkHiddenFrame];
            sendReply(callback, request, @{}, nil);
        } else if ([method isEqualToString:@"setVerifyMask"]) {
            BOOL visible = [p[@"visible"] boolValue];
            BOOL dark = p[@"dark"] ? [p[@"dark"] boolValue] : YES;
            NSString *msg = [p[@"message"] isKindOfClass:NSString.class] ? p[@"message"] : @"校验连接中…";
            [gHost setVerifyMask:visible dark:dark message:msg];
            sendReply(callback, request, @{}, nil);
        } else if ([method isEqualToString:@"status"]) {
            sendReply(callback, request, @{
                @"cancelled": @(gHost.cancelled),
                @"loading": @(gHost.web.loading),
                @"processTerminated": @(gHost.processTerminated),
                @"origin404": @(gHost.challengeOriginReached),
                @"interactiveRequired": @(gHost.challengeInteractiveRequired),
                @"mainFrameStatus": @(gHost.lastMainFrameHttpStatus),
                @"mainFrameChallenge": @(gHost.lastMainFrameWasCfChallenge),
                @"observedMainFrameChallenge": @(gHost.observedMainFrameChallenge),
                @"subframeAllowed": @(gHost.subframeAllowed),
                @"subframeBlocked": @(gHost.subframeBlocked),
                @"originCommitted": @(gHost.lastMainFrameOriginCommitted),
                @"userReloading": @(gHost.userReloading),
                @"reloadEpoch": @(gHost.reloadEpoch),
                @"postChallengeNavs": @(gHost.postChallengeNavs),
                @"maskVisible": @(gHost.maskVisibleState),
                @"maskMessage": gHost.maskMessageState ?: @"",
                @"bridgeUa": lindoFullSafariUserAgent(),
                @"error": gHost.navigationError ?: @""
            }, nil);
        } else if ([method isEqualToString:@"setDockBadge"]) {
            NSString *label = [p[@"label"] isKindOfClass:NSString.class] ? p[@"label"] : @"";
            [NSApp.dockTile setBadgeLabel:label.length > 0 ? label : nil];
            sendReply(callback, request, @{}, nil);
        } else if ([method isEqualToString:@"navigate"]) {
            NSURL *url = [NSURL URLWithString:p[@"url"] ?: @""];
            BOOL valid = ([url.scheme isEqualToString:@"https"] && isForumHost(url.host)) ||
                         [url.absoluteString isEqualToString:@"about:blank"];
            if (!valid) {
                sendReply(callback, request, nil, @"Invalid navigation target");
                return;
            }
            gHost.cancelled = NO;
            gHost.pendingHiddenRecoveryNeutralize = NO;
            gHost.navigationError = nil;
            gHost.activeMainNavigation = nil;
            gHost.observedMainFrameChallenge = NO;
            gHost.subframeAllowed = 0;
            gHost.subframeBlocked = 0;
            gHost.processTerminated = NO;
            gHost.challengeOriginReached = NO;
            gHost.challengeInteractiveRequired = NO;
            gHost.lastMainFrameHttpStatus = 0;
            gHost.lastMainFrameWasCfChallenge = NO;
            gHost.lastMainFrameOriginCommitted = NO;
            gHost.postChallengeNavs = 0;
            gHost.lastPostChallengeNavAt = 0.0;
            gHost.userReloading = [url.path hasPrefix:@"/challenge"];
            if ([url.path hasPrefix:@"/login"] || [url.path hasPrefix:@"/session/otp/"]) {
                gHost.loginModeState = YES;
            } else if ([url.path hasPrefix:@"/challenge"]) {
                gHost.loginModeState = NO;
            }
            if (!gHost.panel || !gHost.panel.isVisible) {
                if ([url.absoluteString isEqualToString:@"about:blank"]) {
                    [gHost parkHiddenFrame];
                } else {
                    if (gHost.web.superview) {
                        [gHost.web removeFromSuperview];
                    }
                    [gHost.web setFrame:NSMakeRect(0, 0, 1024, 700)];
                }
            }
            lindoLoadProtectedRequest(gHost.web, [NSURLRequest requestWithURL:url],
                ^(WKNavigation *navigation, NSError *error) {
                if (navigation) gHost.activeMainNavigation = navigation;
                if (error && error.code != NSURLErrorCancelled) [gHost failNavigation:error];
                sendReply(callback, request, error ? nil : @{}, error.localizedDescription);
            });
        } else if ([method isEqualToString:@"evaluate"]) {
            NSString *body = [NSString stringWithFormat:@"return await (%@);", p[@"script"] ?: @"null"];
            BOOL isolated = [p[@"isolated"] boolValue];
            WKContentWorld *world = isolated ? WKContentWorld.defaultClientWorld : WKContentWorld.pageWorld;
            [gHost.web callAsyncJavaScript:body
                                 arguments:@{}
                                   inFrame:nil
                            inContentWorld:world
                         completionHandler:^(id result, NSError *error) {
                NSString *failure = nil;
                if (error) {
                    NSString *jsMsg = error.userInfo[@"WKJavaScriptExceptionMessage"];
                    failure = jsMsg.length > 0
                        ? [NSString stringWithFormat:@"WebKit JS exception (%@:%ld): %@", error.domain, (long)error.code, jsMsg]
                        : [NSString stringWithFormat:@"WebKit operation failed (%@:%ld)", error.domain, (long)error.code];
                }
                sendReply(callback, request, result, failure);
            }];
        } else if ([method isEqualToString:@"cookies"]) {
            purgeSharedStorageAuthCookies(NO);
            readBridgeCookies(dataStore, ^(NSArray<NSHTTPCookie *> *cookies) {
                NSMutableArray *result = [NSMutableArray new];
                for (NSHTTPCookie *cookie in cookies) {
                    NSString *domain = [cookie.domain hasPrefix:@"."] ? [cookie.domain substringFromIndex:1] : cookie.domain;
                    if (isForumHost(domain)) {
                        BOOL hostOnly = ![cookie.domain hasPrefix:@"."];
                        [result addObject:@{
                            @"name": cookie.name,
                            @"value": cookie.value,
                            @"domain": cookie.domain,
                            @"path": cookie.path,
                            @"hostOnly": @(hostOnly)
                        }];
                    }
                }
                sendReply(callback, request, @{@"cookies": result}, nil);
            });
        } else if ([method isEqualToString:@"setCookies"]) {
            purgeSharedStorageAuthCookies(NO);
            NSArray<NSDictionary *> *incoming = [p[@"cookies"] isKindOfClass:NSArray.class] ? p[@"cookies"] : @[];
            NSMutableSet<NSString *> *targetNames = [NSMutableSet new];
            NSMutableArray<NSHTTPCookie *> *canonicalCookies = [NSMutableArray new];
            for (NSDictionary *item in incoming) {
                NSString *name = item[@"name"];
                NSString *val = item[@"value"];
                // Site-owned Cloudflare cookies remain 100% managed by WKHTTPCookieStore; never delete or synthesize them.
                if (![name isEqual:@"_t"] && ![name isEqual:@"_forum_session"]) continue;
                if (![val isKindOfClass:NSString.class] || !val.length) continue;
                BOOL persistent = [name isEqualToString:@"_t"];
                NSHTTPCookie *cookie = makeHostOnlyForumCookie(name, val, persistent);
                if (cookie) {
                    [targetNames addObject:name];
                    [canonicalCookies addObject:cookie];
                }
            }
            if (!canonicalCookies.count) {
                sendReply(callback, request, @{}, nil);
                return;
            }
            // 1. Insert canonical host-only Discourse session cookies FIRST (atomic in-place replacement; ZERO empty-_t window for concurrent fetch!).
            dispatch_group_t setGroup = dispatch_group_create();
            for (NSHTTPCookie *cookie in canonicalCookies) {
                dispatch_group_enter(setGroup);
                [store setCookie:cookie completionHandler:^{ dispatch_group_leave(setGroup); }];
            }
            dispatch_group_notify(setGroup, dispatch_get_main_queue(), ^{
                // 2. Prune ONLY non-canonical variants (`.linux.do` dot-domain or non-`/` path) while keeping the canonical host-only entry intact.
                readBridgeCookies(dataStore, ^(NSArray<NSHTTPCookie *> *existing) {
                    dispatch_group_t delGroup = dispatch_group_create();
                    BOOL deletedAny = NO;
                    for (NSHTTPCookie *c in existing) {
                        NSString *dom = [c.domain hasPrefix:@"."] ? [c.domain substringFromIndex:1] : c.domain;
                        BOOL isNonCanonical = [c.domain hasPrefix:@"."] || ![c.path isEqualToString:@"/"];
                        if ([dom.lowercaseString isEqualToString:@"linux.do"] && [targetNames containsObject:c.name] && isNonCanonical) {
                            deletedAny = YES;
                            dispatch_group_enter(delGroup);
                            [store deleteCookie:c completionHandler:^{ dispatch_group_leave(delGroup); }];
                        }
                    }
                    dispatch_group_notify(delGroup, dispatch_get_main_queue(), ^{
                        purgeSharedStorageAuthCookies(NO);
                        (void)deletedAny;
                        // ALWAYS run a read-back barrier after setCookies so WebKit Networking XPC flushes
                        // newly inserted `_t` / `_forum_session` cookies before any navigation or fetch() starts.
                        [store getAllCookies:^(NSArray<NSHTTPCookie *> *after) {
                            (void)after;
                            sendReply(callback, request, @{}, nil);
                        }];
                    });
                });
            });
        } else if ([method isEqualToString:@"sweepAuthCookies"]) {
            NSString *mode = [p[@"mode"] isKindOfClass:NSString.class] ? p[@"mode"] : @"dedupe";
            BOOL isClearMode = [mode isEqualToString:@"clear"];
            purgeSharedStorageAuthCookies(isClearMode);
            NSString *preferredT = [p[@"preferredT"] isKindOfClass:NSString.class] ? p[@"preferredT"] : @"";
            NSSet<NSString *> *authNames = [NSSet setWithObjects:@"_t", @"_forum_session", @"authentication_data", @"_rt", nil];
            readBridgeCookies(dataStore, ^(NSArray<NSHTTPCookie *> *cookies) {
                if (isClearMode) {
                    dispatch_group_t grp = dispatch_group_create();
                    for (NSHTTPCookie *c in cookies) {
                        NSString *dom = [c.domain hasPrefix:@"."] ? [c.domain substringFromIndex:1] : c.domain;
                        if ([dom.lowercaseString isEqualToString:@"linux.do"] && [authNames containsObject:c.name]) {
                            dispatch_group_enter(grp);
                            [store deleteCookie:c completionHandler:^{ dispatch_group_leave(grp); }];
                        }
                    }
                    dispatch_group_notify(grp, dispatch_get_main_queue(), ^{
                        purgeSharedStorageAuthCookies(YES);
                        sendReply(callback, request, @{@"cleared": @YES}, nil);
                    });
                    return;
                }

                // mode == "dedupe":
                // Strictly deduplicate Discourse `_t` / `_forum_session` to a single host-only (`linux.do`) entry when needed.
                // Never delete, rewrite, or synthesize `cf_clearance` / `__cf_bm` / `_cfuvid` in WKHTTPCookieStore!
                NSMutableArray<NSHTTPCookie *> *tVariants = [NSMutableArray new];
                NSMutableArray<NSHTTPCookie *> *fsVariants = [NSMutableArray new];
                for (NSHTTPCookie *c in cookies) {
                    NSString *dom = [c.domain hasPrefix:@"."] ? [c.domain substringFromIndex:1] : c.domain;
                    if ([dom.lowercaseString isEqualToString:@"linux.do"]) {
                        if ([c.name isEqualToString:@"_t"] && c.value.length > 0) [tVariants addObject:c];
                        else if ([c.name isEqualToString:@"_forum_session"] && c.value.length > 0) [fsVariants addObject:c];
                    }
                }
                BOOL tNeedsRewrite = tVariants.count > 1 || (tVariants.count == 1 && ([tVariants.firstObject.domain hasPrefix:@"."] || ![tVariants.firstObject.path isEqualToString:@"/"]));
                BOOL fsNeedsRewrite = fsVariants.count > 1 || (fsVariants.count == 1 && ([fsVariants.firstObject.domain hasPrefix:@"."] || ![fsVariants.firstObject.path isEqualToString:@"/"]));
                if (!tNeedsRewrite && !fsNeedsRewrite) {
                    sendReply(callback, request, @{@"swept": @NO}, nil);
                    return;
                }

                // Prefer the freshest host-only cookie (latest expiresDate, since Discourse sets Max-Age=60d on every `_t` rotation)
                // so dedupe NEVER downgrades a live rotated `_t` to a stale disk `preferredT`!
                NSString *winnerT = nil;
                if (tNeedsRewrite && tVariants.count > 0) {
                    NSHTTPCookie *bestHostOnly = nil;
                    for (NSHTTPCookie *c in tVariants) {
                        if (![c.domain hasPrefix:@"."]) {
                            if (!bestHostOnly) {
                                bestHostOnly = c;
                            } else if (c.expiresDate && (!bestHostOnly.expiresDate || [c.expiresDate compare:bestHostOnly.expiresDate] == NSOrderedDescending)) {
                                bestHostOnly = c;
                            } else if (!c.expiresDate && !bestHostOnly.expiresDate) {
                                bestHostOnly = c;
                            }
                        }
                    }
                    if (bestHostOnly) {
                        winnerT = bestHostOnly.value;
                    }
                    if (!winnerT && preferredT.length > 0) {
                        for (NSHTTPCookie *c in tVariants) {
                            if ([c.value isEqualToString:preferredT]) { winnerT = c.value; break; }
                        }
                    }
                    if (!winnerT) {
                        NSHTTPCookie *bestAny = tVariants.lastObject;
                        for (NSHTTPCookie *c in tVariants) {
                            if (c.expiresDate && (!bestAny.expiresDate || [c.expiresDate compare:bestAny.expiresDate] == NSOrderedDescending)) {
                                bestAny = c;
                            }
                        }
                        winnerT = bestAny.value;
                    }
                }
                NSString *winnerFs = nil;
                if (fsNeedsRewrite && fsVariants.count > 0) {
                    for (NSHTTPCookie *c in [fsVariants reverseObjectEnumerator]) {
                        if (![c.domain hasPrefix:@"."]) { winnerFs = c.value; break; }
                    }
                    if (!winnerFs) winnerFs = fsVariants.lastObject.value;
                }

                // 1. Write canonical host-only winner FIRST (zero empty-cookie gap for concurrent fetch()!)
                dispatch_group_t writeGrp = dispatch_group_create();
                if (tNeedsRewrite && winnerT.length > 0) {
                    NSHTTPCookie *tc = makeHostOnlyForumCookie(@"_t", winnerT, YES);
                    if (tc) {
                        dispatch_group_enter(writeGrp);
                        [store setCookie:tc completionHandler:^{ dispatch_group_leave(writeGrp); }];
                    }
                }
                if (fsNeedsRewrite && winnerFs.length > 0) {
                    NSHTTPCookie *fc = makeHostOnlyForumCookie(@"_forum_session", winnerFs, NO);
                    if (fc) {
                        dispatch_group_enter(writeGrp);
                        [store setCookie:fc completionHandler:^{ dispatch_group_leave(writeGrp); }];
                    }
                }
                dispatch_group_notify(writeGrp, dispatch_get_main_queue(), ^{
                    // 2. Delete ONLY non-canonical duplicate variants (`.linux.do` or non-`/` path), never the winning host-only entry.
                    NSMutableArray<NSHTTPCookie *> *toDelete = [NSMutableArray new];
                    if (tNeedsRewrite) {
                        for (NSHTTPCookie *c in tVariants) {
                            if ([c.domain hasPrefix:@"."] || ![c.path isEqualToString:@"/"]) {
                                [toDelete addObject:c];
                            }
                        }
                    }
                    if (fsNeedsRewrite) {
                        for (NSHTTPCookie *c in fsVariants) {
                            if ([c.domain hasPrefix:@"."] || ![c.path isEqualToString:@"/"]) {
                                [toDelete addObject:c];
                            }
                        }
                    }
                    dispatch_group_t delGrp = dispatch_group_create();
                    for (NSHTTPCookie *c in toDelete) {
                        dispatch_group_enter(delGrp);
                        [store deleteCookie:c completionHandler:^{ dispatch_group_leave(delGrp); }];
                    }
                    dispatch_group_notify(delGrp, dispatch_get_main_queue(), ^{
                        purgeSharedStorageAuthCookies(NO);
                        [store getAllCookies:^(NSArray<NSHTTPCookie *> *after) {
                            (void)after;
                            sendReply(callback, request, @{@"swept": @YES}, nil);
                        }];
                    });
                });
            });
        } else if ([method isEqualToString:@"clearForumClearance"]) {
            clearForumClearance(dataStore, ^{ sendReply(callback, request, @{}, nil); });
        } else if ([method isEqualToString:@"clearCookies"] || [method isEqualToString:@"deleteCookie"]) {
            readBridgeCookies(dataStore, ^(NSArray<NSHTTPCookie *> *cookies) {
                dispatch_group_t group = dispatch_group_create();
                for (NSHTTPCookie *cookie in cookies) {
                    NSString *domain = [cookie.domain hasPrefix:@"."] ? [cookie.domain substringFromIndex:1] : cookie.domain;
                    BOOL matches = [method isEqualToString:@"clearCookies"] ||
                        ([cookie.name isEqualToString:p[@"name"]] && [cookie.domain isEqualToString:p[@"domain"]] && [cookie.path isEqualToString:p[@"path"]]);
                    if (isForumHost(domain) && matches) {
                        dispatch_group_enter(group);
                        [store deleteCookie:cookie completionHandler:^{ dispatch_group_leave(group); }];
                    }
                }
                dispatch_group_notify(group, dispatch_get_main_queue(), ^{
                    sendReply(callback, request, @{}, nil);
                });
            });
        } else if ([method isEqualToString:@"rsaGenerate"]) {
            NSDictionary *attrs = @{
                (id)kSecAttrKeyType: (id)kSecAttrKeyTypeRSA,
                (id)kSecAttrKeySizeInBits: @2048
            };
            CFErrorRef err = NULL;
            SecKeyRef privKey = SecKeyCreateRandomKey((__bridge CFDictionaryRef)attrs, &err);
            if (!privKey) {
                NSString *msg = err ? [(__bridge NSError *)err localizedDescription] : @"RSA keygen failed";
                if (err) CFRelease(err);
                sendReply(callback, request, nil, msg);
                return;
            }
            SecKeyRef pubKey = SecKeyCopyPublicKey(privKey);
            NSData *privData = (__bridge_transfer NSData *)SecKeyCopyExternalRepresentation(privKey, &err);
            NSData *pubPkcs1 = pubKey ? (__bridge_transfer NSData *)SecKeyCopyExternalRepresentation(pubKey, &err) : nil;
            if (pubKey) CFRelease(pubKey);
            CFRelease(privKey);
            if (!privData || !pubPkcs1) {
                if (err) CFRelease(err);
                sendReply(callback, request, nil, @"RSA key export failed");
                return;
            }
            NSData *spki = wrapPkcs1PublicKeyInSpki(pubPkcs1);
            NSString *b64Pub = [spki base64EncodedStringWithOptions:NSDataBase64Encoding64CharacterLineLength | NSDataBase64EncodingEndLineWithLineFeed];
            NSString *pem = [NSString stringWithFormat:@"-----BEGIN PUBLIC KEY-----\n%@\n-----END PUBLIC KEY-----", b64Pub];
            NSString *privB64 = [privData base64EncodedStringWithOptions:0];
            sendReply(callback, request, @{@"publicPem": pem, @"privateBase64": privB64}, nil);
        } else if ([method isEqualToString:@"rsaDecrypt"]) {
            NSString *privB64 = p[@"privateBase64"] ?: @"";
            NSString *cipherB64 = p[@"cipherBase64"] ?: @"";
            NSData *privData = [[NSData alloc] initWithBase64EncodedString:privB64 options:NSDataBase64DecodingIgnoreUnknownCharacters];
            NSData *cipherData = [[NSData alloc] initWithBase64EncodedString:cipherB64 options:NSDataBase64DecodingIgnoreUnknownCharacters];
            if (!privData.length || !cipherData.length) {
                sendReply(callback, request, nil, @"Invalid RSA base64 input");
                return;
            }
            NSDictionary *attrs = @{
                (id)kSecAttrKeyType: (id)kSecAttrKeyTypeRSA,
                (id)kSecAttrKeyClass: (id)kSecAttrKeyClassPrivate,
                (id)kSecAttrKeySizeInBits: @2048
            };
            CFErrorRef err = NULL;
            SecKeyRef privKey = SecKeyCreateWithData((__bridge CFDataRef)privData, (__bridge CFDictionaryRef)attrs, &err);
            if (!privKey) {
                if (err) CFRelease(err);
                sendReply(callback, request, nil, @"Invalid RSA private key");
                return;
            }
            NSData *plain = (__bridge_transfer NSData *)SecKeyCreateDecryptedData(
                privKey,
                kSecKeyAlgorithmRSAEncryptionPKCS1,
                (__bridge CFDataRef)cipherData,
                &err
            );
            CFRelease(privKey);
            if (!plain) {
                if (err) CFRelease(err);
                sendReply(callback, request, nil, @"RSA decrypt failed");
                return;
            }
            NSString *text = [[NSString alloc] initWithData:plain encoding:NSUTF8StringEncoding] ?: @"";
            sendReply(callback, request, @{@"plain": text}, nil);
        } else if ([method isEqualToString:@"readClipboardMedia"]) {
            BOOL onlyFileUrls = [p[@"onlyFileUrls"] boolValue];
            NSPasteboard *pb = [NSPasteboard generalPasteboard];
            NSMutableArray<NSDictionary *> *items = [NSMutableArray array];
            NSMutableSet<NSString *> *seenPaths = [NSMutableSet set];
            NSString *source = @"none";
            const NSUInteger kMaxBytes = 20 * 1024 * 1024;
            const NSUInteger kMaxFiles = 10;

            void (^tryAddPath)(NSString *) = ^(NSString *path) {
                if (!path.length || items.count >= kMaxFiles || [seenPaths containsObject:path]) return;
                NSDictionary *entry = lindoReadLocalMediaFile(path, kMaxBytes);
                if (entry) {
                    [seenPaths addObject:path];
                    [items addObject:entry];
                }
            };

            NSDictionary *readOpts = @{ NSPasteboardURLReadingFileURLsOnlyKey: @YES };
            NSArray<NSURL *> *fileUrls = [pb readObjectsForClasses:@[NSURL.class] options:readOpts];
            if (fileUrls.count > 0) {
                for (NSURL *u in fileUrls) {
                    if (items.count >= kMaxFiles) break;
                    if (!u.isFileURL) continue;
                    tryAddPath(u.path);
                }
                if (items.count > 0) {
                    source = @"file-url";
                }
            }

            // Legacy Electron / Chromium apps (including Feishu/Lark) may expose paths via `NSFilenamesPboardType`.
            if (items.count == 0) {
                #pragma clang diagnostic push
                #pragma clang diagnostic ignored "-Wdeprecated-declarations"
                id legacyPaths = [pb propertyListForType:NSFilenamesPboardType];
                #pragma clang diagnostic pop
                if ([legacyPaths isKindOfClass:NSArray.class]) {
                    for (id pObj in (NSArray *)legacyPaths) {
                        if (items.count >= kMaxFiles) break;
                        if ([pObj isKindOfClass:NSString.class]) {
                            tryAddPath((NSString *)pObj);
                        }
                    }
                    if (items.count > 0) {
                        source = @"file-url";
                    }
                }
            }

            if (items.count == 0 && !onlyFileUrls) {
                NSArray<NSPasteboardType> *types = pb.types ?: @[];
                NSData *imgData = nil;
                NSString *mime = nil;
                NSString *ext = nil;

                // Try every advertised image UTI in priority order, falling through if an app advertised a UTI lazily with empty data.
                NSArray<NSArray<NSString *> *> *directFormats = @[
                    @[NSPasteboardTypePNG, @"image/png", @"png"],
                    @[@"com.compuserve.gif", @"image/gif", @"gif"],
                    @[@"public.jpeg", @"image/jpeg", @"jpg"],
                    @[@"org.webmproject.webp", @"image/webp", @"webp"],
                    @[@"public.webp", @"image/webp", @"webp"],
                ];
                for (NSArray<NSString *> *spec in directFormats) {
                    if ([types containsObject:spec[0]]) {
                        NSData *candidate = [pb dataForType:spec[0]];
                        if (candidate.length > 0 && candidate.length <= kMaxBytes) {
                            imgData = candidate;
                            mime = spec[1];
                            ext = spec[2];
                            break;
                        }
                    }
                }

                if (!imgData.length) {
                    NSArray<NSString *> *convertibleTypes = @[
                        @"public.heic",
                        @"public.heif",
                        @"com.microsoft.bmp",
                        NSPasteboardTypeTIFF,
                    ];
                    for (NSString *uti in convertibleTypes) {
                        if (![types containsObject:uti]) continue;
                        NSData *rawImg = [pb dataForType:uti];
                        if (rawImg.length > 0 && rawImg.length <= kMaxBytes * 2) {
                            NSData *png = lindoConvertImageDataToPng(rawImg);
                            if (png.length > 0 && png.length <= kMaxBytes) {
                                imgData = png;
                                mime = @"image/png";
                                ext = @"png";
                                break;
                            }
                        }
                    }
                }

                // Fallback via NSImage pasteboard reader (catches promised / custom-UTI screenshots from Feishu, Preview, macOS Screenshot).
                if (!imgData.length && [NSImage canInitWithPasteboard:pb]) {
                    NSImage *pbImage = [[NSImage alloc] initWithPasteboard:pb];
                    if (pbImage) {
                        CGImageRef cgImg = [pbImage CGImageForProposedRect:NULL context:nil hints:nil];
                        if (cgImg) {
                            NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithCGImage:cgImg];
                            NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
                            if (png.length > 0 && png.length <= kMaxBytes) {
                                imgData = png;
                                mime = @"image/png";
                                ext = @"png";
                            }
                        } else if (pbImage.TIFFRepresentation.length > 0) {
                            NSData *png = lindoConvertImageDataToPng(pbImage.TIFFRepresentation);
                            if (png.length > 0 && png.length <= kMaxBytes) {
                                imgData = png;
                                mime = @"image/png";
                                ext = @"png";
                            }
                        }
                    }
                }

                if (imgData.length > 0 && imgData.length <= kMaxBytes && mime && ext) {
                    NSDateFormatter *fmt = [[NSDateFormatter alloc] init];
                    fmt.locale = [NSLocale localeWithLocaleIdentifier:@"en_US_POSIX"];
                    fmt.dateFormat = @"yyyyMMdd-HHmmss";
                    NSString *stamp = [fmt stringFromDate:[NSDate date]] ?: @"image";
                    NSString *fname = [NSString stringWithFormat:@"paste-%@.%@", stamp, ext];
                    [items addObject:@{
                        @"filename": fname,
                        @"mime": mime,
                        @"dataBase64": [imgData base64EncodedStringWithOptions:0]
                    }];
                    source = @"image-data";
                }
            }

            // Last-resort HTML `<img src="file://...">` fallback (Feishu rich image copy sometimes only embeds local cache path in HTML).
            if (items.count == 0 && !onlyFileUrls) {
                NSString *html = [pb stringForType:NSPasteboardTypeHTML];
                if (html.length > 0) {
                    NSRegularExpression *re = [NSRegularExpression regularExpressionWithPattern:@"<img[^>]+src=[\"'](file://[^\"']+)[\"']"
                                                                                        options:NSRegularExpressionCaseInsensitive
                                                                                          error:nil];
                    NSArray<NSTextCheckingResult *> *matches = [re matchesInString:html options:0 range:NSMakeRange(0, html.length)];
                    for (NSTextCheckingResult *m in matches) {
                        if (items.count >= kMaxFiles) break;
                        if (m.numberOfRanges < 2) continue;
                        NSString *rawUrl = [html substringWithRange:[m rangeAtIndex:1]];
                        NSURL *fileUrl = [NSURL URLWithString:rawUrl];
                        if (!fileUrl) {
                            NSString *encoded = [rawUrl stringByAddingPercentEncodingWithAllowedCharacters:NSCharacterSet.URLFragmentAllowedCharacterSet];
                            if (encoded) fileUrl = [NSURL URLWithString:encoded];
                        }
                        if (fileUrl.isFileURL) {
                            tryAddPath(fileUrl.path);
                        }
                    }
                    if (items.count > 0) {
                        source = @"html-file-url";
                    }
                }
            }

            sendReply(callback, request, @{ @"source": source, @"items": items }, nil);
        } else if ([method isEqualToString:@"convertLocalImageToPng"]) {
            NSString *path = [p[@"path"] isKindOfClass:NSString.class] ? p[@"path"] : @"";
            if (!path.length) {
                sendReply(callback, request, nil, @"Empty image path");
                return;
            }
            NSData *raw = [NSData dataWithContentsOfFile:path];
            if (!raw.length || raw.length > 30 * 1024 * 1024) {
                sendReply(callback, request, nil, @"Image file unreadable or too large");
                return;
            }
            NSData *png = lindoConvertImageDataToPng(raw);
            if (!png.length || png.length > 20 * 1024 * 1024) {
                sendReply(callback, request, nil, @"Failed to convert image to PNG");
                return;
            }
            sendReply(callback, request, @{
                @"dataBase64": [png base64EncodedStringWithOptions:0]
            }, nil);
        } else {
            sendReply(callback, request, nil, @"Unknown native bridge command");
        }
    });
}

typedef void (*LindoSavePanelCallback)(void *ctx, const char *path);

__attribute__((visibility("default"))) void lindo_macos_pick_save_path(
    const char *suggested_name,
    const char *initial_dir,
    LindoSavePanelCallback callback,
    void *ctx
) {
    if (!callback) return;
    NSString *name = suggested_name ? [NSString stringWithUTF8String:suggested_name] : @"download";
    NSString *dir = initial_dir ? [NSString stringWithUTF8String:initial_dir] : nil;
    dispatch_async(dispatch_get_main_queue(), ^{
        NSSavePanel *panel = [NSSavePanel savePanel];
        panel.canCreateDirectories = YES;
        panel.nameFieldStringValue = name.length ? name : @"download";
        if (dir.length) {
            panel.directoryURL = [NSURL fileURLWithPath:dir isDirectory:YES];
        }
        void (^finish)(NSModalResponse) = ^(NSModalResponse result) {
            if (result == NSModalResponseOK && panel.URL.isFileURL && panel.URL.path.length) {
                callback(ctx, panel.URL.path.UTF8String);
            } else {
                callback(ctx, NULL);
            }
        };
        NSWindow *parent = NSApp.keyWindow ?: NSApp.mainWindow;
        if (parent && parent.isVisible) {
            [panel beginSheetModalForWindow:parent completionHandler:finish];
        } else {
            [panel beginWithCompletionHandler:finish];
        }
    });
}
