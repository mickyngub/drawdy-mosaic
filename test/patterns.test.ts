import assert from "node:assert/strict";
import { test } from "node:test";
import { blocks } from "../src/blocks.ts";
import type { Mark } from "../src/fit.ts";
import { ink } from "../src/ink.ts";

const maxBudget = 4_650;
const maxSide = 384;
const sampleWidth = 96;
const sampleHeight = 48;
const sampleBudget = 432;
const white = [255, 255, 255, 255];
const black = [0, 0, 0, 255];
const transparentBlack = [0, 0, 0, 0];
const translucentBlack = [0, 0, 0, 128];
const matteGray = [127, 127, 127, 255];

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

test("Blocks emits one rectangle for a uniform source and composites alpha onto white.", () => {
    const uniform = createImage(sampleWidth, sampleHeight, () => [
        16, 32, 64, 255,
    ]);
    assert.deepEqual(
        [...blocks(uniform, sampleWidth, sampleHeight, maxBudget)],
        [{ x: 0, y: 0, w: sampleWidth, h: sampleHeight, color: "#102040" }]
    );

    const transparent = new Uint8ClampedArray([
        ...transparentBlack,
        ...translucentBlack,
    ]);
    assert.deepEqual(
        [...blocks(transparent, 2, 1, maxBudget)],
        [
            { x: 0, y: 0, w: 1, h: 1, color: "#ffffff" },
            { x: 1, y: 0, w: 1, h: 1, color: "#7f7f7f" },
        ]
    );
});

test("Blocks splits the highest-error leaf and emits larger leaves first in spatial order.", () => {
    const width = 8;
    const height = 8;
    const half = width / 2;
    const splitBudget = 7;
    const image = createImage(width, height, (x, y) => {
        if (x < half && y < half) return (x + y) % 2 ? white : matteGray;
        if (x >= half && y >= half) return (x + y) % 2 ? white : black;
        return matteGray;
    });

    const marks = [...blocks(image, width, height, splitBudget)];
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

test("Blocks covers every source pixel exactly once at any tested budget.", () => {
    const oddWidth = 37;
    const oddHeight = 19;
    const lowBudget = 3;
    for (const [width, height] of [
        [oddWidth, oddHeight],
        [1, maxSide],
        [maxSide, 1],
    ]) {
        const image = createImage(width, height, (x, y) =>
            (x + y) % 2 ? black : white
        );
        for (const budget of [1, lowBudget, sampleBudget, maxBudget]) {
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

test("Ink starts with a white rectangle and treats transparent colors as white.", () => {
    const background = {
        x: 0,
        y: 0,
        w: sampleWidth,
        h: sampleHeight,
        color: "#ffffff",
    };
    for (const pixel of [white, transparentBlack]) {
        const image = createImage(sampleWidth, sampleHeight, () => pixel);
        assert.deepEqual(
            [...ink(image, sampleWidth, sampleHeight, sampleBudget)],
            [background]
        );
    }

    const blackImage = createImage(sampleWidth, sampleHeight, () => black);
    assert.deepEqual(
        [...ink(blackImage, sampleWidth, sampleHeight, 1)],
        [background]
    );

    const translucent = createImage(
        sampleWidth,
        sampleHeight,
        () => translucentBlack
    );
    const matted = createImage(sampleWidth, sampleHeight, () => matteGray);
    assert.deepEqual(
        [...ink(translucent, sampleWidth, sampleHeight, sampleBudget)],
        [...ink(matted, sampleWidth, sampleHeight, sampleBudget)]
    );
});

test("Ink places more and larger dots in darker areas and spreads early marks across the image.", () => {
    const half = sampleWidth / 2;
    const earlyDotCount = 32;
    const image = createImage(sampleWidth, sampleHeight, (x) =>
        x < half ? black : matteGray
    );
    const [, ...dots] = ink(image, sampleWidth, sampleHeight, sampleBudget);
    const dark = dots.filter((dot) => dot.x + dot.w / 2 < half);
    const light = dots.filter((dot) => dot.x + dot.w / 2 >= half);
    const meanDiameter = (marks: Mark[]) =>
        marks.reduce((sum, mark) => sum + mark.w, 0) / marks.length;
    assert.ok(dark.length > light.length);
    assert.ok(meanDiameter(dark) > meanDiameter(light));

    const early = dots.slice(0, earlyDotCount);
    for (const left of [true, false]) {
        for (const top of [true, false]) {
            assert.ok(
                early.some(
                    ({ x, y, w, h }) =>
                        x + w / 2 < half === left &&
                        y + h / 2 < sampleHeight / 2 === top
                )
            );
        }
    }
});

test("Ink emits deterministic and bounded circles within the budget for dark and skinny sources.", () => {
    const richDarkFraction = 0.95;
    for (const [width, height] of [
        [maxSide, maxSide],
        [1, maxSide],
        [maxSide, 1],
        [1, 1],
    ]) {
        const image = createImage(width, height, () => black);
        const marks = [...ink(image, width, height, maxBudget)];
        assert.ok(marks.length <= maxBudget);
        assert.ok(
            marks.length - 1 >=
                Math.min(width * height, maxBudget - 1) * richDarkFraction
        );
        assert.deepEqual(marks, [
            ...ink(image.slice(), width, height, maxBudget),
        ]);
        assertMarksStayWithinImageAndUseHexColors(marks, width, height);
        for (const { w, h, color } of marks.slice(1)) {
            assert.equal(w, h);
            assert.equal(color, "#171717");
        }
    }
});
