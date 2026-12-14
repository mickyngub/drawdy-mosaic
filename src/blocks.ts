import type { Mark } from "./fit.ts";

type Block = Mark & { area: number; error: number };

export function* blocks(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    budget: number
): Generator<Mark> {
    if (budget < 1) return;

    const stride = (width + 1) * 4;
    const sums = new Float64Array(stride * (height + 1));
    for (let y = 0; y < height; y++) {
        let red = 0;
        let green = 0;
        let blue = 0;
        let squares = 0;
        for (let x = 0; x < width; x++) {
            const offset = (y * width + x) * 4;
            const alpha = rgba[offset + 3] / 255;
            const white = 255 * (1 - alpha);
            const r = Math.round(rgba[offset] * alpha + white);
            const g = Math.round(rgba[offset + 1] * alpha + white);
            const b = Math.round(rgba[offset + 2] * alpha + white);
            red += r;
            green += g;
            blue += b;
            squares += r ** 2 + g ** 2 + b ** 2;

            const top = y * stride + (x + 1) * 4;
            const slot = top + stride;
            sums[slot] = sums[top] + red;
            sums[slot + 1] = sums[top + 1] + green;
            sums[slot + 2] = sums[top + 2] + blue;
            sums[slot + 3] = sums[top + 3] + squares;
        }
    }

    function measureBlockColorAndError(
        x: number,
        y: number,
        w: number,
        h: number
    ): Block {
        const area = w * h;
        const topLeft = y * stride + x * 4;
        const topRight = topLeft + w * 4;
        const bottomLeft = topLeft + h * stride;
        const bottomRight = bottomLeft + w * 4;
        const sum = (slot: number) =>
            sums[bottomRight + slot] -
            sums[bottomLeft + slot] -
            sums[topRight + slot] +
            sums[topLeft + slot];
        const red = sum(0);
        const green = sum(1);
        const blue = sum(2);
        const squares = sum(3);
        const error =
            (squares * area - red ** 2 - green ** 2 - blue ** 2) / area;
        const color = [red, green, blue]
            .map((channel) =>
                Math.round(channel / area)
                    .toString(16)
                    .padStart(2, "0")
            )
            .join("");
        const block = { x, y, w, h, area, error, color: `#${color}` };
        return block;
    }

    const pending: Block[] = [];
    const complete: Block[] = [];

    function measureBlockAndQueueUnlessUniform(
        x: number,
        y: number,
        w: number,
        h: number
    ): void {
        const block = measureBlockColorAndError(x, y, w, h);
        if (block.error === 0) {
            complete.push(block);
            return;
        }

        let index = pending.length;
        pending.push(block);
        while (index > 0) {
            const parent = Math.floor((index - 1) / 2);
            if (pending[parent].error >= block.error) break;
            pending[index] = pending[parent];
            index = parent;
        }
        pending[index] = block;
    }

    function removeHighestErrorBlock(): void {
        const last = pending.pop();
        if (last === undefined || pending.length === 0) return;

        let index = 0;
        let child = 1;
        while (child < pending.length) {
            const right = child + 1;
            if (
                right < pending.length &&
                pending[right].error > pending[child].error
            ) {
                child = right;
            }
            if (last.error >= pending[child].error) break;
            pending[index] = pending[child];
            index = child;
            child = index * 2 + 1;
        }
        pending[index] = last;
    }

    measureBlockAndQueueUnlessUniform(0, 0, width, height);
    while (pending.length > 0) {
        const { x, y, w, h } = pending[0];
        const left = Math.max(1, Math.floor(w / 2));
        const top = Math.max(1, Math.floor(h / 2));
        const right = w - left;
        const bottom = h - top;
        const extra = right && bottom ? 3 : 1;
        if (complete.length + pending.length + extra > budget) break;

        removeHighestErrorBlock();
        measureBlockAndQueueUnlessUniform(x, y, left, top);
        if (right) measureBlockAndQueueUnlessUniform(x + left, y, right, top);
        if (bottom) measureBlockAndQueueUnlessUniform(x, y + top, left, bottom);
        if (right && bottom)
            measureBlockAndQueueUnlessUniform(x + left, y + top, right, bottom);
    }

    const leaves = complete.concat(pending);
    leaves.sort((a, b) => b.area - a.area || a.y - b.y || a.x - b.x);
    for (const { x, y, w, h, color } of leaves) yield { x, y, w, h, color };
}
