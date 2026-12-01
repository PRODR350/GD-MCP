# gd-mcp tools

## Conventions

* **Units**: GD units, 1 block = 30. Positions are object **centers**. Grid cells are centered on `15 + 30·n`; a block resting on the ground has `y = 15`. x grows along the level, y grows up.
* **Rotation**: object `rotation` is clockwise degrees (like the editor). Shape angles in `gd_draw` / `gd_build_3d` are counter-clockwise (math convention) and converted for you.
* **Size**: `scale`, `scaleX`, `scaleY` multiply the sprite's native size; `gd_draw` and `gd_build_3d` measure sprites in game (`object.info`) and compute exact scales.
* **Colors**: channel ids 1–999 or names `BG G1 G2 LINE 3DL OBJ P1 P2 LBG MG MG2 BLACK WHITE LIGHTER`.
* **Z**: `zLayer` `B5 B4 B3 B2 B1 Default T1 T2 T3 T4`, `zOrder` integer. Editor layers: `editorLayer`, `editorLayer2`.
* **Symbols**: `"$name"` group, `"@name"` item counter, `"%name"` color channel, `"&name"` collision block. Usable anywhere an id is expected (groups, trigger fields, color fields…). A new symbol gets a free id on first use and keeps it for the session; `gd_free_ids` `list` shows them, `forget` drops some. `text`, `name` and `description` values are never treated as symbols.
* **Undo**: every write is one undo step per call (per 4000-object chunk for huge builds).
* **dryRun**: every build tool can compute without touching the level and returns counts / the object string.

## Look

| Tool | |
| --- | --- |
| `gd_status` | Is the game reachable, is an editor open, level name, object count. |
| `gd_reference` | Offline database: `objects` (search by name/category), `object` (one object: fields, defaults, size), `fields` (trigger fields of an id), `keys` (raw object-string keys), `enums` (easing, gamemode, speed…), `colors`, `units`, `header` (level header keys), `catalog` (live list of every object id the game knows). |
| `gd_get_objects` | Filter (`uids`, `selected`, `ids`, `groups`, `colors`, `types`, `rect`, `editorLayer`, `triggers`) → objects with position, rotation, scale, groups, colors, z, trigger flag; `props:true` adds every raw key; `stats:true` returns counts per id, groups used and bounds. Paged with `limit`/`offset`. |
| `gd_screenshot` | PNG of the editor view, returned as an image Claude can see. `fit` frames a filter, or give `x`/`y`/`zoom`; `hideUI`, `hideGrid`, `width`. |
| `gd_camera` | `get`, `set` (x, y, zoom), `fit` (filter + margin). |
| `gd_level` | `info`, `settings`, `list` (local levels), `open` (by index), `create` (new level by name). |

## Build

### `gd_add_objects`
`objects`: array of object specs — `id` or `object` (name, e.g. `"Move Trigger"`), `x`, `y`, `rotation`, `scale`, `scaleX`, `scaleY`, `flipX`, `flipY`, `warpX`, `warpY`, `groups`, `parentGroups`, `groupParent`, `linkedGroup`, `color1`, `color2`, `hsv1`, `hsv2` (`{h, s, v, sAdd, vAdd}`), `zLayer`, `zOrder`, `editorLayer`, `editorLayer2`, `text`, flags (`dontFade`, `dontEnter`, `noGlow`, `highDetail`, `noTouch`, `hidden`, `passable`, `noEffects`, `noParticles`), trigger activation (`touchTriggered`, `spawnTriggered`, `multiTriggered`), `fields` (named fields of that object, e.g. `{target_group: "$door", move_y: 90, duration: 0.5, easing: "EaseInOut"}`), `props` (raw keys). Also `objectString` (raw), `offset`, `groups` (added to all), `defaults` (start from the game's defaults, on by default), `select`.

### `gd_draw` — precise 2D vector art
`shapes[]`, each with its own style or inheriting the top-level one:

| type | parameters |
| --- | --- |
| `line` | `from`, `to` |
| `polyline` | `points`, `closed`, `smooth` (Catmull-Rom) |
| `polygon` | `points`, `holes`, `smooth` |
| `rect` | `x`, `y`, `w`, `h`, `rotation`, `radius` (rounded) — a plain filled rect is ONE object |
| `circle` | `x`, `y`, `r`, `sprite` (one scaled circle object instead of strips) |
| `ellipse` | `x`, `y`, `rx`, `ry`, `rotation` |
| `ring` | `x`, `y`, `r1`, `r2` |
| `arc` | `x`, `y`, `r`, `start`, `end`, `pie` |
| `regular_polygon` | `x`, `y`, `r`, `sides`, `rotation` |
| `star` | `x`, `y`, `outer`, `inner`, `points`, `rotation` |
| `bezier` | `points` (control points) |
| `spiral` | `x`, `y`, `r0`, `r1`, `turns`, `start` |
| `wave` | `x`, `y`, `length`, `amplitude`, `wavelength`, `phase`, `rotation` |
| `repeat` | `object` (any spec) copied along `path` (+`closed`), around `circle`, or on a `grid`; `count` / `spacing`, `align` (follow the tangent) |

Paint: `fill` (default for closed shapes), `stroke` (thickness; exact miter joins), `cap`, `resolution` (fill strip height, default 2), `gradient` `{from, to, angle}` (brightness multiplier), `segments`. Style: `objectId` (default 211, a colorable square), `color`, `hsv`, `zLayer`, `zOrder`, `groups`, `editorLayer`, `extra` (any spec fields for every piece). `maxObjects` (default 20000).

### `gd_build_3d` — 3D scenes
`objects[]`: `shape` = `box`/`cube` (`size` number or `[w,h,d]`), `sphere` (`radius`, `rings`, `segments`), `icosphere` (`radius`, `subdivisions` 0–4), `cylinder`, `cone` (`radius`, `height`, `segments`), `torus` (`majorRadius`, `tubeRadius`), `pyramid` (`size`, `height`, `sides`), `prism` (`sides`, `radius`, `height`), `tetrahedron`, `octahedron` (`radius`), `plane` (`width`, `depth`, `segments`), `terrain` (`width`, `depth`, `segments`, `amplitude`, `frequency`, `seed`), `helix` (`radius`, `height`, `turns`), `lathe` (`profile` `[[r, y]…]`), `path` (`points`, `closed`), `mesh` (`vertices`, `faces` CCW from outside, `edges`). Per object: `position`, `rotation` `[x,y,z]` degrees, `scale`, `color`, `lineColor`, `faceColors`, `brightness`, `doubleSided`, `spin` (animation).

`camera`: `x`, `y` (where the target appears in the level), `projection` `perspective` (default, `distance` 600) / `orthographic` / `isometric`, `yaw`, `pitch`, `roll`, `zoom`, `target`. 1 unit of 3D = 1 GD unit at the target plane.

Rendering: `mode` `solid` / `wireframe` / `solid+wire` / `points`, back-face culling, painter's sorting into `zOrderRange` (default −99…99), Lambert shading (`light`, `ambient`, `diffuse`) written as HSV brightness so one color channel looks lit, `depthCue`, `hiddenLines`, `perspectiveLines`, `lineWidth`, `pointSize`, `pointObjectId`, `resolution`, `bleed` (strip overlap, hides seams).

`animate`: `{frames, loopTime, cameraYaw, loop, triggerX, triggerY, startMode, startGroup, frameEditorLayers}` renders every frame into its own group (and editor layer) and adds a Toggle + Spawn flip-book that loops forever once started.

### `gd_trigger_system`
* `frame_animation`: `frameGroups` (≥2), `frameTime`, `loop` — shows frame 0 first, then each frame for `frameTime` seconds.
* `spawn_loop`: spawns `target` every `period` seconds forever.
Start: `x`/`y` of the trigger column, `startMode` `position` (player crosses x), `touch`, or `spawn` with `startGroup`.

### `gd_colors`
`get` (`ids`), `set` (`colors[]`: `id`, `hex` or `r,g,b`, `opacity`, `blending`, `playerColor` 0–2, `copyId`, `copyOpacity`, `hsv`). Symbols `%name` allowed.

### `gd_level` `set_settings`
`gamemode` (cube, ship, ball, ufo, wave, robot, spider, swing), `speed` (slow, normal, fast, faster, fastest), `mini`, `dual`, `twoPlayer`, `platformer`, `mirror`, `rotateGameplay`, `reverseGameplay`, `flipGravity`, `songOffset`, `fadeIn`, `fadeOut`, `background`, `ground`, `middleground`, `groundLine`, `font`, `songId`, `audioTrack`, `name`, `description`.

### `gd_level_string`
`export` (to `path` or inline, `headerOnly`) / `import` (`levelString` or `path`; raw, or compressed `H4sI…` / `eJ…`; `clear`, `colors`, `settings`, `offset`).

### `gd_scene` — 2.5D scenes, image to deco, parallax depth
A scene is a set of depth slices (default 512, evenly spaced in parallax speed between `zNear` 0.5 and `zFar` 20). Each slice is one group moved by a Move trigger locked to the camera with mod `f = 1 − 1/z`: depth `z` moves at `1/z` of the camera speed on screen (z 1 = gameplay plane, 2 = half speed, 20 ≈ static sky, < 1 = foreground in front of the player). Slices are created on demand; farther slices always draw first (background slices on `B5`, their glow on `B4`; foreground on `T3`/`T4`). Colors are exact RGB: each object carries the HSV that turns a pure-red channel into its color, one channel per opacity (+ blending for glow). The config is stored in the level (hidden text markers, group `tagGroup`), so it survives sessions.

* `setup` — `scene`, `anchorX` (the slices start following the camera when the player reaches it: keep it ≥ 300 after the level start or any start position), `anchorY` (camera center y there), `horizonY` (eye line far things converge to, default `anchorY`), `zNear`, `zFar`, `slices`, `lockY`, `fog` + `fogDensity` (depth haze of generated pieces), `lag` (camera x minus `anchorX` when the triggers fire; ≈ −65 for a platformer walk), `editorLayer` (default 20). Re-running it updates the scene; structural changes need `force`.
* `image` — paints a picture file (e.g. one the user sent) with circles, squares and triangles. `path`, `x`/`y` (center of the picture when the camera reaches `viewX`), `width`, `shapes` (default 2500), `bands` (depth layers, default 6) with `depth` `auto` (estimated from haze, height and contrast), `flat`, or a depth-map file (white = near, `invertDepth`), `zRange` `[near, far]`, `z` for a flat picture, `kinds`, `alphas`, `glow` (share of additive glow shapes), `crop`, `workWidth`, `extend` (mirrored margins so far bands still fill the view after long camera travel), `backdrop`, `dryRun`, `previewPath`. Each band is fitted with the nearer bands inpainted, so what parallax uncovers looks right. Returns a preview strip: source, painted, camera 300 left, camera 300 right.
* `add` — `objects[]` `{shape ellipse|rect|triangle, x, y, z, w, h, rotation, color, alpha, glow, emissive}` in `space` `world` (true 3D: shows `(x − camera)/z` from the camera at size `w/z`, fogged) or `screen` (as seen at `viewX`).
* `generate` — procedural 3D decoration over a camera range `from`..`to`: `kinds` among `hills`, `ground`, `forest`, `ruins`, `ferns`, `mushrooms`, `vines`, `rays`, `mist`, `fireflies`; `zMin`/`zMax`, `rows`, `density` (items per 1000 screen units), `groundY`, `size`, `palette` (`dark`, `mid`, `light`, `accent`, `glow`, `stone`, `moss`, `sky`), `seed`. Deeper rows are spread wider so the view stays filled the whole way.
* `preview` — renders what the game shows at runtime for one or several `cameraX` (and `cameraY`), from the scene objects in the level (editor screenshots show pre-compensated positions). `width`/`height` of the view, `scale`, `path`.
* `info`, `clear` (`label` removes one pass, otherwise the whole scene). Every build action takes `label`.

Typical: `setup {scene:"forest", anchorX:16000, lag:-65}` → `image {path, x:18000, width:900, extend:0.5, zRange:[4,16], label:"vista"}` → `generate {from:16200, to:19800, zMin:1.4, zMax:3.8, label:"mid"}` → `generate {kinds:["ferns"], zMin:0.55, zMax:0.8, label:"fg"}` → `preview {cameraX:[16400,18000,19600]}` → `gd_playtest` with `track` on slice groups (each moves `f ×` the camera travel).

## Change

| Tool | |
| --- | --- |
| `gd_edit_objects` | Filter + `set` (any spec fields; `null` removes a key), `remove`, `setGroups`, `addGroups`, `removeGroups`; or `edits[]` per uid. |
| `gd_transform_objects` | `move` `{dx, dy}`, `moves[]` (`{uid, x, y}` or `{uid, dx, dy}`), `rotate` `{angle, pivot: {x,y} | "center" | "each", lockRotation}`, `scale` `{factor | factorX/factorY, pivot, moveObjects}`. |
| `gd_delete_objects` | Filter, or `all: true`. |
| `gd_selection` | `get`, `set`, `add`, `clear`. |
| `gd_editor` | `undo`/`redo` (`count`), `save` (`toDisk`), `playtest`, `stop`. |
| `gd_free_ids` | Reserve ids, name symbols, list/forget symbols; `bind` attaches symbols to existing ids (`{"%rim": 1}`) to reuse a level's palette or groups in a new session. |
| `gd_batch` | Several bridge calls executed in one game frame (`stopOnError`). |
| `gd_rpc` | Any bridge method with raw params. |

## Test and reuse

### `gd_playtest` — scripted playtest
Runs an editor playtest with timed inputs and reports what happened. `from {x, y, platformer?}` drops a temporary Start Pos there (removed afterwards; `platformer` flips the level mode for the run and restores it). `inputs[]`: `{at, hold: "right"|"left"|"jump", for}`, `{at, tap}`, `{at, press}` / `{at, release}` (`player2: true` for player 2). `duration` (≤ 45 s), `sample`, `items` (ids or `@symbols` sampled over time), `track` (groups whose objects are followed), `uids`, `stopOnDeath`, `detail: "samples"`. `expect` checks: `alive`, `reachX`, `stayBelowX`, `reachY`, `items {"@key": 1}` / `itemsAtLeast`, `moved [{group | uid, dx, dy, spanX, spanY}]`, `upsideDown` / `sideways` / `goingLeft` (final player 1 orientation) and `ever {upsideDown, sideways, goingLeft}` (held in at least one sample) → `expect.pass`.
Each sample carries the player orientation: `upsideDown` (gravity flipped: gravity portal/trigger, gameplay rotation with the ground up), `sideways` (moving vertically: gameplay rotation move up/down) and `goingLeft` (Reverse, gameplay rotation move left). The summary's `final` includes them, `orientation` lists the changes over time (only when they change) and `detail: "samples"` adds them as 0/1 columns. A mod built before orientation sampling reports these checks as `not sampled`.
A death shows as `reason: "stopped"` before `duration`. End triggers (3600, 1931) do not complete a level inside an editor playtest.

### `gd_mechanisms` — library of tested systems
Templates live in `mcp-server/library/mechanisms/<name>.json`, lessons in `mcp-server/library/knowledge.json`. Each template is a parameterized trigger system with its objects, ports and its own playtest:

* `params` (`default/min/max/desc`), `let` (derived values), `ports` (symbols other mechanisms can wire to).
* `objects[]`: `gd_add_objects` specs where numbers can be `"=expr"` and strings embed `{expr}`; `repeat {var, count}` and `if "expr"` per object. Functions: `abs min max floor ceil round sqrt sin cos tan atan2 pow`.
* Local symbols (`$door`, `@keys`…) get fresh ids per instance; `bind {"$open": "$door1.open"}` wires them to another instance's port.
* `test {from {dx, dy, platformer?}, inputs, duration, items, track, expect}`, relative to the anchor.

Actions: `list` (by `tag`/`category`/`trigger`/`search`), `show`, `place {name, x, y, params, bind, instance, dryRun}`, `instances`, `remove {instance}`, `test {name | instance}` (records the verdict), `save {template}` or `save {name, capture: {filter, anchor}}`, `update {name, patch}`, `delete`, `coverage` (which GD triggers the library exercises), `notes {search}`, `note {topic, text, tags}`.
Read `notes` before building with an unfamiliar trigger: they hold verified field quirks (raw keys, swapped labels, culling, layering).

### Command line
`node dist/cli.js <tool> '<json>'` calls any tool with the same handlers as the MCP server (`--list` prints them). Symbols and placed instances persist between calls in `GD_MCP_STATE` (default `<tmp>/gd-mcp-cli-state.json`).
```
node dist/cli.js gd_mechanisms '{"action":"place","name":"key-door","x":2400,"y":0}'
node dist/cli.js gd_mechanisms '{"action":"test","instance":"key-door1"}'
```

## Recipes

**Door opened by a switch**
```json
gd_add_objects { "objects": [
  { "id": 1, "x": 615, "y": 45, "groups": ["$door"] },
  { "id": 1, "x": 615, "y": 75, "groups": ["$door"] },
  { "object": "Move Trigger", "x": 555, "y": 165, "fields": { "target_group": "$door", "move_y": 90, "duration": 0.6, "easing": "EaseInOut" } }
] }
```

**Neon ring of spikes around a glowing orb**
```json
gd_draw { "color": "%neon", "zLayer": "T1", "shapes": [
  { "type": "ring", "x": 900, "y": 300, "r1": 80, "r2": 90 },
  { "type": "circle", "x": 900, "y": 300, "r": 40, "sprite": true },
  { "type": "repeat", "object": { "id": 8 }, "circle": { "x": 900, "y": 300, "r": 120 }, "count": 16, "align": true }
] }
```

**Rotating 3D gem**
```json
gd_build_3d { "color": "%gem", "camera": { "x": 1500, "y": 330, "pitch": 15 },
  "objects": [ { "shape": "octahedron", "radius": 70, "spin": [0, 90, 0] } ],
  "animate": { "frames": 12, "loopTime": 1.2 } }
```

## Bridge methods

`ping`, `status`, `level.info`, `level.list`, `level.settings.get`, `level.settings.set`, `level.string.get`, `editor.open`, `editor.undo`, `editor.redo`, `editor.save`, `editor.playtest`, `editor.screenshot`, `camera.get`, `camera.set`, `colors.get`, `colors.set`, `ids.free`, `catalog.list`, `object.info`, `objects.add`, `objects.get`, `objects.edit`, `objects.delete`, `objects.move`, `objects.rotate`, `objects.scale`, `objects.select`, `objects.stats`, `selection.get`, `play.script`, `play.input`, `play.state`.
