//
//  LookinMCPBridge.m
//  LookinMCPBridge
//
//  轻量级 HTTP Server，为 MCP 提供视图层级数据
//

#import "LookinMCPBridge.h"

#ifdef DEBUG

#import <UIKit/UIKit.h>
#import <objc/runtime.h>
#import <ifaddrs.h>
#import <arpa/inet.h>
#import <sys/socket.h>
#import <sys/time.h>
#import <string.h>

// ============================================================
#pragma mark - 简易 HTTP Server
// ============================================================

@interface LKMCPHTTPServer : NSObject
@property (nonatomic, assign) uint16_t port;
@property (atomic, copy, nullable) NSString *wiFiToken;
@property (nonatomic, readonly, getter=isRunning) BOOL running;
@property (nonatomic, strong) NSMutableDictionary<NSString *, id> *routes;
- (void)start;
- (void)stop;
- (void)GET:(NSString *)path handler:(NSDictionary * (^)(NSDictionary *params))handler;
- (void)handleConnection:(CFSocketNativeHandle)nativeSocket token:(nullable NSString *)token;
@end

@implementation LKMCPHTTPServer {
    CFSocketRef _socket;
    CFRunLoopSourceRef _source;
}

- (instancetype)init {
    if (self = [super init]) {
        _port = 56780;
        _routes = [NSMutableDictionary dictionary];
    }
    return self;
}

- (void)GET:(NSString *)path handler:(NSDictionary * (^)(NSDictionary *params))handler {
    self.routes[path] = [handler copy];
}

static void SocketCallback(CFSocketRef socket, CFSocketCallBackType type, CFDataRef address, const void *data, void *info) {
    if (type != kCFSocketAcceptCallBack) return;
    LKMCPHTTPServer *server = (__bridge LKMCPHTTPServer *)info;
    CFSocketNativeHandle nativeSocket = *(CFSocketNativeHandle *)data;
    NSString *token = server.wiFiToken;
    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
        [server handleConnection:nativeSocket token:token];
    });
}

- (BOOL)isRunning { return _socket != NULL; }

- (void)start {
    if (self.isRunning) return;
    CFSocketContext context = {0, (__bridge void *)self, NULL, NULL, NULL};
    _socket = CFSocketCreate(kCFAllocatorDefault, PF_INET, SOCK_STREAM, IPPROTO_TCP, kCFSocketAcceptCallBack, SocketCallback, &context);
    if (!_socket) { NSLog(@"[LookinMCP] Failed to create socket"); return; }

    int yes = 1;
    setsockopt(CFSocketGetNative(_socket), SOL_SOCKET, SO_REUSEADDR, (void *)&yes, sizeof(yes));

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_len = sizeof(addr);
    addr.sin_family = AF_INET;
    addr.sin_port = htons(self.port);
    addr.sin_addr.s_addr = htonl(self.wiFiToken.length ? INADDR_ANY : INADDR_LOOPBACK);

    CFDataRef addressData = CFDataCreate(NULL, (UInt8 *)&addr, sizeof(addr));
    if (CFSocketSetAddress(_socket, addressData) != kCFSocketSuccess) {
        NSLog(@"[LookinMCP] Failed to bind to port %d", self.port);
        CFRelease(addressData); CFRelease(_socket); _socket = NULL; return;
    }
    CFRelease(addressData);

    _source = CFSocketCreateRunLoopSource(kCFAllocatorDefault, _socket, 0);
    CFRunLoopAddSource(CFRunLoopGetMain(), _source, kCFRunLoopCommonModes);

    NSString *localIP = self.wiFiToken.length ? [self getWiFiIPAddress] : @"127.0.0.1";
    NSLog(@"[LookinMCP] HTTP Server started on http://%@:%d", localIP, self.port);
}

- (void)stop {
    if (_source) { CFRunLoopRemoveSource(CFRunLoopGetMain(), _source, kCFRunLoopCommonModes); CFRelease(_source); _source = NULL; }
    if (_socket) { CFSocketInvalidate(_socket); CFRelease(_socket); _socket = NULL; }
    NSLog(@"[LookinMCP] HTTP Server stopped");
}

- (void)handleConnection:(CFSocketNativeHandle)nativeSocket token:(nullable NSString *)token {
    @autoreleasepool {
        NSFileHandle *fh = [[NSFileHandle alloc] initWithFileDescriptor:nativeSocket closeOnDealloc:YES];
        struct timeval timeout = {2, 0};
        setsockopt(nativeSocket, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
        setsockopt(nativeSocket, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
        int noSIGPIPE = 1;
        setsockopt(nativeSocket, SOL_SOCKET, SO_NOSIGPIPE, &noSIGPIPE, sizeof(noSIGPIPE));
        NSMutableData *reqData = [NSMutableData data];
        NSData *separator = [@"\r\n\r\n" dataUsingEncoding:NSASCIIStringEncoding];
        NSRange headerEnd = NSMakeRange(NSNotFound, 0);
        while (reqData.length < 8192) {
            char chunk[1024];
            ssize_t n = recv(nativeSocket, chunk, MIN(sizeof(chunk), 8192 - reqData.length), 0);
            if (n <= 0) break;
            [reqData appendBytes:chunk length:(NSUInteger)n];
            headerEnd = [reqData rangeOfData:separator options:0 range:NSMakeRange(0, reqData.length)];
            if (headerEnd.location != NSNotFound) break;
        }
        if (headerEnd.location == NSNotFound) { [fh closeFile]; return; }
        NSData *header = [reqData subdataWithRange:NSMakeRange(0, headerEnd.location)];
        NSString *request = [[NSString alloc] initWithData:header encoding:NSUTF8StringEncoding];
        NSArray<NSString *> *lines = [request componentsSeparatedByString:@"\r\n"];
        NSArray<NSString *> *parts = [lines.firstObject componentsSeparatedByString:@" "];
        if (parts.count != 3 || ![parts[0] isEqualToString:@"GET"]) {
            [self writeResponse:@{@"error": @"Only GET is supported"} status:@"405 Method Not Allowed" to:fh];
            return;
        }

        if (token.length) {
            NSString *auth = nil;
            NSUInteger authCount = 0;
            for (NSUInteger i = 1; i < lines.count; i++) {
                NSString *line = lines[i];
                NSRange colon = [line rangeOfString:@":"];
                if (colon.location == NSNotFound) continue;
                if ([[line substringToIndex:colon.location] caseInsensitiveCompare:@"Authorization"] != NSOrderedSame) continue;
                authCount++;
                auth = [[line substringFromIndex:NSMaxRange(colon)] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
            }
            if (authCount != 1 || ![auth isEqualToString:[@"Bearer " stringByAppendingString:token]]) {
                [self writeResponse:@{@"error": @"Authorization required"} status:@"401 Unauthorized" to:fh];
                return;
            }
        }

        NSString *fullPath = parts[1];
        NSString *path = fullPath;
        NSMutableDictionary *params = [NSMutableDictionary dictionary];
        NSRange qr = [fullPath rangeOfString:@"?"];
        if (qr.location != NSNotFound) {
            path = [fullPath substringToIndex:qr.location];
            NSString *query = [fullPath substringFromIndex:qr.location + 1];
            for (NSString *pair in [query componentsSeparatedByString:@"&"]) {
                NSArray *kv = [pair componentsSeparatedByString:@"="];
                if (kv.count == 2) {
                    NSString *key = [kv[0] stringByRemovingPercentEncoding];
                    NSString *value = [kv[1] stringByRemovingPercentEncoding];
                    if (key && value) params[key] = value;
                }
            }
        }

        NSDictionary * (^handler)(NSDictionary *) = self.routes[path];
        if (!handler) {
            [self writeResponse:@{@"error": @"Not Found"} status:@"404 Not Found" to:fh];
            return;
        }
        __block NSDictionary *result = nil;
        __block NSException *caught = nil;
        dispatch_sync(dispatch_get_main_queue(), ^{
            @try { result = handler(params); }
            @catch (NSException *e) { caught = e; }
        });
        if (caught || !result) {
            [self writeResponse:@{@"error": @"Bridge could not read the view data"} status:@"500 Internal Server Error" to:fh];
        } else {
            [self writeResponse:result status:result[@"error"] ? @"400 Bad Request" : @"200 OK" to:fh];
        }
    }
}

- (void)writeResponse:(NSDictionary *)result status:(NSString *)status to:(NSFileHandle *)fh {
    NSData *body = [NSJSONSerialization dataWithJSONObject:result options:0 error:NULL];
    if (!body) {
        status = @"500 Internal Server Error";
        body = [@"{\"error\":\"Response encoding failed\"}" dataUsingEncoding:NSUTF8StringEncoding];
    }
    NSString *head = [NSString stringWithFormat:
        @"HTTP/1.1 %@\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: %lu\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        status, (unsigned long)body.length];
    @try {
        [fh writeData:[head dataUsingEncoding:NSUTF8StringEncoding]];
        [fh writeData:body];
    } @catch (__unused NSException *e) {
        // 客户端已断开。
    } @finally {
        [fh closeFile];
    }
}

- (NSString *)getWiFiIPAddress {
    NSString *address = @"0.0.0.0";
    struct ifaddrs *interfaces = NULL;
    if (getifaddrs(&interfaces) == 0) {
        struct ifaddrs *temp = interfaces;
        while (temp) {
            if (temp->ifa_addr && temp->ifa_addr->sa_family == AF_INET) {
                NSString *ifName = [NSString stringWithUTF8String:temp->ifa_name];
                if ([ifName isEqualToString:@"en0"] || [ifName isEqualToString:@"en1"]) {
                    address = [NSString stringWithUTF8String:inet_ntoa(((struct sockaddr_in *)temp->ifa_addr)->sin_addr)];
                }
            }
            temp = temp->ifa_next;
        }
    }
    freeifaddrs(interfaces);
    return address;
}

- (void)dealloc { [self stop]; }

@end

// ============================================================
#pragma mark - LookinMCPBridge 主类
// ============================================================

@interface LookinMCPBridge ()
@property (nonatomic, strong) LKMCPHTTPServer *server;
@property (nonatomic, copy) NSString *sessionId;
@property (nonatomic) NSTimeInterval startedAt;
// UIKit 和索引均只在主线程访问。索引不持有视图。
@property (nonatomic, strong) NSMapTable<NSString *, UIView *> *viewsById;
@property (nonatomic, strong) NSMapTable<UIView *, NSString *> *idsByView;
@end

@implementation LookinMCPBridge

+ (instancetype)shared {
    static LookinMCPBridge *instance;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{ instance = [[LookinMCPBridge alloc] init]; });
    return instance;
}

+ (void)load {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        LookinMCPBridge *bridge = [LookinMCPBridge shared];
        if (!bridge.server.isRunning) [bridge start];
    });
}

- (instancetype)init {
    if (self = [super init]) {
        _server = [[LKMCPHTTPServer alloc] init];
        [self resetSession];
        [self setupRoutes];
    }
    return self;
}

- (void)start { [self startWithPort:56780]; }
- (void)startWithPort:(uint16_t)port { [self configurePort:port token:nil]; }
- (void)startWithPort:(uint16_t)port wiFiToken:(NSString *)token {
    NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:@"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"];
    if (token.length < 32 || token.length > 256 || [token rangeOfCharacterFromSet:allowed.invertedSet].location != NSNotFound) {
        NSLog(@"[LookinMCP] Wi-Fi not enabled: provide a random ASCII token (32–256 characters)");
        return;
    }
    [self configurePort:port token:token];
}

- (void)configurePort:(uint16_t)port token:(nullable NSString *)token {
    if (![NSThread isMainThread]) {
        dispatch_async(dispatch_get_main_queue(), ^{ [self configurePort:port token:token]; });
        return;
    }
    if (self.server.isRunning && self.server.port == port &&
        (self.server.wiFiToken == token || [self.server.wiFiToken isEqualToString:token])) return;
    if (self.server.isRunning) [self.server stop];
    self.server.port = port;
    self.server.wiFiToken = token;
    [self resetSession];
    [self.server start];
}

- (void)stop {
    if (![NSThread isMainThread]) {
        dispatch_async(dispatch_get_main_queue(), ^{ [self stop]; });
        return;
    }
    [self.server stop];
    [self resetSession];
}

- (void)resetSession {
    self.sessionId = NSUUID.UUID.UUIDString;
    self.startedAt = NSProcessInfo.processInfo.systemUptime;
    self.viewsById = [NSMapTable strongToWeakObjectsMapTable];
    self.idsByView = [NSMapTable mapTableWithKeyOptions:NSPointerFunctionsWeakMemory | NSPointerFunctionsObjectPointerPersonality
                                          valueOptions:NSPointerFunctionsStrongMemory];
}

// ============================================================
#pragma mark - 路由设置
// ============================================================

- (void)setupRoutes {
    __weak typeof(self) ws = self;

    [self.server GET:@"/appInfo" handler:^NSDictionary *(NSDictionary *params) {
        return [ws handleAppInfo];
    }];

    // GET /hierarchy?maxDepth=3&skipSystem=true
    [self.server GET:@"/hierarchy" handler:^NSDictionary *(NSDictionary *params) {
        NSInteger maxDepth = params[@"maxDepth"] ? MAX(0, MIN(20, [params[@"maxDepth"] integerValue])) : 8;
        NSInteger maxNodes = params[@"maxNodes"] ? MAX(1, MIN(2000, [params[@"maxNodes"] integerValue])) : 500;
        BOOL skipSystem = params[@"skipSystem"] ? [params[@"skipSystem"] boolValue] : NO;
        return [ws handleHierarchy:maxDepth skipSystem:skipSystem maxNodes:maxNodes];
    }];

    // GET /children?address=<view ID>&offset=0&limit=100
    [self.server GET:@"/children" handler:^NSDictionary *(NSDictionary *params) {
        NSInteger offset = MAX(0, [params[@"offset"] integerValue]);
        NSInteger limit = params[@"limit"] ? MAX(1, MIN(200, [params[@"limit"] integerValue])) : 100;
        return [ws handleChildren:params[@"address"] offset:offset limit:limit];
    }];

    [self.server GET:@"/inspect" handler:^NSDictionary *(NSDictionary *params) {
        return [ws handleInspect:params[@"address"]];
    }];

    [self.server GET:@"/find" handler:^NSDictionary *(NSDictionary *params) {
        NSString *className = params[@"className"];
        BOOL onlyVisible = params[@"onlyVisible"] ? [params[@"onlyVisible"] boolValue] : YES;
        NSInteger limit = params[@"limit"] ? [params[@"limit"] integerValue] : 50;
        return [ws handleFind:className onlyVisible:onlyVisible limit:limit];
    }];

    [self.server GET:@"/constraints" handler:^NSDictionary *(NSDictionary *params) {
        return [ws handleConstraints:params[@"address"]];
    }];

    [self.server GET:@"/diagnose" handler:^NSDictionary *(NSDictionary *params) {
        return [ws handleDiagnose:params[@"address"]];
    }];

    [self.server GET:@"/vcHierarchy" handler:^NSDictionary *(NSDictionary *params) {
        return [ws handleVCHierarchy];
    }];
}

// ============================================================
#pragma mark - API 实现
// ============================================================

- (NSDictionary *)handleAppInfo {
    UIDevice *device = [UIDevice currentDevice];
    UIScreen *screen = [UIScreen mainScreen];
    NSDictionary *info = [[NSBundle mainBundle] infoDictionary];
    return @{
        @"appName": info[@"CFBundleDisplayName"] ?: info[@"CFBundleName"] ?: @"Unknown",
        @"bundleId": info[@"CFBundleIdentifier"] ?: @"Unknown",
        @"deviceName": device.name,
        @"osVersion": [NSString stringWithFormat:@"iOS %@", device.systemVersion],
        @"screenSize": @{@"w": @(screen.bounds.size.width), @"h": @(screen.bounds.size.height)},
        @"screenScale": @(screen.scale),
        @"lookinServerVersion": @"LookinMCPBridge 1.2.0",
        @"sessionId": self.sessionId,
        @"uptime": @(NSProcessInfo.processInfo.systemUptime - self.startedAt)
    };
}

/// 核心优化：支持 maxDepth 限制递归深度，超出深度只返回子视图计数
- (NSDictionary *)handleHierarchy:(NSInteger)maxDepth skipSystem:(BOOL)skipSystem maxNodes:(NSInteger)maxNodes {
    NSMutableArray *windows = [NSMutableArray array];
    NSInteger remaining = maxNodes;
    BOOL budgetExceeded = NO;
    for (UIWindow *window in [UIApplication sharedApplication].windows) {
        if (remaining == 0) { budgetExceeded = YES; break; }
        [windows addObject:[self serializeView:window depth:0 maxDepth:maxDepth skipSystem:skipSystem
                                    remaining:&remaining budgetExceeded:&budgetExceeded]];
    }
    return @{@"windows": windows, @"budgetExceeded": @(budgetExceeded)};
}

/// 按需加载：只返回指定视图的直接子视图（一层），用于懒加载展开
- (NSDictionary *)handleChildren:(NSString *)addressStr offset:(NSInteger)offset limit:(NSInteger)limit {
    UIView *view = [self viewFromAddress:addressStr];
    if (!view) return @{@"error": @"View ID 已失效，请刷新视图层级"};

    NSArray<UIView *> *subviews = view.subviews;
    NSUInteger start = MIN((NSUInteger)offset, subviews.count);
    NSUInteger end = start + MIN((NSUInteger)limit, subviews.count - start);
    NSMutableArray *children = [NSMutableArray arrayWithCapacity:end - start];
    for (NSUInteger i = start; i < end; i++) {
        [children addObject:[self serializeViewCompact:subviews[i]]];
    }
    NSMutableDictionary *result = [@{@"address": addressStr, @"childCount": @(subviews.count), @"children": children} mutableCopy];
    if (end < subviews.count) result[@"nextOffset"] = @(end);
    return result;
}

- (NSDictionary *)handleInspect:(NSString *)addressStr {
    UIView *view = [self viewFromAddress:addressStr];
    if (!view) return @{@"error": @"View ID 已失效，请刷新视图层级"};
    return [self detailForView:view];
}

- (NSDictionary *)handleFind:(NSString *)className onlyVisible:(BOOL)onlyVisible limit:(NSInteger)limit {
    NSMutableArray *results = [NSMutableArray array];
    for (UIWindow *window in [UIApplication sharedApplication].windows) {
        [self findViews:window className:className onlyVisible:onlyVisible results:results path:@"" limit:limit];
        if ((NSInteger)results.count >= limit) break;
    }
    return @{@"results": results, @"total": @(results.count), @"limited": @(results.count >= limit)};
}

- (NSDictionary *)handleConstraints:(NSString *)addressStr {
    UIView *view = [self viewFromAddress:addressStr];
    if (!view) return @{@"error": @"View ID 已失效，请刷新视图层级"};

    NSMutableArray *constraints = [NSMutableArray array];
    for (NSLayoutConstraint *c in view.constraints) {
        [constraints addObject:[self serializeConstraint:c]];
    }
    return @{@"constraints": constraints};
}

- (NSDictionary *)handleDiagnose:(NSString *)addressStr {
    UIView *view = [self viewFromAddress:addressStr];
    if (!view) return @{@"error": @"View ID 已失效，请刷新视图层级"};

    NSMutableArray *issues = [NSMutableArray array];
    NSMutableArray *suggestions = [NSMutableArray array];

    if (view.hidden) {
        [issues addObject:@"视图 hidden=YES"];
        [suggestions addObject:@"view.hidden = NO"];
    }
    if (view.alpha == 0) {
        [issues addObject:@"视图 alpha=0"];
        [suggestions addObject:@"view.alpha = 1.0"];
    }
    if (CGRectGetWidth(view.frame) == 0 || CGRectGetHeight(view.frame) == 0) {
        [issues addObject:@"frame 宽度或高度为 0"];
        [suggestions addObject:@"检查约束或手动设置 frame"];
    }

    // 检查是否被父视图 clip 掉
    UIView *parent = view.superview;
    while (parent) {
        if (parent.clipsToBounds) {
            CGRect viewInParent = [parent convertRect:view.bounds fromView:view];
            if (!CGRectIntersectsRect(parent.bounds, viewInParent)) {
                [issues addObject:[NSString stringWithFormat:@"被父视图 %@ clipsToBounds 裁剪（完全在可见区域外）", NSStringFromClass([parent class])]];
            }
        }
        if (parent.hidden) {
            [issues addObject:[NSString stringWithFormat:@"父视图 %@(%p) hidden=YES", NSStringFromClass([parent class]), parent]];
        }
        if (parent.alpha == 0) {
            [issues addObject:[NSString stringWithFormat:@"父视图 %@(%p) alpha=0", NSStringFromClass([parent class]), parent]];
        }
        parent = parent.superview;
    }

    return @{
        @"view": [self serializeViewCompact:view],
        @"issues": issues,
        @"suggestions": suggestions,
        @"issueCount": @(issues.count)
    };
}

- (NSDictionary *)handleVCHierarchy {
    UIViewController *rootVC = [UIApplication sharedApplication].keyWindow.rootViewController;
    if (!rootVC) return @{@"vcs": @[]};
    return @{@"vcs": @[[self serializeVC:rootVC]]};
}

// ============================================================
#pragma mark - 序列化方法
// ============================================================

/// 完整序列化（带深度控制）
- (NSDictionary *)serializeView:(UIView *)view depth:(NSInteger)depth maxDepth:(NSInteger)maxDepth
                     skipSystem:(BOOL)skipSystem remaining:(NSInteger *)remaining budgetExceeded:(BOOL *)budgetExceeded {
    --(*remaining);
    NSMutableDictionary *dict = [NSMutableDictionary dictionary];
    NSString *cls = NSStringFromClass([view class]);
    dict[@"cls"] = cls;                                                    // 缩短 key 名
    dict[@"addr"] = [self identifierForView:view];
    dict[@"frame"] = [self compactFrame:view.frame];                       // "x,y,w,h" 紧凑格式
    
    // 只在非默认值时输出，减少 JSON 体积
    if (view.hidden) dict[@"hidden"] = @YES;
    if (view.alpha != 1.0) dict[@"alpha"] = @(view.alpha);
    if (view.tag != 0) dict[@"tag"] = @(view.tag);

    // UILabel 文本（截断）
    if ([view isKindOfClass:[UILabel class]]) {
        UILabel *label = (UILabel *)view;
        if (label.text.length > 0) {
            dict[@"text"] = label.text.length > 50 ? [label.text substringToIndex:50] : label.text;
        }
    }
    // UIButton 标题
    if ([view isKindOfClass:[UIButton class]]) {
        NSString *title = [(UIButton *)view titleForState:UIControlStateNormal];
        if (title.length > 0) dict[@"title"] = title;
    }
    // UIImageView
    if ([view isKindOfClass:[UIImageView class]]) {
        UIImage *img = ((UIImageView *)view).image;
        if (img) dict[@"hasImage"] = @YES;
    }

    // ViewController（只在视图是 VC 的 view 时标注）
    UIViewController *vc = [self findViewController:view];
    if (vc && vc.viewIfLoaded == view) {
        dict[@"vc"] = NSStringFromClass([vc class]);
    }

    NSInteger subCount = view.subviews.count;
    dict[@"subCount"] = @(subCount);

    // 深度控制：超过 maxDepth 不再递归
    if (maxDepth >= 0 && depth >= maxDepth) {
        if (subCount > 0) {
            dict[@"truncated"] = @YES;  // 标记被截断，客户端可用 /children 按需加载
        }
    } else if (subCount > 0) {
        // 如果 skipSystem 且是系统内部视图（_UI 开头），折叠
        BOOL isSystem = [cls hasPrefix:@"_UI"] || [cls hasPrefix:@"UITransition"] || [cls hasPrefix:@"UIDropShadow"];
        if (skipSystem && isSystem && depth > 1) {
            dict[@"collapsed"] = @YES;
        } else {
            NSMutableArray *subs = [NSMutableArray arrayWithCapacity:MIN(subCount, *remaining)];
            for (UIView *sub in view.subviews) {
                if (*remaining == 0) {
                    *budgetExceeded = YES;
                    dict[@"budgetTruncated"] = @YES;
                    break;
                }
                [subs addObject:[self serializeView:sub depth:depth + 1 maxDepth:maxDepth skipSystem:skipSystem
                                         remaining:remaining budgetExceeded:budgetExceeded]];
            }
            dict[@"subs"] = subs;
        }
    }

    return dict;
}

/// 紧凑序列化（单层，用于 /children 和 /diagnose）
- (NSDictionary *)serializeViewCompact:(UIView *)view {
    NSMutableDictionary *dict = [NSMutableDictionary dictionary];
    dict[@"cls"] = NSStringFromClass([view class]);
    dict[@"addr"] = [self identifierForView:view];
    dict[@"frame"] = [self compactFrame:view.frame];
    dict[@"subCount"] = @(view.subviews.count);
    if (view.hidden) dict[@"hidden"] = @YES;
    if (view.alpha != 1.0) dict[@"alpha"] = @(view.alpha);

    if ([view isKindOfClass:[UILabel class]]) {
        UILabel *label = (UILabel *)view;
        if (label.text.length > 0) {
            dict[@"text"] = label.text.length > 50 ? [label.text substringToIndex:50] : label.text;
        }
    }
    if ([view isKindOfClass:[UIButton class]]) {
        NSString *title = [(UIButton *)view titleForState:UIControlStateNormal];
        if (title.length > 0) dict[@"title"] = title;
    }

    UIViewController *vc = [self findViewController:view];
    if (vc && vc.viewIfLoaded == view) dict[@"vc"] = NSStringFromClass([vc class]);

    return dict;
}

- (NSDictionary *)detailForView:(UIView *)view {
    NSMutableDictionary *dict = [NSMutableDictionary dictionary];
    dict[@"cls"] = NSStringFromClass([view class]);
    dict[@"addr"] = [self identifierForView:view];
    dict[@"classChain"] = [self classChainForClass:[view class]];
    dict[@"frame"] = [self dictFromRect:view.frame];
    dict[@"bounds"] = [self dictFromRect:view.bounds];
    dict[@"center"] = @{@"x": @(view.center.x), @"y": @(view.center.y)};
    dict[@"hidden"] = @(view.hidden);
    dict[@"alpha"] = @(view.alpha);
    dict[@"opaque"] = @(view.opaque);
    dict[@"clips"] = @(view.clipsToBounds);
    dict[@"userInteraction"] = @(view.userInteractionEnabled);
    dict[@"tag"] = @(view.tag);

    if (view.backgroundColor) dict[@"bgColor"] = [self stringFromColor:view.backgroundColor];
    if (view.tintColor) dict[@"tintColor"] = [self stringFromColor:view.tintColor];

    dict[@"layer"] = @{
        @"cornerRadius": @(view.layer.cornerRadius),
        @"borderWidth": @(view.layer.borderWidth),
        @"masksToBounds": @(view.layer.masksToBounds)
    };

    // UILabel
    if ([view isKindOfClass:[UILabel class]]) {
        UILabel *l = (UILabel *)view;
        if (l.text) dict[@"text"] = l.text;
        if (l.font) dict[@"font"] = [NSString stringWithFormat:@"%@ %.1f", l.font.fontName, l.font.pointSize];
        dict[@"numberOfLines"] = @(l.numberOfLines);
        dict[@"textColor"] = [self stringFromColor:l.textColor];
    }
    // UIButton
    if ([view isKindOfClass:[UIButton class]]) {
        UIButton *b = (UIButton *)view;
        NSString *title = [b titleForState:UIControlStateNormal];
        if (title) dict[@"buttonTitle"] = title;
    }
    // UIImageView
    if ([view isKindOfClass:[UIImageView class]]) {
        UIImageView *iv = (UIImageView *)view;
        if (iv.image) {
            dict[@"imageSize"] = [NSString stringWithFormat:@"%.0fx%.0f", iv.image.size.width, iv.image.size.height];
        }
        dict[@"contentMode"] = @(iv.contentMode);
    }
    // UIScrollView
    if ([view isKindOfClass:[UIScrollView class]]) {
        UIScrollView *sv = (UIScrollView *)view;
        dict[@"contentOffset"] = @{@"x": @(sv.contentOffset.x), @"y": @(sv.contentOffset.y)};
        dict[@"contentSize"] = @{@"w": @(sv.contentSize.width), @"h": @(sv.contentSize.height)};
    }

    // ViewController
    UIViewController *vc = [self findViewController:view];
    if (vc) dict[@"vc"] = NSStringFromClass([vc class]);

    // Constraints（只返回数量，详细的用 /constraints 接口）
    dict[@"constraintCount"] = @(view.constraints.count);

    return dict;
}

- (NSDictionary *)serializeConstraint:(NSLayoutConstraint *)c {
    // 只返回 description，已经包含所有信息，避免冗余字段
    return @{
        @"desc": c.description,
        @"constant": @(c.constant),
        @"priority": @(c.priority),
        @"active": @(c.isActive)
    };
}

- (NSDictionary *)serializeVC:(UIViewController *)vc {
    NSMutableDictionary *dict = [NSMutableDictionary dictionary];
    dict[@"cls"] = NSStringFromClass([vc class]);
    dict[@"addr"] = [NSString stringWithFormat:@"%p", vc];
    dict[@"viewLoaded"] = @(vc.isViewLoaded);
    if (vc.title) dict[@"title"] = vc.title;

    // NavigationController
    if ([vc isKindOfClass:[UINavigationController class]]) {
        UINavigationController *nav = (UINavigationController *)vc;
        NSMutableArray *stack = [NSMutableArray array];
        for (UIViewController *child in nav.viewControllers) {
            [stack addObject:[self serializeVC:child]];
        }
        dict[@"navStack"] = stack;
    }
    // TabBarController
    else if ([vc isKindOfClass:[UITabBarController class]]) {
        UITabBarController *tab = (UITabBarController *)vc;
        NSMutableArray *tabs = [NSMutableArray array];
        for (UIViewController *child in tab.viewControllers) {
            [tabs addObject:[self serializeVC:child]];
        }
        dict[@"tabs"] = tabs;
        dict[@"selectedIndex"] = @(tab.selectedIndex);
    }
    else {
        NSMutableArray *children = [NSMutableArray array];
        for (UIViewController *child in vc.childViewControllers) {
            [children addObject:[self serializeVC:child]];
        }
        if (children.count > 0) dict[@"children"] = children;
    }

    if (vc.presentedViewController) {
        dict[@"presented"] = [self serializeVC:vc.presentedViewController];
    }
    return dict;
}

// ============================================================
#pragma mark - 辅助方法
// ============================================================

- (void)findViews:(UIView *)view className:(NSString *)className onlyVisible:(BOOL)onlyVisible results:(NSMutableArray *)results path:(NSString *)path limit:(NSInteger)limit {
    if ((NSInteger)results.count >= limit) return;

    NSString *cls = NSStringFromClass([view class]);
    NSString *currentPath = [path stringByAppendingFormat:@"/%@", cls];

    if ([cls localizedCaseInsensitiveContainsString:className]) {
        if (!onlyVisible || (!view.hidden && view.alpha > 0)) {
            [results addObject:@{
                @"cls": cls,
                @"addr": [self identifierForView:view],
                @"frame": [self compactFrame:view.frame],
                @"path": currentPath
            }];
        }
    }

    for (UIView *sub in view.subviews) {
        if ((NSInteger)results.count >= limit) return;
        [self findViews:sub className:className onlyVisible:onlyVisible results:results path:currentPath limit:limit];
    }
}

- (NSString *)identifierForView:(UIView *)view {
    NSString *identifier = [self.idsByView objectForKey:view];
    if (!identifier) {
        identifier = NSUUID.UUID.UUIDString;
        [self.idsByView setObject:identifier forKey:view];
        [self.viewsById setObject:view forKey:identifier];
    }
    return identifier;
}

- (UIView *)viewFromAddress:(NSString *)addressStr {
    if (!addressStr.length) return nil;
    UIView *view = [self.viewsById objectForKey:addressStr];
    return (view.window || [view isKindOfClass:UIWindow.class]) ? view : nil;
}

- (UIViewController *)findViewController:(UIView *)view {
    UIResponder *r = view.nextResponder;
    while (r) {
        if ([r isKindOfClass:[UIViewController class]]) return (UIViewController *)r;
        r = r.nextResponder;
    }
    return nil;
}

- (NSArray *)classChainForClass:(Class)cls {
    NSMutableArray *chain = [NSMutableArray array];
    Class c = cls;
    while (c) { [chain addObject:NSStringFromClass(c)]; c = [c superclass]; }
    return chain;
}

/// 紧凑 frame 格式："x,y,w,h"（比字典省 ~70% 体积）
- (NSString *)compactFrame:(CGRect)rect {
    return [NSString stringWithFormat:@"%.0f,%.0f,%.0f,%.0f", rect.origin.x, rect.origin.y, rect.size.width, rect.size.height];
}

- (NSDictionary *)dictFromRect:(CGRect)rect {
    return @{@"x": @(rect.origin.x), @"y": @(rect.origin.y), @"w": @(rect.size.width), @"h": @(rect.size.height)};
}

- (NSString *)stringFromColor:(UIColor *)color {
    if (!color) return @"nil";
    CGFloat r, g, b, a;
    if (![color getRed:&r green:&g blue:&b alpha:&a]) return @"non-RGB";
    if (a == 1.0) return [NSString stringWithFormat:@"#%02X%02X%02X", (int)(r*255), (int)(g*255), (int)(b*255)];
    return [NSString stringWithFormat:@"#%02X%02X%02X/%.0f%%", (int)(r*255), (int)(g*255), (int)(b*255), a*100];
}

@end

#endif // DEBUG
