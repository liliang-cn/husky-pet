# Husky Pet

一个基于 Tauri + Three.js 的桌面哈士奇宠物。

## 主要目录

- `src/`: Three.js 前端与桌宠交互逻辑
- `src-tauri/`: Tauri 原生窗口、托盘与本地控制 API
- `mcp-server/`: `stdio` MCP server，负责把 MCP tool 调用转发到 app HTTP 控制口
- `docs/mcp-control-architecture.md`: 这次 MCP 控制链路问题的复盘文档

## 当前控制架构

```text
MCP Client
  -> stdio
  -> mcp-pet-server
  -> HTTP (127.0.0.1:47831)
  -> Tauri app
  -> front-end pet controller
```

## 参考文档

- [MCP 控制链路复盘](./docs/mcp-control-architecture.md)
- [MCP Server 说明](./mcp-server/README.md)
