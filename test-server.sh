#!/bin/bash

# 测试 iOS 端 HTTP Server 是否正常工作

echo "🔍 测试 Lookin MCP Bridge 连接..."
echo ""

# 测试 appInfo
echo "1️⃣ 测试 /appInfo 端点:"
curl -s http://127.0.0.1:56780/appInfo | python3 -m json.tool 2>/dev/null || echo "❌ 连接失败 - 请确保 iOS App 正在运行"
echo ""

# 测试 hierarchy
echo "2️⃣ 测试 /hierarchy 端点:"
curl -s http://127.0.0.1:56780/hierarchy | python3 -c "import sys, json; data=json.load(sys.stdin); print(f'✅ 成功获取 {len(data.get(\"windows\", []))} 个 window')" 2>/dev/null || echo "❌ 获取层级失败"
echo ""

echo "✨ 测试完成！"
echo ""
echo "如果看到错误，请检查:"
echo "  1. iOS App 是否正在运行（模拟器或真机）"
echo "  2. App 是否处于 DEBUG 模式"
echo "  3. 是否已集成 LookinMCPBridge"
echo "  4. Xcode 控制台是否显示 '[LookinMCP] HTTP Server started'"
