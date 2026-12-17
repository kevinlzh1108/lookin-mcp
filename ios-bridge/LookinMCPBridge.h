//
//  LookinMCPBridge.h
//  LookinMCPBridge
//
//  iOS 端轻量 HTTP Server，为 Lookin MCP Server 提供 JSON API。
//  仅在 DEBUG 模式下工作。
//
//  集成方式：
//  1. 将 LookinMCPBridge.h 和 LookinMCPBridge.m 添加到你的项目中
//  2. 在 AppDelegate 中调用 [[LookinMCPBridge shared] start]
//     或者什么都不做 — 它会通过 +load 自动启动
//

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface LookinMCPBridge : NSObject

+ (instancetype)shared;

/// 启动 HTTP Server，默认端口 56780
- (void)start;

/// 指定端口启动
- (void)startWithPort:(uint16_t)port;

/// 显式启用 Wi-Fi；仅在可信网络上使用，HTTP 不加密。token 至少 32 个 ASCII 安全字符。
- (void)startWithPort:(uint16_t)port wiFiToken:(NSString *)token;

/// 停止 HTTP Server
- (void)stop;

@end

NS_ASSUME_NONNULL_END
