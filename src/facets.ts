import type { Mark } from "./fit.ts";

type Point = { x: number; y: number };
type Triangle = [Point, Point, Point];
type Tile = {
    triangle: Triangle;
    area: number;
    color: string;
    priority: number;
};

const MIN_SPLIT_AREA_PX2 = 0.25;
const SPLIT_AREA_WEIGHT = 0.25;
const SHARED_EDGE_TOLERANCE_PX = 1e-10;

function colorHex(red: number, green: number, blue: number): string {
    const rgb =
        (Math.round(red) << 16) | (Math.round(green) << 8) | Math.round(blue);
    const hex = "#" + rgb.toString(16).padStart(6, "0");
    return hex;
}

function squaredLength(a: Point, b: Point): number {
    const lengthSquared = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
    return lengthSquared;
}

function splitTriangleAcrossLongestEdge(
    [a, b, c]: Triangle,
    fraction: number
): [Triangle, Triangle] {
    const ab = squaredLength(a, b);
    const bc = squaredLength(b, c);
    const ca = squaredLength(c, a);
    let start = a;
    let end = b;
    let opposite = c;
    if (bc > ab && bc >= ca) {
        start = b;
        end = c;
        opposite = a;
    } else if (ca > ab) {
        start = c;
        end = a;
        opposite = b;
    }
    const split = {
        x: start.x + (end.x - start.x) * fraction,
        y: start.y + (end.y - start.y) * fraction,
    };
    const halves: [Triangle, Triangle] = [
        [start, split, opposite],
        [split, end, opposite],
    ];
    return halves;
}

function queueTileByPriority(queue: Tile[], tile: Tile): void {
    let index = queue.length;
    queue.push(tile);
    while (index > 0) {
        const parent = (index - 1) >> 1;
        if (queue[parent].priority >= tile.priority) break;
        queue[index] = queue[parent];
        index = parent;
    }
    queue[index] = tile;
}

function takeHighestPriorityTile(queue: Tile[]): Tile | undefined {
    const first = queue[0];
    const last = queue.pop();
    if (!last || queue.length === 0) return first;

    let index = 0;
    for (let child = 1; child < queue.length; child = 2 * index + 1) {
        if (
            child + 1 < queue.length &&
            queue[child + 1].priority > queue[child].priority
        ) {
            child++;
        }
        if (last.priority >= queue[child].priority) break;
        queue[index] = queue[child];
        index = child;
    }
    queue[index] = last;
    return first;
}

function halfOpenSpanBoundary(coordinate: number): number {
    const boundary = Math.ceil(coordinate - 0.5 - SHARED_EDGE_TOLERANCE_PX);
    return boundary;
}

export function* facets(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    budget: number
): Generator<Mark> {
    if (budget < 1) return;

    const stride = width + 1;
    const rowRed = new Uint32Array(stride * height);
    const rowGreen = new Uint32Array(stride * height);
    const rowBlue = new Uint32Array(stride * height);
    const rowSquares = new Uint32Array(stride * height);
    let totalRed = 0;
    let totalGreen = 0;
    let totalBlue = 0;
    let totalSquares = 0;
    for (let y = 0; y < height; y++) {
        const row = y * stride;
        for (let x = 0; x < width; x++) {
            const offset = 4 * (y * width + x);
            const alpha = rgba[offset + 3] / 255;
            const white = 255 * (1 - alpha);
            const red = Math.round(alpha * rgba[offset] + white);
            const green = Math.round(alpha * rgba[offset + 1] + white);
            const blue = Math.round(alpha * rgba[offset + 2] + white);
            const left = row + x;
            const right = left + 1;
            rowRed[right] = rowRed[left] + red;
            rowGreen[right] = rowGreen[left] + green;
            rowBlue[right] = rowBlue[left] + blue;
            rowSquares[right] =
                rowSquares[left] + red * red + green * green + blue * blue;
        }
        totalRed += rowRed[row + width];
        totalGreen += rowGreen[row + width];
        totalBlue += rowBlue[row + width];
        totalSquares += rowSquares[row + width];
    }

    const pixels = width * height;
    yield {
        x: 0,
        y: 0,
        w: width,
        h: height,
        color: colorHex(
            totalRed / pixels,
            totalGreen / pixels,
            totalBlue / pixels
        ),
    };
    if (
        budget <= 2 ||
        totalSquares * pixels ===
            totalRed ** 2 + totalGreen ** 2 + totalBlue ** 2
    ) {
        return;
    }

    const queue: Tile[] = [];
    const leaves: Tile[] = [];

    function measureTileAndQueueIfSplittable(triangle: Triangle): void {
        const [a, b, c] = triangle;
        const area =
            Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
        const [top, middle, bottom] = [...triangle].sort((p, q) => p.y - q.y);
        const longSlope = (bottom.x - top.x) / (bottom.y - top.y);
        const upperSlope = (middle.x - top.x) / (middle.y - top.y);
        const lowerSlope = (bottom.x - middle.x) / (bottom.y - middle.y);
        const bottomRow = Math.ceil(bottom.y - 0.5);
        let count = 0;
        let red = 0;
        let green = 0;
        let blue = 0;
        let squares = 0;
        for (let y = Math.ceil(top.y - 0.5); y < bottomRow; y++) {
            const center = y + 0.5;
            const longX = top.x + (center - top.y) * longSlope;
            const shortX =
                center < middle.y
                    ? top.x + (center - top.y) * upperSlope
                    : middle.x + (center - middle.y) * lowerSlope;
            const left = halfOpenSpanBoundary(Math.min(longX, shortX));
            const right = halfOpenSpanBoundary(Math.max(longX, shortX));
            const row = y * stride;
            count += right - left;
            red += rowRed[row + right] - rowRed[row + left];
            green += rowGreen[row + right] - rowGreen[row + left];
            blue += rowBlue[row + right] - rowBlue[row + left];
            squares += rowSquares[row + right] - rowSquares[row + left];
        }

        let error = 0;
        if (count === 0) {
            const x = Math.floor((a.x + b.x + c.x) / 3);
            const y = Math.floor((a.y + b.y + c.y) / 3);
            const left = y * stride + x;
            const right = left + 1;
            count = 1;
            red = rowRed[right] - rowRed[left];
            green = rowGreen[right] - rowGreen[left];
            blue = rowBlue[right] - rowBlue[left];
        } else {
            error =
                (squares * count - (red ** 2 + green ** 2 + blue ** 2)) / count;
        }

        const priority =
            area >= MIN_SPLIT_AREA_PX2 && error > 0
                ? error + SPLIT_AREA_WEIGHT * area
                : 0;
        const tile = {
            triangle,
            area,
            color: colorHex(red / count, green / count, blue / count),
            priority,
        };
        if (priority > 0) queueTileByPriority(queue, tile);
        else leaves.push(tile);
    }

    const topLeft = { x: 0, y: 0 };
    const topRight = { x: width, y: 0 };
    const bottomRight = { x: width, y: height };
    const bottomLeft = { x: 0, y: height };
    measureTileAndQueueIfSplittable([topLeft, topRight, bottomRight]);
    measureTileAndQueueIfSplittable([topLeft, bottomRight, bottomLeft]);

    let seed = 0x6d2b79f5;
    for (let leafCount = 2; leafCount < budget - 1; leafCount++) {
        const tile = takeHighestPriorityTile(queue);
        if (!tile) break;
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        const fraction = 0.38 + 0.24 * ((seed >>> 0) / 0x100000000);
        const [first, second] = splitTriangleAcrossLongestEdge(
            tile.triangle,
            fraction
        );
        measureTileAndQueueIfSplittable(first);
        measureTileAndQueueIfSplittable(second);
    }

    leaves.push(...queue);
    leaves.sort((a, b) => b.area - a.area);
    for (const {
        triangle: [a, b, c],
        color,
    } of leaves) {
        const x = Math.min(a.x, b.x, c.x);
        const y = Math.min(a.y, b.y, c.y);
        yield {
            x,
            y,
            w: Math.max(a.x, b.x, c.x) - x,
            h: Math.max(a.y, b.y, c.y) - y,
            color,
            triangle: [a.x, a.y, b.x, b.y, c.x, c.y],
        };
    }
}
