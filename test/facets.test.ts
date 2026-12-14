import assert from "node:assert/strict";
import { test } from "node:test";
import { facets } from "../src/facets.ts";
import type { Mark } from "../src/fit.ts";

const width = 43;
const height = 29;
const budget = 137;
const maxBudget = 4_650;
const maxSide = 384;
const areaTolerance = 1e-8;
const coverageOffsetX = 0.271;
const coverageOffsetY = 0.619;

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
    return [
        (x * 47 + y * 17) % 256,
        (x * 19 + y * 37) % 256,
        (x * 11 + y * 23) % 256,
        255,
    ];
}

function measureTriangleArea([ax, ay, bx, by, cx, cy]: Triangle): number {
    return Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 2;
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

test("Facets composites transparent pixels on white and uses those colors in the background and triangles.", () => {
    const rgba = new Uint8ClampedArray([10, 20, 30, 0, 0, 0, 0, 128]);
    const [background, ...tiles] = facets(rgba, 2, 1, maxBudget);
    assert.deepEqual(background, { x: 0, y: 0, w: 2, h: 1, color: "#bfbfbf" });
    assert.deepEqual(tiles.map(({ color }) => color).sort(), [
        "#7f7f7f",
        "#ffffff",
    ]);
});

test("Facets emits only the background for a uniform image or a budget below three.", () => {
    const flat = createImage(width, height, () => [16, 32, 64, 255]);
    assert.deepEqual(
        [...facets(flat, width, height, maxBudget)],
        [{ x: 0, y: 0, w: width, h: height, color: "#102040" }]
    );
    const detailed = createImage(width, height, sampleDetail);
    const [background] = facets(detailed, width, height, budget);
    for (const smallBudget of [1, 2]) {
        assert.deepEqual(
            [...facets(detailed, width, height, smallBudget)],
            [background]
        );
    }
});

test("Facets emits deterministic triangles with exact bounding boxes in descending area order.", () => {
    const image = createImage(width, height, sampleDetail);
    const marks = [...facets(image, width, height, budget)];
    assert.deepEqual(marks, [...facets(image.slice(), width, height, budget)]);
    assert.equal(marks.length, budget);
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
        assert.ok(Math.max(ax, bx, cx) <= width);
        assert.ok(Math.max(ay, by, cy) <= height);
        const tileArea = measureTriangleArea(triangle);
        assert.ok(tileArea > 0 && tileArea <= previousArea);
        area += tileArea;
        previousArea = tileArea;
    }
    assert.ok(Math.abs(area - width * height) < areaTolerance);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const count = triangles.filter((triangle) =>
                containsPoint(
                    triangle,
                    x + coverageOffsetX,
                    y + coverageOffsetY
                )
            ).length;
            assert.equal(count, 1);
        }
    }
});

test("Adding facets lowers source color error and allocates more triangles to detailed regions.", () => {
    const boundary = Math.floor(width / 2);
    const flatColor = [24, 48, 80, 255];
    const image = createImage(width, height, (x, y) =>
        x < boundary ? flatColor : sampleDetail(x, y)
    );
    const coarseBudget = 3;
    const coarse = [...facets(image, width, height, coarseBudget)];
    const fine = [...facets(image, width, height, budget)];

    function measureColorError([background, ...tiles]: Mark[]): number {
        let error = 0;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const tile = tiles.find(
                    ({ triangle }) =>
                        triangle && containsPoint(triangle, x + 0.5, y + 0.5)
                );
                const rgb = Number.parseInt(
                    (tile ?? background).color.slice(1),
                    16
                );
                const offset = 4 * (y * width + x);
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
        const [ax, , bx, , cx] = triangle!;
        return (ax + bx + cx) / 3 >= boundary;
    });
    assert.ok(detailedTiles.length > (fine.length - 1) / 2);
});

test("Facets honors the largest budget and preserves area in one-pixel-wide images.", () => {
    const detailed = createImage(maxSide, maxSide, sampleDetail);
    assert.equal(
        [...facets(detailed, maxSide, maxSide, maxBudget)].length,
        maxBudget
    );
    for (const [w, h] of [
        [1, maxSide],
        [maxSide, 1],
    ]) {
        const skinny = createImage(w, h, sampleDetail);
        const [, ...tiles] = facets(skinny, w, h, maxBudget);
        assert.ok(tiles.length > 2 && tiles.length < maxBudget);
        const area = tiles.reduce((sum, { triangle }) => {
            assert.ok(triangle);
            return sum + measureTriangleArea(triangle);
        }, 0);
        assert.ok(Math.abs(area - w * h) < areaTolerance);
    }
});
