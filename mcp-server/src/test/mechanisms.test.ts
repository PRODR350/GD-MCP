import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { evalExpr, interpolate } from "../gd/expr.js";
import { captureTemplate, instantiate, resolveParams, type Mechanism } from "../gd/mechanisms.js";

test("evalExpr: precedence, functions, ternary, comparisons", () => {
    assert.equal(evalExpr("1 + 2 * 3", {}), 7);
    assert.equal(evalExpr("(1 + 2) * 3", {}), 9);
    assert.equal(evalExpr("2 ** 3 ** 2", {}), 512);
    assert.equal(evalExpr("-n * 30 + 15", { n: 2 }), -45);
    assert.equal(evalExpr("max(a, 4) % 3", { a: 7 }), 1);
    assert.equal(evalExpr("i > 2 ? 10 : 20", { i: 3 }), 10);
    assert.equal(evalExpr("!(i == 1) && i < 5", { i: 2 }), 1);
    assert.equal(Math.round(evalExpr("cos(rad(60)) * 100", {})), 50);
    assert.throws(() => evalExpr("foo + 1", {}), /unknown variable 'foo'/);
    assert.throws(() => evalExpr("process.exit()", {}), /bad expression|unknown/);
});

test("interpolate replaces {expr} in strings", () => {
    assert.equal(interpolate("$seg{i+1}", { i: 2 }), "$seg3");
    assert.equal(interpolate("Zone {n}", { n: 4 }), "Zone 4");
});

const door: Mechanism = {
    name: "door",
    params: { height: { default: 3, min: 1, max: 10 }, gap: { default: 2 } },
    let: { h: "height * 30" },
    ports: { open: { symbol: "$open" } },
    objects: [
        { id: 1, x: 0, y: "=15 + i * 30", groups: ["$door"], color1: "%rim", repeat: { var: "i", count: "height" } },
        { id: 901, x: "=gap * 30", y: 0, fields: { target_group: "$door", move_y: "=h" }, groups: ["$open"], spawnTriggered: true },
        { id: 914, x: 0, y: "=h + 30", text: "Door {height}", if: "height > 2" },
    ],
};

test("instantiate: params, let, repeat, if, local symbols and shared colors", () => {
    const a = instantiate(door, { x: 100, y: 0, instance: "d1" });
    assert.equal(a.specs.length, 5);
    assert.deepEqual(a.specs.slice(0, 3).map((s) => s.y), [15, 45, 75]);
    assert.equal(a.specs[0]!.x, 100);
    assert.deepEqual(a.specs[0]!.groups, ["$d1.door"]);
    assert.equal(a.specs[0]!.color1, "%rim");
    assert.equal((a.specs[3]!.fields as Record<string, unknown>).move_y, 90);
    assert.equal(a.specs[3]!.x, 160);
    assert.equal(a.specs[4]!.text, "Door 3");
    assert.equal(a.ports.open, "$d1.open");

    const b = instantiate(door, { x: 0, y: 0, instance: "d2", params: { height: 1 }, bind: { $open: "$switch1.out" } });
    assert.equal(b.specs.length, 2);
    assert.deepEqual(b.specs[1]!.groups, ["$switch1.out"]);
    assert.equal(b.ports.open, "$switch1.out");
});

test("resolveParams checks ranges and unknown params", () => {
    assert.throws(() => resolveParams(door, { height: 20 }), /above its maximum/);
    assert.throws(() => resolveParams(door, { width: 2 }), /unknown param 'width'/);
    assert.equal(resolveParams(door, { height: 2 }).h, 60);
});

test("captureTemplate: relative positions, owned groups and items become local symbols", () => {
    const raws = [
        "1,1,2,130,3,45,57,7.8",
        "1,901,2,160,3,15,51,7,28,0,29,90,62,1",
        "1,1817,2,190,3,15,80,3,77,1",
        "1,1616,2,220,3,15,51,99",
    ];
    const { template, external } = captureTemplate(raws, { x: 100, y: 15 }, { name: "cap" } as Mechanism);
    assert.equal(template.objects[0]!.x, 30);
    assert.equal(template.objects[0]!.y, 30);
    assert.deepEqual(template.objects[0]!.groups, ["$g7", "$g8"]);
    assert.equal((template.objects[1]!.props as Record<string, unknown>)["51"], "$g7");
    assert.equal((template.objects[2]!.props as Record<string, unknown>)["80"], "@i3");
    assert.equal((template.objects[3]!.props as Record<string, unknown>)["51"], "99");
    assert.deepEqual(external.groups, [99]);
    const inst = instantiate(template, { x: 0, y: 0, instance: "c1" });
    assert.deepEqual(inst.specs[0]!.groups, ["$c1.g7", "$c1.g8"]);
});

test("every library mechanism expands with its default params", () => {
    const dir = new URL("../../library/mechanisms/", import.meta.url);
    let files: string[] = [];
    try {
        files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    } catch {
        return;
    }
    for (const f of files) {
        const m = JSON.parse(readFileSync(new URL(f, dir), "utf8")) as Mechanism;
        assert.equal(`${m.name}.json`, f, `file name of ${f}`);
        const inst = instantiate(m, { x: 0, y: 0, instance: "t" });
        assert.ok(inst.specs.length > 0, `${m.name} has objects`);
    }
});
