import { blocks } from "./blocks.ts";
import { facets } from "./facets.ts";
import { ink } from "./ink.ts";

export const MODES = [
    "ellipse",
    "dot",
    "rect",
    "blocks",
    "ink",
    "facets",
] as const;
export type Mode = (typeof MODES)[number];

export type Mark = {
    x: number;
    y: number;
    w: number;
    h: number;
    color: string;
    triangle?: [number, number, number, number, number, number];
};

type Shape = Omit<Mark, "color">;
type Color = [red: number, green: number, blue: number];
type Candidate = { shape: Shape; color: Color; gain: number };

const CANDIDATE_TRIALS = 24;
const REFINEMENT_MUTATIONS = 30;
const TOURNAMENT_SIZE = 12;

function rgbCost(red: number, green: number, blue: number): number {
    return red * red + 1.5 * green * green + 0.6 * blue * blue;
}

function rowInset(shape: Shape, y: number, mode: Mode): number {
    if (mode === "rect") return 0;

    const offset = (2 * (y - shape.y) + 1) / shape.h - 1;
    const inset = Math.ceil(
        (shape.w / 2) * (1 - Math.sqrt(1 - offset * offset)) - 0.5
    );
    return inset;
}

function toMark(shape: Shape, color: Color): Mark {
    const hex = color.map((channel) => channel.toString(16).padStart(2, "0"));
    const mark = { ...shape, color: "#" + hex.join("") };
    return mark;
}

export function* fit(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    budget: number,
    mode: Mode
): Generator<Mark> {
    if (budget < 1) return;
    if (mode === "blocks") return yield* blocks(rgba, width, height, budget);
    if (mode === "ink") return yield* ink(rgba, width, height, budget);
    if (mode === "facets") return yield* facets(rgba, width, height, budget);

    const count = width * height;
    const red = new Uint8Array(count);
    const green = new Uint8Array(count);
    const blue = new Uint8Array(count);
    const luminance = new Float64Array(count);
    let totalRed = 0;
    let totalGreen = 0;
    let totalBlue = 0;
    for (let pixel = 0; pixel < count; pixel++) {
        const offset = 4 * pixel;
        const alpha = rgba[offset + 3] / 255;
        const white = 255 * (1 - alpha);
        red[pixel] = Math.round(alpha * rgba[offset] + white);
        green[pixel] = Math.round(alpha * rgba[offset + 1] + white);
        blue[pixel] = Math.round(alpha * rgba[offset + 2] + white);
        luminance[pixel] =
            0.299 * red[pixel] + 0.587 * green[pixel] + 0.114 * blue[pixel];
        totalRed += red[pixel];
        totalGreen += green[pixel];
        totalBlue += blue[pixel];
    }

    const background: Color = [
        Math.round(totalRed / count),
        Math.round(totalGreen / count),
        Math.round(totalBlue / count),
    ];
    yield toMark({ x: 0, y: 0, w: width, h: height }, background);
    if (budget === 1) return;

    const weights = new Float64Array(count);
    const errors = new Float64Array(count);
    const stride = width + 1;
    const prefixSize = stride * height;
    const rowWeights = new Float64Array(prefixSize);
    const rowRed = new Float64Array(prefixSize);
    const rowGreen = new Float64Array(prefixSize);
    const rowBlue = new Float64Array(prefixSize);
    const rowSquares = new Float64Array(prefixSize);
    const rowErrors = new Float64Array(prefixSize);
    let remaining = 0;

    function errorAt(pixel: number, color: Color): number {
        const error =
            weights[pixel] *
            rgbCost(
                red[pixel] - color[0],
                green[pixel] - color[1],
                blue[pixel] - color[2]
            );
        return error;
    }

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const pixel = y * width + x;
            const slot = y * stride + x + 1;
            const light = luminance[pixel];
            const contrast = Math.max(
                x > 0 ? Math.abs(light - luminance[pixel - 1]) : 0,
                x + 1 < width ? Math.abs(light - luminance[pixel + 1]) : 0,
                y > 0 ? Math.abs(light - luminance[pixel - width]) : 0,
                y + 1 < height ? Math.abs(light - luminance[pixel + width]) : 0
            );
            const weight = 1 + Math.min(2, contrast / 48);
            weights[pixel] = weight;
            errors[pixel] = errorAt(pixel, background);
            if (errors[pixel] > 0) remaining++;

            rowWeights[slot] = rowWeights[slot - 1] + weight;
            rowRed[slot] = rowRed[slot - 1] + weight * red[pixel];
            rowGreen[slot] = rowGreen[slot - 1] + weight * green[pixel];
            rowBlue[slot] = rowBlue[slot - 1] + weight * blue[pixel];
            rowSquares[slot] =
                rowSquares[slot - 1] +
                weight * rgbCost(red[pixel], green[pixel], blue[pixel]);
            rowErrors[slot] = rowErrors[slot - 1] + errors[pixel];
        }
    }

    let seed = 0x6d2b79f5;
    function random(): number {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        const fraction = (seed >>> 0) / 0x100000000;
        return fraction;
    }

    function samplePixel(): number {
        let best = Math.floor(random() * count);
        for (let sample = 1; sample < TOURNAMENT_SIZE; sample++) {
            const pixel = Math.floor(random() * count);
            if (errors[pixel] > errors[best]) best = pixel;
        }
        return best;
    }

    function boundedShape(
        centerX: number,
        centerY: number,
        proposedWidth: number,
        proposedHeight: number,
        maxDiameter: number
    ): Shape {
        const w = Math.max(
            1,
            Math.min(width, maxDiameter, Math.round(proposedWidth))
        );
        const h = Math.max(
            1,
            Math.min(height, maxDiameter, Math.round(proposedHeight))
        );
        const shapeWidth = mode === "dot" ? Math.min(w, h) : w;
        const shapeHeight = mode === "dot" ? shapeWidth : h;
        const bounded = {
            x: Math.max(
                0,
                Math.min(
                    width - shapeWidth,
                    Math.round(centerX - shapeWidth / 2)
                )
            ),
            y: Math.max(
                0,
                Math.min(
                    height - shapeHeight,
                    Math.round(centerY - shapeHeight / 2)
                )
            ),
            w: shapeWidth,
            h: shapeHeight,
        };
        return bounded;
    }

    function estimateErrorReduction(shape: Shape): Candidate {
        let weight = 0;
        let sumRed = 0;
        let sumGreen = 0;
        let sumBlue = 0;
        let sumSquares = 0;
        let oldCost = 0;
        for (let y = shape.y; y < shape.y + shape.h; y++) {
            const inset = rowInset(shape, y, mode);
            const left = y * stride + shape.x + inset;
            const right = y * stride + shape.x + shape.w - inset;
            weight += rowWeights[right] - rowWeights[left];
            sumRed += rowRed[right] - rowRed[left];
            sumGreen += rowGreen[right] - rowGreen[left];
            sumBlue += rowBlue[right] - rowBlue[left];
            sumSquares += rowSquares[right] - rowSquares[left];
            oldCost += rowErrors[right] - rowErrors[left];
        }

        const color: Color = [
            Math.round(sumRed / weight),
            Math.round(sumGreen / weight),
            Math.round(sumBlue / weight),
        ];
        const meanDotSum =
            color[0] * sumRed +
            1.5 * color[1] * sumGreen +
            0.6 * color[2] * sumBlue;
        const newCost =
            sumSquares - 2 * meanDotSum + weight * rgbCost(...color);
        const candidate = { shape, color, gain: oldCost - newCost };
        return candidate;
    }

    function measureErrorReductionPerPixel({
        shape,
        color,
    }: Candidate): number {
        let gain = 0;
        for (let y = shape.y; y < shape.y + shape.h; y++) {
            const inset = rowInset(shape, y, mode);
            const right = shape.x + shape.w - inset;
            for (let x = shape.x + inset; x < right; x++) {
                const pixel = y * width + x;
                gain += errors[pixel] - errorAt(pixel, color);
            }
        }
        return gain;
    }

    function updatePixelErrorsAndRowSums({ shape, color }: Candidate): void {
        for (let y = shape.y; y < shape.y + shape.h; y++) {
            const inset = rowInset(shape, y, mode);
            const left = shape.x + inset;
            const right = shape.x + shape.w - inset;
            for (let x = left; x < right; x++) {
                const pixel = y * width + x;
                if (errors[pixel] > 0) remaining--;
                errors[pixel] = errorAt(pixel, color);
                if (errors[pixel] > 0) remaining++;
            }
            for (let x = left; x < width; x++) {
                const slot = y * stride + x + 1;
                rowErrors[slot] = rowErrors[slot - 1] + errors[y * width + x];
            }
        }
    }

    const longestSide = Math.max(width, height);
    for (let iteration = 1; iteration < budget && remaining > 0; iteration++) {
        const maxRadius = Math.max(
            1,
            (longestSide * 0.25) / Math.sqrt(1 + iteration / 16)
        );
        const maxDiameter = Math.round(2 * maxRadius);
        let best: Candidate | undefined;
        for (let trial = 0; trial < CANDIDATE_TRIALS; trial++) {
            const pixel = samplePixel();
            const diameter = 1 + (2 * maxRadius - 1) * random() ** 2;
            const otherDiameter =
                mode === "dot" || (mode === "rect" && random() < 1 / 3)
                    ? diameter
                    : diameter * (0.25 + 0.75 * random());
            const swapAxes = random() < 0.5;
            const shape = boundedShape(
                (pixel % width) + 0.5,
                Math.floor(pixel / width) + 0.5,
                swapAxes ? otherDiameter : diameter,
                swapAxes ? diameter : otherDiameter,
                maxDiameter
            );
            const candidate = estimateErrorReduction(shape);
            if (candidate.gain > (best?.gain ?? 0)) best = candidate;
        }

        if (best) {
            for (
                let mutation = 0;
                mutation < REFINEMENT_MUTATIONS;
                mutation++
            ) {
                const { x, y, w, h } = best.shape;
                const fraction = (1 - mutation / REFINEMENT_MUTATIONS) * 0.45;
                const rangeX = Math.max(1, w * fraction);
                const rangeY = Math.max(1, h * fraction);
                const changeWidth = (2 * random() - 1) * rangeX;
                const changeHeight =
                    mode === "dot" ? changeWidth : (2 * random() - 1) * rangeY;
                const shape = boundedShape(
                    x + w / 2 + (2 * random() - 1) * rangeX,
                    y + h / 2 + (2 * random() - 1) * rangeY,
                    w + changeWidth,
                    h + changeHeight,
                    maxDiameter
                );
                const candidate = estimateErrorReduction(shape);
                if (candidate.gain > best.gain) best = candidate;
            }
        }

        if (!best || measureErrorReductionPerPixel(best) <= 0) {
            let pixel = 0;
            for (let index = 1; index < count; index++) {
                if (errors[index] > errors[pixel]) pixel = index;
            }
            best = {
                shape: {
                    x: pixel % width,
                    y: Math.floor(pixel / width),
                    w: 1,
                    h: 1,
                },
                color: [red[pixel], green[pixel], blue[pixel]],
                gain: errors[pixel],
            };
        }

        updatePixelErrorsAndRowSums(best);
        yield toMark(best.shape, best.color);
    }
}
