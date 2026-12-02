# v1.0.4
- Level saves: a level that sets item 9996 (setting "save-item") above 0 gets its persistent items and timers saved when you leave it, and restored the next time you play it. GD alone forgets them when the level closes.

# v1.0.3
- Skin colors for Globed: a level can set items 9997/9998/9999 (setting "skin-items") to the main/secondary/glow colors (0xRRGGBB) other players see on your icon. Your saved icon is not changed; it is resent when you leave the level. Globed is an optional dependency.

# v1.0.2
- Down key: Down arrow / S spawn the "down-group" setting (default 9999) while playing, so levels get a 4th direction. play.input / play.script accept button "down".

# v1.0.1
- Screenshots render the whole editor view (they only captured its bottom-left corner).
- Camera, rect filters, pivots, absolute moves and bounds use level coordinates like objects (ground top = y 0).

# v1.0.0
- Initial release: JSON-RPC bridge (objects, triggers, groups, colors, level settings, camera, undo/redo, save, playtest, object catalog, editor screenshots).
