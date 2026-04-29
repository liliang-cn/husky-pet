# 用 Rust 写一个属于自己的 MCP Server：以桌面哈士奇为例

最近 MCP（Model Context Protocol）越来越火，几乎所有主流 AI 客户端——Claude Desktop、Codex、Cursor、Cherry Studio——都已经原生支持。它本质上做的事情非常朴素：**让大模型能调到你本地或远端的"工具"**。

很多人翻完官方文档之后还是会卡住：协议长什么样？stdio 和 HTTP 怎么选？工具调用是怎么从 LLM 一路流到我自己代码里的？

这篇文章不堆规范，而是用一个能跑、能玩、能给同事 demo 的真实项目来拆——**桌面哈士奇 husky-pet**：一只跑在你桌面上的 3D 哈士奇，让 Claude 一句话就能让它走起来、停下、换动作。

读完你会明白：MCP server 长什么样、和宿主 App 怎么解耦、调试链路怎么搭、哪些坑绝对不要踩。

## 一、先看效果，再讲架构

husky-pet 的玩法很简单：

- 桌面上一只 Three.js 渲染的哈士奇，外壳是 Tauri；
- 在 Claude Desktop 里说一句"让狗子开始走"，它就真的跑起来；
- 说"停下坐着"，它就坐下；
- 还能问"它现在在干嘛"，会拿到当前动作名。

整条链路里有四个角色：

```text
MCP Client (Claude / Codex)
        │  stdio
        ▼
  mcp-pet-server          ← 我们这次的主角
        │  HTTP
        ▼
  Tauri App (127.0.0.1:47831)
        │  eval JS
        ▼
  Three.js 桌宠页面
```

很多人会下意识把 MCP server 和宿主 App 写在一起，这是第一个大坑，下面会展开。

## 二、官方架构里你只需要记住这几件事

按照 [MCP 官方架构文档](https://modelcontextprotocol.io/docs/learn/architecture)，整套协议分两层：

- **Data layer**：基于 JSON-RPC 2.0 的协议，定义了 `initialize`、`tools/list`、`tools/call`、各种通知等消息；
- **Transport layer**：负责把 JSON-RPC 消息送过去，主要两种实现——**stdio** 和 **Streamable HTTP**。

参与方有三个：

- **Host**：AI 应用本身（Claude Desktop、Cursor 这类）；
- **Client**：Host 内部为每个 server 建的连接代理；
- **Server**：你今天要写的这玩意儿，对外暴露三种 primitive——**Tools / Resources / Prompts**。

对绝大多数人来说，第一个 server 只关心 **Tools** 这一种 primitive 就够了。本文的 husky-pet 就只暴露 tools。

## 三、为什么选 stdio + 本地 HTTP 这套组合

桌面端工具几乎一律用 stdio，原因有三：

1. **客户端启动它最方便**。Claude Desktop 配置里写一个命令路径，进程它来拉，不用你长跑端口；
2. **生命周期跟客户端绑死**。客户端关，server 自动退；不会留僵尸进程；
3. **零网络配置**。不用考虑端口冲突、防火墙、TLS。

但 stdio 有个本质限制：**它只是 MCP 通道，不适合承载真正的业务**。比如桌宠这只狗，需要操作窗口、调 GPU、加载模型，这些活该留给 Tauri App。

所以最干净的分层是：

- **MCP server 只做协议适配**，是一层薄薄的翻译；
- **真实状态和能力放在 App**，对外暴露一个本地 HTTP 接口；
- **MCP server 把工具调用翻译成 HTTP 请求**，转发给 App。

Tauri 这边监听的是 `127.0.0.1:47831`，对外只开四个口：

```text
GET  /health     # 探活
GET  /state      # 读当前状态
POST /state      # 修改状态
POST /commands   # 执行命令
```

App 是**唯一状态源**。MCP server 不缓存、不维护队列、不模拟数据，纯转发。

## 四、用 rmcp 写一个 stdio MCP Server

Rust 生态里写 MCP server 现在最顺手的库是 [`rmcp`](https://github.com/modelcontextprotocol/rust-sdk)。`Cargo.toml` 关键依赖：

```toml
[dependencies]
rmcp = { version = "1.3.0", features = ["server"] }
schemars = "1.2.1"
serde = { version = "1.0", features = ["derive"] }
serde_json = "1.0"
tokio = { version = "1.50", features = ["full"] }
ureq = "3"
```

`schemars` 自动生成工具的 JSON Schema，`ureq` 用来打本地 HTTP，这两个是这个架构的关键。

### 1. 定义命令和状态

```rust
#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum PetControlCommand {
    ShowWindow,
    HideWindow,
    StartWalking,
    StopWalking,
    ResetPose,
    PlayAction { name: String },
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct PetState {
    visible: bool,
    walking: bool,
    current_action: Option<String>,
    available_actions: Vec<String>,
}
```

注意 `JsonSchema`：MCP 协议里 `tools/list` 返回的每个工具都需要 `inputSchema`，让 LLM 知道字段含义。手写 schema 的活全部交给 `schemars`。

### 2. 实现一个 ToolRouter

`rmcp` 的精髓就两个宏：`#[tool_router]` 和 `#[tool]`。每个标了 `#[tool]` 的方法会被自动注册成 MCP 工具，描述就是宏参数里的 `description`——**LLM 就靠这段话决定要不要用你这把工具**，所以请认真写。

```rust
#[tool_router]
impl PetControlServer {
    #[tool(description = "Start the husky walking/running animation")]
    fn start_walking(&self) -> Result<String, McpError> {
        self.send_http_command(&PetControlCommand::StartWalking)?;
        Ok("Desktop pet started walking.".into())
    }

    #[tool(description = "Play a specific pet action or animation clip")]
    fn play_action(
        &self,
        Parameters(args): Parameters<PlayActionArgs>,
    ) -> Result<String, McpError> {
        self.send_http_command(&PetControlCommand::PlayAction {
            name: args.name.clone(),
        })?;
        Ok(format!("Requested pet action: {}.", args.name))
    }

    #[tool(description = "Get the current pet state")]
    fn get_state(&self) -> Result<String, McpError> {
        let state = self.state_snapshot()?;
        serde_json::to_string_pretty(&state).map_err(/* ... */)
    }
}
```

每个工具方法底下的 `send_http_command` 没什么魔法：

```rust
fn send_http_command(&self, cmd: &PetControlCommand) -> Result<(), McpError> {
    ureq::post("http://127.0.0.1:47831/commands")
        .content_type("application/json")
        .send(serde_json::to_string(cmd).unwrap())
        .map_err(|e| McpError::internal_error(
            "pet_command_request_failed",
            Some(json!({ "message": e.to_string() })),
        ))?;
    Ok(())
}
```

整段代码里**完全没有 MCP 协议解析**——JSON-RPC 2.0、`tools/list`、`tools/call`、生命周期握手，都被 rmcp 帮你做掉了。

### 3. 注册 ServerHandler 并启动 stdio

```rust
#[tool_handler]
impl ServerHandler for PetControlServer {
    fn get_info(&self) -> ServerInfo {
        ServerInfo::new(ServerCapabilities::builder().enable_tools().build())
            .with_instructions("Control the Husky desktop pet.")
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let server = PetControlServer::new();
    let transport = (tokio::io::stdin(), tokio::io::stdout());
    server.serve(transport).await?.waiting().await?;
    Ok(())
}
```

`(stdin, stdout)` 这两行就是 stdio transport。`cargo build --release` 出二进制，丢进 `~/.local/bin/`，结束。

## 五、宿主 App：把"能力"挪到这一侧

很多人写到这里就只关心 MCP server，但前面说过——**真正干活的是 App**。Tauri 这边在 `src-tauri/src/lib.rs` 监听本地 HTTP，把 `POST /commands` 的请求按 `kind` 分发：

- 窗口类（show/hide/toggle）直接在 Rust 里处理；
- 动画类（start_walking / stop_walking / play_action）转发给前端。

前端在 `src/main.js` 里挂一个全局：

```javascript
window.__HUSKY_PET_CONTROL__ = (cmd) => {
  // 切动画、播 clip、调 Three.js mixer ...
};
```

Rust 收到动作类命令后，直接 `eval`：

```js
window.__HUSKY_PET_CONTROL__?.({ kind: "start_walking" })
```

这样的好处是：**前端只暴露一个入口，不需要轮询任何命令队列**。

## 六、踩过的坑：先把这条链路拆干净

我在第一版里把三件事揉一起了：

- MCP 协议层；
- mcp-pet-server；
- Tauri App 内部控制桥。

结果就是工具看似"返回成功"，但桌面上不一定有动作；很难判断到底是 MCP 不通，还是 App 没收到命令。

收敛后的规则是三条：

### 1. 单一事实来源

宠物当前状态来自 App 的 `/state`，不是 MCP server 自己猜的。MCP server 不维护任何状态。

### 2. 协议边界清楚

- MCP 只存在于：客户端 ↔ mcp-pet-server；
- HTTP 只存在于：mcp-pet-server ↔ Tauri App。

不要再把这两层揉在一起。

### 3. 可以分别验证

- `curl 127.0.0.1:47831/state` 正常 → App 控制口活的；
- 单独走 stdio 调 `tools/list` 正常 → MCP 层活的；
- 调 `tools/call(start_walking)` 后再读 `/state.walking == true` → 整条链通了。

这三步能分开，调 bug 就快。揉一起，就只能靠玄学。

## 七、不用 Rust 工具链，直接下预编译二进制

如果你只是想玩一下、不想装 Rust，可以直接从 GitHub Release 拿到预编译好的 `mcp-pet-server`：

- 项目地址：<https://github.com/liliang-cn/husky-pet>
- 下载页：<https://github.com/liliang-cn/husky-pet/releases/latest>

CI（`.github/workflows/release.yml`）会在每次打 tag 时自动给三个平台出二进制：

| 平台 | 文件名 |
| --- | --- |
| Apple Silicon Mac (M1/M2/M3) | `mcp-pet-server-aarch64-apple-darwin.tar.gz` |
| Intel Mac | `mcp-pet-server-x86_64-apple-darwin.tar.gz` |
| Windows x64 | `mcp-pet-server-x86_64-pc-windows-msvc.zip` |

### macOS 安装

```bash
# 下载（按你机器选 aarch64 或 x86_64）
curl -L -o mcp-pet-server.tar.gz \
  https://github.com/liliang-cn/husky-pet/releases/latest/download/mcp-pet-server-aarch64-apple-darwin.tar.gz

# 解压并安装到 ~/.local/bin
tar -xzf mcp-pet-server.tar.gz
mkdir -p ~/.local/bin
mv mcp-pet-server ~/.local/bin/
chmod +x ~/.local/bin/mcp-pet-server

# macOS Gatekeeper 第一次会拦，去掉隔离属性即可
xattr -d com.apple.quarantine ~/.local/bin/mcp-pet-server 2>/dev/null || true
```

### Windows 安装

PowerShell 里：

```powershell
# 下载
Invoke-WebRequest `
  -Uri "https://github.com/liliang-cn/husky-pet/releases/latest/download/mcp-pet-server-x86_64-pc-windows-msvc.zip" `
  -OutFile "mcp-pet-server.zip"

# 解压到 %USERPROFILE%\bin
Expand-Archive -Path mcp-pet-server.zip -DestinationPath "$env:USERPROFILE\bin" -Force
```

记下绝对路径，比如 `C:\Users\you\bin\mcp-pet-server.exe`，下一步要用。

## 八、装到 Claude Desktop / Codex 用起来

`mcp-pet-server` 是 stdio server，只要在客户端配置里写一行就行。

**macOS / Linux**：

```json
{
  "mcpServers": {
    "husky-pet": {
      "command": "/Users/you/.local/bin/mcp-pet-server",
      "args": []
    }
  }
}
```

**Windows**：

```json
{
  "mcpServers": {
    "husky-pet": {
      "command": "C:\\Users\\you\\bin\\mcp-pet-server.exe",
      "args": []
    }
  }
}
```

Claude Desktop 启动时会自动 spawn 这个二进制，走完 `initialize` 握手，列出 9 个工具。然后你就可以在对话里说：

> 帮我让桌面上那只哈士奇跑起来，30 秒后停下。

LLM 会自己拼出 `tools/call` 调 `start_walking`，等够时间再调 `stop_walking`，整套链路自动跑通。

> 注意：MCP server 只是控制通道，真正的 3D 桌宠 App 仍然要先运行起来（监听 `127.0.0.1:47831`），不然 server 转发出去的 HTTP 请求没人接。

## 九、一些落地建议

1. **第一个 server 只暴露 tools**。Resources 和 Prompts 等真有需要再加，别一上来就追大而全；
2. **`description` 写人话**。LLM 就是看这段决定调不调你的工具，写得越清楚被调用率越高；
3. **入参一定带 schema**。`schemars` 自动生成，省事且可靠，错误也少；
4. **能力在 App、协议在 server**。状态源只有一个，调试链路才能拆开；
5. **不要在 stdio server 里写 println**。stdout 是 MCP 通道，乱写 println 会污染 JSON-RPC 报文，调试用 stderr 或文件；
6. **优先发布 release 二进制**而不是 `cargo run`。每次 `cargo run` 都要走 build，stdio 会被 build 输出污染。

## 十、收个尾

桌面哈士奇这个例子够小，但麻雀虽小五脏俱全：协议层、传输层、宿主 App、前端控制，全都能照着这条思路走一遍。

回到 MCP 本身——它真正的价值不是协议本身有多漂亮，而是**让"工具"这件事有了通用接口**。你写一个 server，全世界的 MCP 客户端都能用；你装一个 client，全世界的 MCP server 都能接进来。

下次再看到一个工具想接 LLM，不要再去想"我怎么塞 prompt 里"，先想想"它能不能变成一个 MCP server"。

Husky 已经在我桌面上跑起来了，你呢？
