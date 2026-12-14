import assert from "node:assert/strict";
import { test } from "node:test";
import { blocks } from "../src/blocks.ts";
import type { Mark } from "../src/fit.ts";
import { ink } from "../src/ink.ts";
import { MAX_MARKS, MAX_SIDE } from "../src/placement.ts";

const SAMPLE_WIDTH = 96;
const SAMPLE_HEIGHT = 48;
const SAMPLE_BUDGET = 432;
const WHITE = [255, 255, 255, 255];
const BLACK = [0, 0, 0, 255];
const TRANSPARENT_BLACK = [0, 0, 0, 0];
const TRANSLUCENT_BLACK = [0, 0, 0, 128];
const MATTE_GRAY = [127, 127, 127, 255];

function createImage(
    width: number,
    height: number,
    pixelAt: (x: number, y: number) => number[]
): Uint8ClampedArray {
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            rgba.set(pixelAt(x, y), (y * width + x) * 4);
        }
    }
    return rgba;
}

function assertMarksStayWithinImageAndUseHexColors(
    marks: Mark[],
    width: number,
    height: number
): void {
    for (const { x, y, w, h, color } of marks) {
        assert.ok([x, y, w, h].every(Number.isFinite));
        assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0);
        assert.ok(x + w <= width && y + h <= height);
        assert.match(color, /^#[0-9a-f]{6}$/);
    }
}

test("emits one block for a uniform source and composites alpha onto white", () => {
    const uniform = createImage(SAMPLE_WIDTH, SAMPLE_HEIGHT, () => [
        16, 32, 64, 255,
    ]);
    assert.deepEqual(
        [...blocks(uniform, SAMPLE_WIDTH, SAMPLE_HEIGHT, MAX_MARKS)],
        [{ x: 0, y: 0, w: SAMPLE_WIDTH, h: SAMPLE_HEIGHT, color: "#102040" }]
    );

    const transparent = new Uint8ClampedArray([
        ...TRANSPARENT_BLACK,
        ...TRANSLUCENT_BLACK,
    ]);
    assert.deepEqual(
        [...blocks(transparent, 2, 1, MAX_MARKS)],
        [
            { x: 0, y: 0, w: 1, h: 1, color: "#ffffff" },
            { x: 1, y: 0, w: 1, h: 1, color: "#7f7f7f" },
        ]
    );
});

test("splits the highest-error block and emits larger leaves first in spatial order", () => {
    const width = 8;
    const height = 8;
    const half = width / 2;
    const SPLIT_BUDGET = 7;
    const image = createImage(width, height, (x, y) => {
        if (x < half && y < half) return (x + y) % 2 ? WHITE : MATTE_GRAY;
        if (x >= half && y >= half) return (x + y) % 2 ? WHITE : BLACK;
        return MATTE_GRAY;
    });

    const marks = [...blocks(image, width, height, SPLIT_BUDGET)];
    assert.deepEqual(
        marks.map(({ x, y, w, h }) => [x, y, w, h]),
        [
            [0, 0, 4, 4],
            [4, 0, 4, 4],
            [0, 4, 4, 4],
            [4, 4, 2, 2],
            [6, 4, 2, 2],
            [4, 6, 2, 2],
            [6, 6, 2, 2],
        ]
    );
});

test("covers each source pixel with exactly one block at each tested budget", () => {
    const ODD_WIDTH = 37;
    const ODD_HEIGHT = 19;
    const LOW_BUDGET = 3;
    for (const [width, height] of [
        [ODD_WIDTH, ODD_HEIGHT],
        [1, MAX_SIDE],
        [MAX_SIDE, 1],
    ]) {
        const image = createImage(width, height, (x, y) =>
            (x + y) % 2 ? BLACK : WHITE
        );
        for (const budget of [1, LOW_BUDGET, SAMPLE_BUDGET, MAX_MARKS]) {
            const marks = [...blocks(image, width, height, budget)];
            assert.ok(marks.length <= budget);
            assert.deepEqual(marks, [
                ...blocks(image.slice(), width, height, budget),
            ]);
            assertMarksStayWithinImageAndUseHexColors(marks, width, height);

            const coverage = new Uint16Array(width * height);
            for (const { x, y, w, h, color } of marks) {
                assert.ok([x, y, w, h].every(Number.isInteger));
                for (let row = y; row < y + h; row++) {
                    for (let column = x; column < x + w; column++) {
                        coverage[row * width + column]++;
                        if (budget >= width * height) {
                            assert.equal(
                                color,
                                (row + column) % 2 ? "#000000" : "#ffffff"
                            );
                        }
                    }
                }
            }
            assert.ok(coverage.every((count) => count === 1));
        }
    }
});

test("starts Ink with a white rectangle and treats transparent colours as white", () => {
    const background = {
        x: 0,
        y: 0,
        w: SAMPLE_WIDTH,
        h: SAMPLE_HEIGHT,
        color: "#ffffff",
    };
    for (const pixel of [WHITE, TRANSPARENT_BLACK]) {
        const image = createImage(SAMPLE_WIDTH, SAMPLE_HEIGHT, () => pixel);
        assert.deepEqual(
            [...ink(image, SAMPLE_WIDTH, SAMPLE_HEIGHT, SAMPLE_BUDGET)],
            [background]
        );
    }

    const blackImage = createImage(SAMPLE_WIDTH, SAMPLE_HEIGHT, () => BLACK);
    assert.deepEqual(
        [...ink(blackImage, SAMPLE_WIDTH, SAMPLE_HEIGHT, 1)],
        [background]
    );

    const translucent = createImage(
        SAMPLE_WIDTH,
        SAMPLE_HEIGHT,
        () => TRANSLUCENT_BLACK
    );
    const matted = createImage(SAMPLE_WIDTH, SAMPLE_HEIGHT, () => MATTE_GRAY);
    assert.deepEqual(
        [...ink(translucent, SAMPLE_WIDTH, SAMPLE_HEIGHT, SAMPLE_BUDGET)],
        [...ink(matted, SAMPLE_WIDTH, SAMPLE_HEIGHT, SAMPLE_BUDGET)]
    );
});

test("places more and larger Ink dots in darker areas and spreads early marks across the image", () => {
    const half = SAMPLE_WIDTH / 2;
    const EARLY_DOT_COUNT = 32;
    const image = createImage(SAMPLE_WIDTH, SAMPLE_HEIGHT, (x) =>
        x < half ? BLACK : MATTE_GRAY
    );
    const [, ...dots] = ink(image, SAMPLE_WIDTH, SAMPLE_HEIGHT, SAMPLE_BUDGET);
    const dark = dots.filter((dot) => dot.x + dot.w / 2 < half);
    const light = dots.filter((dot) => dot.x + dot.w / 2 >= half);
    const meanDiameter = (marks: Mark[]) =>
        marks.reduce((sum, mark) => sum + mark.w, 0) / marks.length;
    assert.ok(dark.length > light.length);
    assert.ok(meanDiameter(dark) > meanDiameter(light));

    const early = dots.slice(0, EARLY_DOT_COUNT);
    for (const left of [true, false]) {
        for (const top of [true, false]) {
            assert.ok(
                early.some(
                    ({ x, y, w, h }) =>
                        x + w / 2 < half === left &&
                        y + h / 2 < SAMPLE_HEIGHT / 2 === top
                )
            );
        }
    }
});

test("emits deterministic and bounded Ink dots within the budget for dark and skinny sources", () => {
    const MIN_DARK_DOT_FRACTION = 0.95;
    for (const [width, height] of [
        [MAX_SIDE, MAX_SIDE],
        [1, MAX_SIDE],
        [MAX_SIDE, 1],
        [1, 1],
    ]) {
        const image = createImage(width, height, () => BLACK);
        const marks = [...ink(image, width, height, MAX_MARKS)];
        assert.ok(marks.length <= MAX_MARKS);
        assert.ok(
            marks.length - 1 >=
                Math.min(width * height, MAX_MARKS - 1) * MIN_DARK_DOT_FRACTION
        );
        assert.deepEqual(marks, [
            ...ink(image.slice(), width, height, MAX_MARKS),
        ]);
        assertMarksStayWithinImageAndUseHexColors(marks, width, height);
        for (const { w, h, color } of marks.slice(1)) {
            assert.equal(w, h);
            assert.equal(color, "#171717");
        }
    }
});
