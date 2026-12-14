import assert from "node:assert/strict";
import { test } from "node:test";
import {
    MAX_MARKS,
    MAX_SIDE,
    PLACE_GAP,
    candidateRects,
    firstFreeRect,
    isValidPlacement,
    markElements,
    preferredRect,
    type PlaceMessage,
} from "../src/placement.ts";

const IMAGE_WIDTH = 200;
const IMAGE_HEIGHT = 100;
const SOURCE = { x: 100, y: 50, width: 300, height: 200 };
const AREA = { x: -500, y: -300, width: 1000, height: 600 };
const MARKS = [
    { x: 0, y: 0, w: IMAGE_WIDTH, h: IMAGE_HEIGHT, color: "#558899" },
    { x: 12.5, y: 10, w: 40, h: 20, color: "#aabbcc" },
];
const MESSAGE: PlaceMessage = {
    type: "place",
    marks: MARKS,
    mode: "ellipse",
    width: IMAGE_WIDTH,
    height: IMAGE_HEIGHT,
};

test("positions the result beside a cropped board image using the original proportions", () => {
    assert.deepEqual(preferredRect(IMAGE_WIDTH, IMAGE_HEIGHT, SOURCE, null), {
        x: SOURCE.x + SOURCE.width + PLACE_GAP,
        y: SOURCE.y,
        width: SOURCE.height * 2,
        height: SOURCE.height,
    });
});

test("centres a portrait upload in view and sizes its long side to 480 units", () => {
    const LONG_SIDE = 480;
    const SHORT_SIDE = LONG_SIDE / 2;
    assert.deepEqual(preferredRect(IMAGE_HEIGHT, IMAGE_WIDTH, null, AREA), {
        x: AREA.x + (AREA.width - SHORT_SIDE) / 2,
        y: AREA.y + (AREA.height - LONG_SIDE) / 2,
        width: SHORT_SIDE,
        height: LONG_SIDE,
    });
});

test("skips occupied spots and preserves the gap when finding a free rectangle", () => {
    const preferred = preferredRect(IMAGE_WIDTH, IMAGE_HEIGHT, SOURCE, null);
    const candidates = candidateRects(preferred);
    assert.deepEqual(firstFreeRect(candidates, []), preferred);
    assert.deepEqual(firstFreeRect(candidates, [preferred]), {
        ...preferred,
        x: preferred.x + preferred.width + PLACE_GAP,
    });
    assert.equal(firstFreeRect(candidates, candidates), undefined);
});

test("groups shapes and uses the chosen mark type after the rectangular background", () => {
    const rect = preferredRect(IMAGE_WIDTH, IMAGE_HEIGHT, SOURCE, null);
    for (const [mode, componentType] of [
        ["ellipse", "circle"],
        ["rect", "rect"],
        ["dot", "circle"],
        ["ink", "circle"],
    ] as const) {
        let nextId = 0;
        const [background, detail] = markElements(
            MARKS,
            mode,
            IMAGE_WIDTH,
            rect,
            () => String(nextId++)
        );
        assert.equal(background.type, "shape");
        assert.equal(background.componentType, "rect");
        assert.equal(background.fillColor, MARKS[0].color);
        assert.equal(background.width, rect.width);
        assert.equal(background.height, rect.height);
        assert.equal(detail.type, "shape");
        assert.equal(detail.componentType, componentType);
        assert.equal(detail.groupId, background.groupId);
        assert.notEqual(detail.drawdyElementId, background.drawdyElementId);
        assert.notEqual(detail.drawdyElementId, detail.groupId);
        assert.equal(detail.x, rect.x + MARKS[1].x * 2);
        assert.equal(detail.y, rect.y + MARKS[1].y * 2);
        assert.equal(detail.width, MARKS[1].w * 2);
        assert.equal(detail.height, MARKS[1].h * 2);
        assert.equal(detail.fillColor, MARKS[1].color);
        assert.equal(detail.fillStyle, "solid");
        assert.equal(detail.opacity, 1);
        assert.equal(detail.strokeColor, "transparent");
        assert.equal(detail.strokeWidth, 0);
        assert.equal(detail.cornerRadius, 0);
        assert.equal(detail.roughness, 0);
    }
});

test("accepts placements at the dimension and count limits", () => {
    assert.equal(isValidPlacement(MESSAGE), true);
    assert.equal(
        isValidPlacement({
            ...MESSAGE,
            sourceId: "image-1",
            width: MAX_SIDE,
            height: MAX_SIDE,
            marks: Array.from({ length: MAX_MARKS }, () => MARKS[0]),
        }),
        true
    );
    assert.equal(
        isValidPlacement({
            ...MESSAGE,
            width: 1,
            height: 1,
            marks: [{ x: 0, y: 0, w: 1, h: 1, color: "#aBcDeF" }],
        }),
        true
    );
});

test("rejects unsupported modes, invalid sources, and out-of-range dimensions and counts", () => {
    for (const patch of [
        { mode: "triangle" },
        { sourceId: 42 },
        { sourceId: "" },
        { width: MAX_SIDE + 1 },
        { width: NaN },
        { height: Infinity },
        { height: 0 },
        { height: 1.5 },
        { marks: [] },
        { marks: Array.from({ length: MAX_MARKS + 1 }, () => MARKS[0]) },
        { marks: new Array(1) },
    ]) {
        assert.equal(isValidPlacement({ ...MESSAGE, ...patch }), false);
    }
});

test("rejects malformed colours and marks outside the finite image bounds", () => {
    for (const mark of [null, "mark", [], 42, {}]) {
        assert.equal(isValidPlacement({ ...MESSAGE, marks: [mark] }), false);
    }

    for (const patch of [
        { x: -1 },
        { y: NaN },
        { w: Infinity },
        { h: 0 },
        { x: IMAGE_WIDTH },
        { y: IMAGE_HEIGHT },
        { w: IMAGE_WIDTH + 1 },
        { h: IMAGE_HEIGHT + 1 },
        { color: "red" },
        { color: "#abc" },
        { color: "#abcdef\n" },
        { color: "#ffffff00" },
    ]) {
        assert.equal(
            isValidPlacement({
                ...MESSAGE,
                marks: [{ ...MARKS[0], ...patch }],
            }),
            false
        );
    }
});

test("overlaps blocks at interior seams and preserves the image boundary", () => {
    const [a, b] = markElements(
        [0, 50].map((x) => ({ x, y: 0, w: 50, h: 100, color: "#112233" })),
        "blocks",
        100,
        { x: 10, y: 20, width: 200, height: 200 },
        () => "id"
    );
    assert.equal(a.type, "shape");
    assert.equal(b.type, "shape");
    assert.equal(a.componentType, "rect");
    assert.equal(b.componentType, "rect");
    assert.equal(a.x, 10);
    assert.equal(b.x + b.width, 210);
    assert.equal(a.y, 20);
    assert.equal(b.height, 200);
    assert.ok(a.x + a.width > b.x);
});

test("groups filled facets with scaled vertices and rejects invalid geometry", () => {
    const triangle: [number, number, number, number, number, number] = [
        0, 0, 200, 0, 0, 100,
    ];
    const marks = [MARKS[0], { ...MARKS[0], triangle }];
    const message = { ...MESSAGE, mode: "facets", marks };
    assert.ok(isValidPlacement(message));
    assert.ok(!isValidPlacement({ ...message, mode: "rect" }));
    for (const bad of [
        undefined,
        [0, 0, 0, 0, 0, 1],
        [1, 0, 2, 4, 1, NaN],
        [1, 0, 2, 4, 1, "4"],
        [1, 0, 5, 100, 201, 2],
        [1, 2],
        new Array(6),
    ]) {
        assert.ok(
            !isValidPlacement({
                ...message,
                marks: [marks[0], { ...marks[1], triangle: bad }],
            })
        );
    }
    let id = 0;
    const [background, path] = markElements(
        marks,
        "facets",
        200,
        { x: 20, y: 30, width: 400, height: 200 },
        () => String(++id)
    );
    assert.equal(path.type, "line");
    assert.equal(path.groupId, background.groupId);
    assert.deepEqual(path.from, [20, 30]);
    assert.deepEqual(path.bend, Array(3).fill([420, 30]));
    assert.deepEqual(path.to, [20, 230]);
    assert.equal(path.fillColor, marks[1].color);
});
