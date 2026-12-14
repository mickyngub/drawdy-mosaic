import type { DrawdyElementSchema } from "@drawdy/driver-protocol";
import { MODES, type Mark, type Mode } from "./fit.ts";
import type { WebviewToDriver } from "./messages";

export type Rect = { x: number; y: number; width: number; height: number };
export type PlaceMessage = Extract<WebviewToDriver, { type: "place" }>;
type Shape = Extract<DrawdyElementSchema, { type: "shape" }> & {
    componentType: "rect" | "circle";
};

export const MAX_MARKS = 4650;
export const MAX_SIDE = 384;
export const PLACE_GAP = 40;
const UPLOAD_SIDE = 480;
const SEARCH_COLUMNS = 4;
const SEARCH_TRIES = 24;

function isValidMark(
    value: unknown,
    width: number,
    height: number
): value is Mark {
    if (!value || typeof value !== "object") return false;
    const { x, y, w, h, color } = value as Partial<Mark>;
    return (
        typeof x === "number" &&
        Number.isFinite(x) &&
        x >= 0 &&
        typeof y === "number" &&
        Number.isFinite(y) &&
        y >= 0 &&
        typeof w === "number" &&
        Number.isFinite(w) &&
        w > 0 &&
        typeof h === "number" &&
        Number.isFinite(h) &&
        h > 0 &&
        x + w <= width &&
        y + h <= height &&
        typeof color === "string" &&
        color.length === 7 &&
        /^#[\da-f]{6}$/i.test(color)
    );
}

function isValidSide(value: unknown): value is number {
    return (
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 1 &&
        value <= MAX_SIDE
    );
}

export function isValidPlacement(value: unknown): value is PlaceMessage {
    if (!value || typeof value !== "object") return false;
    const { type, marks, mode, width, height, sourceId } =
        value as Partial<PlaceMessage>;
    if (
        type !== "place" ||
        !mode ||
        !MODES.includes(mode) ||
        !isValidSide(width) ||
        !isValidSide(height) ||
        (sourceId !== undefined &&
            (typeof sourceId !== "string" || sourceId.length === 0)) ||
        !Array.isArray(marks) ||
        marks.length === 0 ||
        marks.length > MAX_MARKS
    )
        return false;

    for (const [index, mark] of marks.entries()) {
        if (!isValidMark(mark, width, height)) return false;
        const t = mark.triangle;
        if (mode !== "facets" || index === 0) {
            if (t !== undefined) return false;
            continue;
        }
        if (
            !Array.isArray(t) ||
            t.length !== 6 ||
            !Array.from(t).every(
                (v, i) =>
                    Number.isFinite(v) &&
                    v >= 0 &&
                    v <= (i % 2 ? height : width)
            )
        )
            return false;
        const [ax, ay, bx, by, cx, cy] = t;
        if ((bx - ax) * (cy - ay) === (by - ay) * (cx - ax)) return false;
    }
    return true;
}

export const right = (rect: Rect): number => rect.x + rect.width;
export const bottom = (rect: Rect): number => rect.y + rect.height;

export function preferredRect(
    width: number,
    height: number,
    source: Rect | null,
    area: Rect | null
): Rect {
    if (source) {
        return {
            x: right(source) + PLACE_GAP,
            y: source.y,
            width: source.height * (width / height),
            height: source.height,
        };
    }

    const scale = UPLOAD_SIDE / Math.max(width, height);
    const targetWidth = width * scale;
    const targetHeight = height * scale;
    return {
        x: area ? area.x + (area.width - targetWidth) / 2 : 0,
        y: area ? area.y + (area.height - targetHeight) / 2 : 0,
        width: targetWidth,
        height: targetHeight,
    };
}

export function candidateRects(preferred: Rect): Rect[] {
    return Array.from({ length: SEARCH_TRIES }, (_, index) => ({
        ...preferred,
        x:
            preferred.x +
            (index % SEARCH_COLUMNS) * (preferred.width + PLACE_GAP),
        y:
            preferred.y +
            Math.floor(index / SEARCH_COLUMNS) * (preferred.height + PLACE_GAP),
    }));
}

function overlaps(a: Rect, b: Rect): boolean {
    return (
        a.x < right(b) + PLACE_GAP &&
        b.x < right(a) + PLACE_GAP &&
        a.y < bottom(b) + PLACE_GAP &&
        b.y < bottom(a) + PLACE_GAP
    );
}

export function firstFreeRect(
    candidates: Rect[],
    occupied: Rect[]
): Rect | undefined {
    return candidates.find((candidate) =>
        occupied.every((rect) => !overlaps(candidate, rect))
    );
}

export function markElements(
    marks: Mark[],
    mode: Mode,
    imageWidth: number,
    rect: Rect,
    generateId: () => string
): (Shape | Extract<DrawdyElementSchema, { type: "line" }>)[] {
    const scale = rect.width / imageWidth;
    const groupId = generateId();
    const point = (x: number, y: number): [number, number] => [
        rect.x + x * scale,
        rect.y + y * scale,
    ];
    return marks.map(({ x, y, w, h, color, triangle }, index) => {
        if (triangle) {
            const [ax, ay, bx, by, cx, cy] = triangle;
            const vertex = point(bx, by);
            // Three coincident bends keep each Catmull-Rom segment on one triangle edge. Drawdy closes the fill.
            return {
                type: "line",
                drawdyElementId: generateId(),
                groupId,
                from: point(ax, ay),
                bend: [vertex, vertex, vertex],
                to: point(cx, cy),
                color: "transparent",
                fillColor: color,
                fillStyle: "solid",
                strokeWidth: 0,
                roughness: 0,
            };
        }
        // Some Drawdy renderers round even zero-radius rectangles. Bleed only across interior edges.
        if (mode === "blocks") {
            const bleed = Math.min(1, w / 7, h / 7);
            const left = Math.min(x, bleed);
            const top = Math.min(y, bleed);
            w += left + Math.min(imageWidth - x - w, bleed);
            h +=
                top + Math.max(0, Math.min(rect.height / scale - y - h, bleed));
            x -= left;
            y -= top;
        }
        return {
            type: "shape",
            componentType:
                index === 0 || mode === "rect" || mode === "blocks"
                    ? "rect"
                    : "circle",
            drawdyElementId: generateId(),
            groupId,
            x: rect.x + x * scale,
            y: rect.y + y * scale,
            width: w * scale,
            height: h * scale,
            fillColor: color,
            fillStyle: "solid",
            opacity: 1,
            strokeColor: "transparent",
            strokeWidth: 0,
            cornerRadius: 0,
            roughness: 0,
        };
    });
}
