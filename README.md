# GD-MCP — build Geometry Dash levels with Claude

Two parts:

| Part | What it does |
| --- | --- |
| [`mod/`](mod) — **GD MCP Bridge** (Geode mod) | Runs inside Geometry Dash (Geode 6.1, GD 2.2091, Windows / macOS / Android / iOS). Exposes the open level editor as a local JSON-RPC bridge on `127.0.0.1:47821`: objects, triggers, groups, colors, level settings, camera, undo, playtest, screenshots. |
| [`mcp-server/`](mcp-server) — **gd-mcp** (Node MCP server) | Gives Claude Code 23 tools on top of the bridge: object CRUD with named trigger fields, symbolic ids (`$door`, `@coins`), precise 2D vector drawing, a real 3D renderer (shaded meshes, perspective / isometric cameras, animated flip-books), 2.5D parallax scenes on hundreds of depth slices with image-to-deco painting, trigger systems, screenshots Claude can look at, level-string import/export. |

```
Claude Code ──stdio──> gd-mcp (Node) ──HTTP 127.0.0.1:47821──> GD MCP Bridge (Geode mod) ──> level editor
```

## Install (Windows, Steam)

Prerequisites: [Geode](https://geode-sdk.org) installed in Geometry Dash, Node.js 22+, [GitHub CLI](https://cli.github.com) logged in (`gh auth login`), Claude Code.

```powershell
./scripts/setup.ps1
```

This builds and tests the MCP server, downloads the latest mod build (release, else the latest CI artifact) into `Geometry Dash\geode\mods`, and registers the `geometry-dash` MCP server in Claude Code (user scope). Options: `-SkipMod`, `-SkipClaude`, `-GdPath <folder>`, `-Port <n>`, `-Token <secret>`, `-Scope user|project|local`.

Only the mod: `./scripts/install-mod.ps1` (`-FromCI` to skip releases, `-GeodeFile <file>` for a local build).

Manual registration (any MCP client):

```json
{ "mcpServers": { "geometry-dash": { "command": "node", "args": ["<repo>/mcp-server/dist/index.js"], "env": { "GD_MCP_PORT": "47821" } } } }
```

Opening this repository in Claude Code also picks up [`.mcp.json`](.mcp.json).

Then: start Geometry Dash, open a level in the editor, and talk to Claude — *"check gd_status, then build a neon castle at x 600 with a rotating 3D gem above it"*.

## Builds

* **Mod** — [`.github/workflows/build-mod.yml`](.github/workflows/build-mod.yml) builds with `geode-sdk/build-geode-mod` for Windows, macOS, iOS, Android32 and Android64 on every push touching `mod/`, combines them into one `.geode` (artifact `gd-mcp-mod`), and publishes a GitHub release on `v*` tags.
* **Geode updates** — [`.github/workflows/geode-update.yml`](.github/workflows/geode-update.yml) checks the [Geode API](https://api.geode-sdk.org/v1/loader/versions/latest) every 6 hours. On a new stable Geode (or GD) version it bumps `mod/mod.json` (geode, gd, mod version + changelog) on a `geode-update/vX` branch, builds every platform, then fast-forwards `main`, tags the next version and publishes the release. If the build fails it opens a `geode-update` issue and waits until that issue is closed before retrying. Manual run: Actions → *Follow Geode updates* → Run workflow (`force`, `dry_run`).
* **MCP server** — [`.github/workflows/mcp-server.yml`](.github/workflows/mcp-server.yml) builds and runs the test suite on Node 22/24, Linux and Windows.

Local server dev: `cd mcp-server && npm ci && npm run build && npm test`.

## Mod settings

| Setting | Default | |
| --- | --- | --- |
| Enable bridge | on | |
| Port | 47821 | must match `GD_MCP_PORT` |
| Bind address | 127.0.0.1 | `0.0.0.0` only to drive a phone/tablet from the PC — set a token then |
| Auth token | empty | sent by the server as `GD_MCP_TOKEN` |
| Show notifications | on | toast when the level is edited |
| Request timeout | 60 s | max wait for the game's main thread |

Server environment: `GD_MCP_HOST` (127.0.0.1), `GD_MCP_PORT` (47821), `GD_MCP_TOKEN`, `GD_MCP_TIMEOUT_MS` (120000).

## Tools

See [docs/tools.md](docs/tools.md) for every tool, the coordinate conventions and recipes. Short list:

* **Look**: `gd_status`, `gd_level` (info/settings/list/open/create), `gd_get_objects` (filters + stats), `gd_screenshot` (PNG returned to Claude), `gd_camera`, `gd_reference` (object ids, trigger fields, enums, colors, units).
* **Build**: `gd_add_objects`, `gd_draw`, `gd_build_3d`, `gd_scene` (parallax depth slices, pictures painted into deco, procedural 3D forests), `gd_trigger_system`, `gd_colors`, `gd_level` set_settings, `gd_level_string` import.
* **Change**: `gd_edit_objects`, `gd_transform_objects` (move/rotate/scale around pivots), `gd_delete_objects`, `gd_selection`, `gd_editor` (undo/redo/save/playtest).
* **Test and reuse**: `gd_playtest` (scripted runs with pass/fail checks), `gd_mechanisms` (library of playtest-verified trigger systems in `mcp-server/library`, placed with parameters and wired together). Every tool also runs from the shell: `node mcp-server/dist/cli.js <tool> '<json>'`.
* **Low level**: `gd_batch` (many bridge calls in one game frame), `gd_rpc`, `gd_free_ids`, `gd_level_string` export.

## Bridge protocol

`POST /rpc` with `{"method": "...", "params": {...}}` or `{"batch": [...], "stopOnError": true}` → `{"ok": true, "result": ...}` / `{"ok": false, "error": "..."}`. `GET /health` → `{"ok": true, "result": {"name": "GD MCP Bridge", "protocol": 1}}` (answered off the main thread). Header `Authorization: Bearer <token>` when a token is set. All commands run on the game's main thread; a batch runs entirely inside one frame. Methods are listed in [docs/tools.md](docs/tools.md#bridge-methods).

## License

MIT
