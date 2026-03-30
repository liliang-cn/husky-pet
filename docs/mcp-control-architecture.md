# Husky Pet MCP 控制链路复盘

## 结论

这次问题的核心不是 Tauri app 本身不能被控制，而是 **MCP server 那层一开始设计错了，前端控制接线也错了**。

最后收敛后的正确结构是：

```text
Codex / 其他 MCP 客户端
    |
    | stdio MCP
    v
mcp-pet-server
    |
    | HTTP
    v
Tauri app (127.0.0.1:47831)
    |
    | 注入前端控制函数
    v
Three.js 桌宠页面
```

## 最开始哪里不对

### 1. 把 MCP 和内部控制桥混在了一起

一开始的问题是把下面三层揉在一起了：

- MCP 协议层
- `mcp-pet-server`
- Tauri app 内部控制桥

结果就是：

- 工具看起来“返回成功”
- 但桌面上不一定有实际动作
- 很难判断到底是 MCP 不通，还是 app 没收到命令

用户提出的正确思路是：

- **app 自己暴露本地 HTTP 控制口**
- **MCP server 只做 MCP -> HTTP 转发**

这才是对的。

### 2. 前端控制链还是旧的轮询方案

前端最初还保留着：

- `dequeue_control_command`
- `startControlPolling()`

但 Rust 侧后来已经不再走这条队列式命令链了。  
这意味着：

- MCP server 把命令发到了 app
- app 也处理了 HTTP
- 但真正负责动作的前端 JS 没有通过正确的方式收到命令

这就是“协议层看起来成功，狗子桌面上没动”的直接原因。

### 3. 安装到 `~/.local/bin` 的不是稳定的最终形态

中间有一段时间：

- `~/.local/bin/mcp-pet-server` 是个 zsh wrapper
- 我们又反复切换过 wrapper 和二进制

这会让 stdio 排查变得很乱，因为：

- 看起来路径对了
- 但到底跑的是哪一层不够直观

最后已经改回真正的 release 二进制：

- `/Users/liliang/.local/bin/mcp-pet-server`

## 最终改成了什么

### 1. Tauri app 自己提供本地 HTTP 控制接口

Rust 侧在 [src-tauri/src/lib.rs](/Users/liliang/Things/AI/projects/pets/husky-pet/src-tauri/src/lib.rs) 里监听：

- `GET /health`
- `GET /state`
- `POST /state`
- `POST /commands`

地址是：

- `127.0.0.1:47831`

其中：

- `show_window`
- `hide_window`
- `toggle_visibility`
  直接在 Rust 侧处理窗口
- `start_walking`
- `stop_walking`
- `reset_pose`
- `play_action`
  会继续转发给前端页面

### 2. 前端不再轮询不存在的命令队列

前端现在在 [src/main.js](/Users/liliang/Things/AI/projects/pets/husky-pet/src/main.js) 暴露：

- `window.__HUSKY_PET_CONTROL__`

Rust 收到动作类命令后，会直接 `eval`：

```js
window.__HUSKY_PET_CONTROL__?.(...)
```

这一步的意义是：

- 不再依赖旧的 `dequeue_control_command`
- 不再靠一条已经失效的轮询链
- app 收到 HTTP 命令后，直接把控制打到页面逻辑

### 3. `mcp-pet-server` 只做一层薄转发

`mcp-server/src/main.rs` 现在是纯 `stdio MCP server`，工具调用时只做：

- `show/hide/toggle_visibility/start_walking/stop_walking/reset_pose/play_action`
  -> `POST /commands`
- `get_state/list_actions`
  -> `GET /state`

也就是说，`mcp-pet-server` 不再：

- 自己维护额外队列
- 自己做状态源
- 自己再开一层桥来模拟 app

Tauri app 才是唯一状态源。

## 为什么现在是对的

现在这套设计满足三个关键条件：

### 1. 单一事实来源

宠物当前状态来自 app 自己的 `/state`，不是 MCP server 自己猜的。

### 2. 协议边界清楚

- MCP 只存在于：客户端 <-> `mcp-pet-server`
- HTTP 只存在于：`mcp-pet-server` <-> Tauri app

没有再把这两层揉在一起。

### 3. 可以分别验证

现在排查很简单：

- 如果 `curl 127.0.0.1:47831/state` 正常，说明 app 控制口是活的
- 如果 `mcp-pet-server` 的 stdio `initialize/tools/list/tools/call` 正常，说明 MCP 层是活的
- 如果 `tools/call(start_walking)` 后 `/state.walking = true`，说明整条链是通的

## 最后实际验证通过了什么

最终已经实际验证通过：

- `get_state`
- `show`
- `hide`
- `start_walking`
- `stop_walking`

并且验证方式不是只看日志，而是：

1. 直接走 stdio MCP 调 `tools/call`
2. 再读 app 的 `/state`

其中 `start_walking` 成功后，`/state` 会返回：

- `walking: true`
- `currentAction: "Gallop"`

`stop_walking` 成功后，`/state` 会返回：

- `walking: false`
- `currentAction` 回到某个 idle 动作

## 当前运行方式

### Tauri app

使用 release 包：

- `/Users/liliang/Things/AI/projects/pets/husky-pet/src-tauri/target/release/bundle/macos/husky-pet.app`

### MCP server

使用安装到本机的 release 二进制：

- `/Users/liliang/.local/bin/mcp-pet-server`

Codex 配置里应当指向这个二进制，而不是 `cargo run`。

## 后续建议

### 1. 如果再扩动作控制

继续沿着这条线做：

- app 扩 `POST /commands`
- 前端扩 `window.__HUSKY_PET_CONTROL__`
- MCP server 增加一个 tool 并转发 HTTP

### 2. 不要再回到队列式桥接

这次已经证明：

- 对这个项目来说，队列式中间层只会增加复杂度
- app 直接开本地控制口才是最稳的

### 3. 优先用 release 版验证

这次另一个经验教训是：

- dev 模式和 release 模式容易掺在一起
- 最终对外控制链应以 release 为准

所以之后凡是“外部工具控制桌宠”的验证，都优先用 release 版。
