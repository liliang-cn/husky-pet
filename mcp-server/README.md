# husky-pet MCP Server

This MCP server exposes the local Tauri desktop pet to external LLM tools.

## What it controls

- show / hide the pet window
- start / stop walking
- reset pose
- play a named action / animation
- query current state
- list available actions reported by the running pet app

## Architecture

The MCP server is a thin stdio MCP layer.

It does **not** maintain its own command queue or state store.

Instead, it forwards requests to the running Tauri app over local HTTP:

- Tauri app control API: `http://127.0.0.1:47831`
- MCP transport: `stdio`

## Running

Start the Tauri app first, then run the MCP server:

```bash
cd mcp-server
cargo run
```

For production / client config, prefer the built binary instead of `cargo run`.

## Example MCP client config

```json
{
  "mcpServers": {
    "husky-pet": {
      "command": "/Users/liliang/.local/bin/mcp-pet-server",
      "args": []
    }
  }
}
```

## Example tools

- `show`
- `hide`
- `toggle_visibility`
- `start_walking`
- `stop_walking`
- `reset_pose`
- `play_action`
- `get_state`
- `list_actions`
