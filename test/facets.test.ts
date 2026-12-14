import assert from "node:assert/strict";
import { test } from "node:test";
import { facets } from "../src/facets.ts";
import type { Mark } from "../src/fit.ts";
import { MAX_MARKS, MAX_SIDE } from "../src/placement.ts";

const SAMPLE_WIDTH = 43;
const SAMPLE_HEIGHT = 29;
const SAMPLE_BUDGET = 137;
const AREA_TOLERANCE_PX2 = 1e-8;
const COVERAGE_OFFSET_X_PX = 0.271;
const COVERAGE_OFFSET_Y_PX = 0.619;

type Triangle = NonNullable<Mark["triangle"]>;

function createImage(
    w: number,
    h: number,
    pixelAt: (x: number, y: number) => number[]
): Uint8ClampedArray {
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            rgba.set(pixelAt(x, y), 4 * (y * w + x));
        }
    }
    return rgba;
}

function sampleDetail(x: number, y: number): number[] {
    const rgba = [
        (x * 47 + y * 17) % 256,
        (x * 19 + y * 37) % 256,
        (x * 11 + y * 23) % 256,
        255,
    ];
    return rgba;
}

function measureTriangleArea([ax, ay, bx, by, cx, cy]: Triangle): number {
    const area = Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 2;
    return area;
}

function containsPoint(
    [ax, ay, bx, by, cx, cy]: Triangle,
    x: number,
    y: number
): boolean {
    const ab = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    const bc = (cx - bx) * (y - by) - (cy - by) * (x - bx);
    const ca = (ax - cx) * (y - cy) - (ay - cy) * (x - cx);
    return (ab >= 0 && bc >= 0 && ca >= 0) || (ab <= 0 && bc <= 0 && ca <= 0);
}

test("composites transparent pixels on white in the background and triangles", () => {
    const rgba = new Uint8ClampedArray([10, 20, 30, 0, 0, 0, 0, 128]);
    const [background, ...tiles] = facets(rgba, 2, 1, MAX_MARKS);
    assert.deepEqual(background, { x: 0, y: 0, w: 2, h: 1, color: "#bfbfbf" });
    assert.deepEqual(tiles.map(({ color }) => color).sort(), [
        "#7f7f7f",
        "#ffffff",
    ]);
});

test("emits only the background for a uniform image or a budget below three", () => {
    const flat = createImage(SAMPLE_WIDTH, SAMPLE_HEIGHT, () => [
        16, 32, 64, 255,
    ]);
    assert.deepEqual(
        [...facets(flat, SAMPLE_WIDTH, SAMPLE_HEIGHT, MAX_MARKS)],
        [{ x: 0, y: 0, w: SAMPLE_WIDTH, h: SAMPLE_HEIGHT, color: "#102040" }]
    );
    const detailed = createImage(SAMPLE_WIDTH, SAMPLE_HEIGHT, sampleDetail);
    const [background] = facets(
        detailed,
        SAMPLE_WIDTH,
        SAMPLE_HEIGHT,
        SAMPLE_BUDGET
    );
    for (const smallBudget of [1, 2]) {
        assert.deepEqual(
            [...facets(detailed, SAMPLE_WIDTH, SAMPLE_HEIGHT, smallBudget)],
            [background]
        );
    }
});

test("emits deterministic triangles with exact bounding boxes in descending area order", () => {
    const image = createImage(SAMPLE_WIDTH, SAMPLE_HEIGHT, sampleDetail);
    const marks = [
        ...facets(image, SAMPLE_WIDTH, SAMPLE_HEIGHT, SAMPLE_BUDGET),
    ];
    assert.deepEqual(marks, [
        ...facets(image.slice(), SAMPLE_WIDTH, SAMPLE_HEIGHT, SAMPLE_BUDGET),
    ]);
    assert.equal(marks.length, SAMPLE_BUDGET);
    let area = 0;
    let previousArea = Infinity;
    const triangles: Triangle[] = [];
    for (const { x, y, w, h, color, triangle } of marks.slice(1)) {
        assert.ok(triangle);
        triangles.push(triangle);
        assert.match(color, /^#[0-9a-f]{6}$/);
        const [ax, ay, bx, by, cx, cy] = triangle;
        assert.equal(x, Math.min(ax, bx, cx));
        assert.equal(y, Math.min(ay, by, cy));
        assert.equal(w, Math.max(ax, bx, cx) - x);
        assert.equal(h, Math.max(ay, by, cy) - y);
        assert.ok(x >= 0 && y >= 0);
        assert.ok(Math.max(ax, bx, cx) <= SAMPLE_WIDTH);
        assert.ok(Math.max(ay, by, cy) <= SAMPLE_HEIGHT);
        const tileArea = measureTriangleArea(triangle);
        assert.ok(tileArea > 0 && tileArea <= previousArea);
        area += tileArea;
        previousArea = tileArea;
    }
    assert.ok(
        Math.abs(area - SAMPLE_WIDTH * SAMPLE_HEIGHT) < AREA_TOLERANCE_PX2
    );
    for (let y = 0; y < SAMPLE_HEIGHT; y++) {
        for (let x = 0; x < SAMPLE_WIDTH; x++) {
            const count = triangles.filter((triangle) =>
                containsPoint(
                    triangle,
                    x + COVERAGE_OFFSET_X_PX,
                    y + COVERAGE_OFFSET_Y_PX
                )
            ).length;
            assert.equal(count, 1);
        }
    }
});

test("lowers source colour error as the budget increases and assigns more triangles to detailed regions", () => {
    const boundary = Math.floor(SAMPLE_WIDTH / 2);
    const flatColor = [24, 48, 80, 255];
    const image = createImage(SAMPLE_WIDTH, SAMPLE_HEIGHT, (x, y) =>
        x < boundary ? flatColor : sampleDetail(x, y)
    );
    const COARSE_BUDGET = 3;
    const coarse = [
        ...facets(image, SAMPLE_WIDTH, SAMPLE_HEIGHT, COARSE_BUDGET),
    ];
    const fine = [...facets(image, SAMPLE_WIDTH, SAMPLE_HEIGHT, SAMPLE_BUDGET)];

    function measureColorError([background, ...tiles]: Mark[]): number {
        let error = 0;
        for (let y = 0; y < SAMPLE_HEIGHT; y++) {
            for (let x = 0; x < SAMPLE_WIDTH; x++) {
                const tile = tiles.find(
                    ({ triangle }) =>
                        triangle && containsPoint(triangle, x + 0.5, y + 0.5)
                );
                const rgb = Number.parseInt(
                    (tile ?? background).color.slice(1),
                    16
                );
                const offset = 4 * (y * SAMPLE_WIDTH + x);
                error +=
                    (image[offset] - (rgb >> 16)) ** 2 +
                    (image[offset + 1] - ((rgb >> 8) & 255)) ** 2 +
                    (image[offset + 2] - (rgb & 255)) ** 2;
            }
        }
        return error;
    }

    assert.ok(measureColorError(fine) < measureColorError(coarse));
    assert.ok(
        measureColorError(coarse) < measureColorError(coarse.slice(0, 1))
    );
    const detailedTiles = fine.slice(1).filter(({ triangle }) => {
        assert.ok(triangle);
        const [ax, , bx, , cx] = triangle;
        return (ax + bx + cx) / 3 >= boundary;
    });
    assert.ok(detailedTiles.length > (fine.length - 1) / 2);
});

test("honours the largest budget and preserves area in one-pixel-wide images", () => {
    const detailed = createImage(MAX_SIDE, MAX_SIDE, sampleDetail);
    assert.equal(
        [...facets(detailed, MAX_SIDE, MAX_SIDE, MAX_MARKS)].length,
        MAX_MARKS
    );
    for (const [w, h] of [
        [1, MAX_SIDE],
        [MAX_SIDE, 1],
    ]) {
        const skinny = createImage(w, h, sampleDetail);
        const [, ...tiles] = facets(skinny, w, h, MAX_MARKS);
        assert.ok(tiles.length > 2 && tiles.length < MAX_MARKS);
        const area = tiles.reduce((sum, { triangle }) => {
            assert.ok(triangle);
            return sum + measureTriangleArea(triangle);
        }, 0);
        assert.ok(Math.abs(area - w * h) < AREA_TOLERANCE_PX2);
    }
});
