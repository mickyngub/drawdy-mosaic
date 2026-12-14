import assert from "node:assert/strict";
import { test } from "node:test";
import { fit, type Mark, type Mode } from "../src/fit.ts";

const modes: Mode[] = ["ellipse", "rect", "dot"];
const sampleWidth = 43;
const sampleHeight = 29;
const minBudget = 100;
const maxBudget = 4_650;
const longestSide = 384;
const skinnySize = 17;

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

function paintMark(
    pixels: Uint32Array,
    width: number,
    mark: Mark,
    mode: Mode
): void {
    const { x, y, w, h } = mark;
    const color = Number.parseInt(mark.color.slice(1), 16);
    for (let row = y; row < y + h; row++) {
        for (let column = x; column < x + w; column++) {
            const dx = (column + 0.5 - (x + w / 2)) / (w / 2);
            const dy = (row + 0.5 - (y + h / 2)) / (h / 2);
            if (mode === "rect" || dx * dx + dy * dy <= 1) {
                pixels[row * width + column] = color;
            }
        }
    }
}

const sample = createImage(sampleWidth, sampleHeight, (x, y) => [
    (x * 47 + y * 17) % 256,
    (x * 19 + y * 37) % 256,
    (x * 11 + y * 23) % 256,
    255,
]);

for (const mode of modes) {
    test(`Fitting with ${mode} marks produces a deterministic sequence within the image and budget.`, () => {
        const marks = [
            ...fit(sample, sampleWidth, sampleHeight, minBudget, mode),
        ];
        assert.deepEqual(marks, [
            ...fit(sample.slice(), sampleWidth, sampleHeight, minBudget, mode),
        ]);
        assert.equal(marks.length, minBudget);
        for (const [index, mark] of marks.entries()) {
            assert.ok(Number.isInteger(mark.x) && Number.isInteger(mark.y));
            assert.ok(Number.isInteger(mark.w) && Number.isInteger(mark.h));
            assert.ok(mark.x >= 0 && mark.y >= 0);
            assert.ok(mark.w >= 1 && mark.h >= 1);
            assert.ok(mark.x + mark.w <= sampleWidth);
            assert.ok(mark.y + mark.h <= sampleHeight);
            assert.match(mark.color, /^#[0-9a-f]{6}$/);
            if (mode === "dot" && index > 0) assert.equal(mark.w, mark.h);
        }
    });

    test(`Every fitted ${mode} mark after the background reduces weighted squared RGB error.`, () => {
        const pixels = new Uint32Array(sampleWidth * sampleHeight);
        const luminance = Float64Array.from(pixels, (_, pixel) => {
            const offset = pixel * 4;
            return (
                0.299 * sample[offset] +
                0.587 * sample[offset + 1] +
                0.114 * sample[offset + 2]
            );
        });
        const weights = luminance.map((light, pixel) => {
            const x = pixel % sampleWidth;
            const y = Math.floor(pixel / sampleWidth);
            const neighbors = [
                x > 0 ? pixel - 1 : pixel,
                x < sampleWidth - 1 ? pixel + 1 : pixel,
                y > 0 ? pixel - sampleWidth : pixel,
                y < sampleHeight - 1 ? pixel + sampleWidth : pixel,
            ];
            const contrast = Math.max(
                ...neighbors.map((neighbor) =>
                    Math.abs(light - luminance[neighbor])
                )
            );
            return 1 + Math.min(2, contrast / 48);
        });

        function measureWeightedError(): number {
            return pixels.reduce((sum, color, pixel) => {
                const offset = pixel * 4;
                const red = (color >> 16) - sample[offset];
                const green = ((color >> 8) & 255) - sample[offset + 1];
                const blue = (color & 255) - sample[offset + 2];
                return (
                    sum +
                    weights[pixel] *
                        (red ** 2 + 1.5 * green ** 2 + 0.6 * blue ** 2)
                );
            }, 0);
        }

        const [background, ...marks] = fit(
            sample,
            sampleWidth,
            sampleHeight,
            minBudget,
            mode
        );
        paintMark(pixels, sampleWidth, background, "rect");
        const initialError = measureWeightedError();
        let previousError = initialError;
        for (const mark of marks) {
            paintMark(pixels, sampleWidth, mark, mode);
            const error = measureWeightedError();
            assert.ok(error < previousError);
            previousError = error;
        }
        assert.ok(previousError < initialError);
    });

    test(`Fitting with ${mode} marks recovers horizontal and vertical single-pixel sources.`, () => {
        for (const [width, height] of [
            [1, skinnySize],
            [skinnySize, 1],
        ]) {
            const image = createImage(width, height, (x, y) => [
                (x + y) * 15,
                (x + y) * 13,
                (x + y) * 9,
                255,
            ]);
            const pixels = new Uint32Array(width * height);
            const [background, ...marks] = fit(
                image,
                width,
                height,
                minBudget,
                mode
            );
            paintMark(pixels, width, background, "rect");
            for (const mark of marks) {
                assert.ok(
                    mark.x + mark.w <= width && mark.y + mark.h <= height
                );
                paintMark(pixels, width, mark, mode);
            }
            assert.deepEqual(
                pixels,
                Uint32Array.from(pixels, (_, pixel) => {
                    const offset = pixel * 4;
                    return (
                        (image[offset] << 16) +
                        (image[offset + 1] << 8) +
                        image[offset + 2]
                    );
                })
            );
        }
    });
}

test("Fitting a uniform source emits only the full-image background.", () => {
    const image = createImage(sampleWidth, sampleHeight, () => [
        16, 32, 64, 255,
    ]);
    assert.deepEqual(
        [...fit(image, sampleWidth, sampleHeight, maxBudget, "ellipse")],
        [{ x: 0, y: 0, w: sampleWidth, h: sampleHeight, color: "#102040" }]
    );
});

test("Fitting transparent pixels composites each source pixel on white.", () => {
    const image = new Uint8ClampedArray([10, 20, 30, 0, 0, 0, 0, 128]);
    const width = 2;
    const height = 1;
    const [background, ...marks] = fit(image, width, height, minBudget, "dot");
    const pixels = new Uint32Array(width);
    assert.deepEqual(background, {
        x: 0,
        y: 0,
        w: width,
        h: height,
        color: "#bfbfbf",
    });
    paintMark(pixels, width, background, "rect");
    for (const mark of marks) paintMark(pixels, width, mark, "dot");
    assert.deepEqual([...pixels], [0xffffff, 0x7f7f7f]);

    const singlePixel = new Uint8ClampedArray([34, 68, 102, 255]);
    assert.deepEqual(
        [...fit(singlePixel, 1, 1, minBudget, "ellipse")],
        [{ x: 0, y: 0, w: 1, h: 1, color: "#224466" }]
    );
});

test("Fitting an isolated one-pixel difference emits a corrective pixel and stops.", () => {
    const image = createImage(longestSide, longestSide, (x, y) =>
        x === 0 && y === 0 ? [129, 128, 128, 255] : [128, 128, 128, 255]
    );
    assert.deepEqual(
        [...fit(image, longestSide, longestSide, minBudget, "ellipse")],
        [
            { x: 0, y: 0, w: longestSide, h: longestSide, color: "#808080" },
            { x: 0, y: 0, w: 1, h: 1, color: "#818080" },
        ]
    );
});

test("Fitting a large detailed source produces up to the maximum supported budget.", () => {
    const image = createImage(longestSide, sampleHeight, (x, y) => [
        (x * 47 + y * 17) % 256,
        (x * 19 + y * 37) % 256,
        (x * 11 + y * 23) % 256,
        255,
    ]);
    const marks = [...fit(image, longestSide, sampleHeight, maxBudget, "rect")];
    assert.equal(marks.length, maxBudget);
});
