// Trigger systems generated as plain object specs.
import type { ObjectSpec } from "./objects.js";

const TOGGLE = 1049;
const SPAWN = 1268;

export interface FrameAnimationOptions {
    /** Group of each frame, in display order. */
    frameGroups: number[];
    /** One group per animation step (frames.length when looping, frames.length - 1 otherwise). */
    stepGroups: number[];
    /** Group holding the delayed spawn triggers (spawned once to start, and by itself to loop). */
    loopGroup: number;
    /** Seconds each frame stays visible. */
    frameTime: number;
    loop: boolean;
    /** Where the start triggers go (the player crossing this x starts the animation). */
    x: number;
    y: number;
    /** Start with a touch / spawn instead of the x position. */
    startMode?: "position" | "spawn" | "touch";
    /** Group to put the start triggers in (when startMode is spawn). */
    startGroup?: number;
    editorLayer?: number;
}

export function stepCount(frames: number, loop: boolean): number {
    return loop ? frames : frames - 1;
}

/**
 * Flip-book animation: frame 0 visible at start, then every `frameTime` seconds the next frame group is
 * toggled on and the previous one off. Uses Toggle (1049) and Spawn (1268) triggers only.
 */
export function frameAnimation(o: FrameAnimationOptions): ObjectSpec[] {
    const n = o.frameGroups.length;
    if (n < 2) throw new Error("a frame animation needs at least 2 frames");
    const steps = stepCount(n, o.loop);
    if (o.stepGroups.length < steps) throw new Error(`need ${steps} step groups, got ${o.stepGroups.length}`);
    const specs: ObjectSpec[] = [];
    const base = (x: number, y: number): ObjectSpec => ({
        x,
        y,
        ...(o.editorLayer !== undefined ? { editorLayer: o.editorLayer } : {}),
    });
    const startFlags: Partial<ObjectSpec> =
        o.startMode === "spawn"
            ? { spawnTriggered: true, multiTriggered: true, ...(o.startGroup ? { groups: [o.startGroup] } : {}) }
            : o.startMode === "touch"
              ? { touchTriggered: true }
              : {};

    // Start column: hide every frame but the first, then start the loop.
    let row = 0;
    for (let i = 1; i < n; i++) {
        specs.push({ ...base(o.x, o.y + 30 * row++), ...startFlags, id: TOGGLE, fields: { target_group: o.frameGroups[i]!, activate_group: false } });
    }
    specs.push({ ...base(o.x, o.y + 30 * row++), ...startFlags, id: SPAWN, fields: { target_group: o.loopGroup, delay: 0 } });

    // Loop column: one delayed spawn per step (+ the self-respawn when looping).
    const loopX = o.x + 30;
    row = 0;
    for (let s = 1; s <= steps; s++) {
        specs.push({
            ...base(loopX, o.y + 30 * row++),
            id: SPAWN,
            groups: [o.loopGroup],
            spawnTriggered: true,
            multiTriggered: true,
            fields: { target_group: o.stepGroups[s - 1]!, delay: s * o.frameTime },
        });
    }
    if (o.loop) {
        specs.push({
            ...base(loopX, o.y + 30 * row++),
            id: SPAWN,
            groups: [o.loopGroup],
            spawnTriggered: true,
            multiTriggered: true,
            fields: { target_group: o.loopGroup, delay: n * o.frameTime },
        });
    }

    // Step columns: show frame s, hide frame s-1.
    for (let s = 1; s <= steps; s++) {
        const sx = o.x + 60 + 30 * (s - 1);
        const common = { groups: [o.stepGroups[s - 1]!], spawnTriggered: true, multiTriggered: true };
        specs.push({ ...base(sx, o.y), ...common, id: TOGGLE, fields: { target_group: o.frameGroups[s % n]!, activate_group: true } });
        specs.push({ ...base(sx, o.y + 30), ...common, id: TOGGLE, fields: { target_group: o.frameGroups[s - 1]!, activate_group: false } });
    }
    return specs;
}

export interface SpawnLoopOptions {
    /** Group spawned every period. */
    target: number;
    /** Group holding the looping spawn trigger. */
    loopGroup: number;
    period: number;
    x: number;
    y: number;
    startMode?: "position" | "spawn" | "touch";
    startGroup?: number;
}

/** Spawns `target` every `period` seconds forever, starting when the player crosses x (or on spawn/touch). */
export function spawnLoop(o: SpawnLoopOptions): ObjectSpec[] {
    const startFlags: Partial<ObjectSpec> =
        o.startMode === "spawn"
            ? { spawnTriggered: true, multiTriggered: true, ...(o.startGroup ? { groups: [o.startGroup] } : {}) }
            : o.startMode === "touch"
              ? { touchTriggered: true }
              : {};
    return [
        { x: o.x, y: o.y, ...startFlags, id: SPAWN, fields: { target_group: o.loopGroup, delay: 0 } },
        { x: o.x + 30, y: o.y, id: SPAWN, groups: [o.loopGroup], spawnTriggered: true, multiTriggered: true, fields: { target_group: o.target, delay: 0 } },
        { x: o.x + 30, y: o.y + 30, id: SPAWN, groups: [o.loopGroup], spawnTriggered: true, multiTriggered: true, fields: { target_group: o.loopGroup, delay: o.period } },
    ];
}
