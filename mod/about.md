# GD MCP Bridge

Exposes the level editor to **Claude Code** (or any MCP client) through a local JSON-RPC bridge, so levels can be built from a chat: objects, triggers, groups, color channels, level settings, camera and screenshots of the editor.

1. Install this mod and open a level in the editor.
2. Start the `gd-mcp` MCP server (see the repository README) and ask Claude to build.

By default the bridge only listens on `127.0.0.1` (this computer). Settings let you change the port, add an auth token or allow LAN access for mobile.
