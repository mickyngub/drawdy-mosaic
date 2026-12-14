import type { Mark } from "./fit.ts";

export function* ink(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    budget: number
): Generator<Mark> {
    if (budget < 1) return;

    yield { x: 0, y: 0, w: width, h: height, color: "#ffffff" };
    const dotBudget = budget - 1;
    if (dotBudget === 0) return;

    const rows = Math.min(
        height,
        dotBudget,
        Math.max(1, Math.round(Math.sqrt((dotBudget * height) / width)))
    );
    const columns = Math.min(width, Math.floor(dotBudget / rows));
    let errors = new Float64Array(columns + 2);
    let nextErrors = new Float64Array(columns + 2);
    const dots: Mark[] = [];
    let seed = 0x9e3779b9;

    function random(): number {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        const fraction = (seed >>> 0) / 0x100000000;
        return fraction;
    }

    for (let row = 0; row < rows; row++) {
        const top = Math.round((row * height) / rows);
        const bottom = Math.round(((row + 1) * height) / rows);
        const direction = row % 2 === 0 ? 1 : -1;
        for (
            let column = direction > 0 ? 0 : columns - 1;
            column >= 0 && column < columns;
            column += direction
        ) {
            const left = Math.round((column * width) / columns);
            const right = Math.round(((column + 1) * width) / columns);
            const cellWidth = right - left;
            const cellHeight = bottom - top;
            const area = cellWidth * cellHeight;
            let darknessSum = 0;
            for (let y = top; y < bottom; y++) {
                for (let x = left; x < right; x++) {
                    const pixel = (y * width + x) * 4;
                    darknessSum +=
                        rgba[pixel + 3] *
                        (299 * (255 - rgba[pixel]) +
                            587 * (255 - rgba[pixel + 1]) +
                            114 * (255 - rgba[pixel + 2]));
                }
            }

            const darkness = darknessSum / (area * 1000 * 255 ** 2);
            const slot = column + 1;
            const density = darkness ** 0.72 + errors[slot];
            const draw = darkness > 0 && density >= 0.25 + 0.5 * random();
            const error = (density - Number(draw)) / 16;
            errors[slot + direction] += 7 * error;
            nextErrors[slot - direction] += 3 * error;
            nextErrors[slot] += 5 * error;
            nextErrors[slot + direction] += error;

            if (draw) {
                const diameter = Math.min(
                    width,
                    height,
                    Math.sqrt(area) * (0.37 + 0.85 * darkness)
                );
                const x =
                    left + cellWidth * (0.25 + 0.5 * random()) - diameter / 2;
                const y =
                    top + cellHeight * (0.25 + 0.5 * random()) - diameter / 2;
                dots.push({
                    x: Math.max(0, Math.min(width - diameter, x)),
                    y: Math.max(0, Math.min(height - diameter, y)),
                    w: diameter,
                    h: diameter,
                    color: "#171717",
                });
            }
        }
        [errors, nextErrors] = [nextErrors, errors];
        nextErrors.fill(0);
    }

    for (let index = dots.length - 1; index > 0; index--) {
        const other = Math.floor(random() * (index + 1));
        [dots[index], dots[other]] = [dots[other], dots[index]];
    }
    yield* dots;
}
