import type { DrawdyElementSchema } from "@drawdy/driver-protocol";
import { MODES, type Mark, type Mode } from "./fit.ts";
import type { WebviewToDriver } from "./messages";

export type Rect = { x: number; y: number; width: number; height: number };
export type PlaceMessage = Extract<WebviewToDriver, { type: "place" }>;
type Shape = Extract<DrawdyElementSchema, { type: "shape" }> & {
    componentType: "rect" | "circle";
};
type Line = Extract<DrawdyElementSchema, { type: "line" }>;
type Point = [number, number];
type MarkBounds = Pick<Mark, "x" | "y" | "w" | "h">;

export const MAX_MARKS = 4650;
export const MAX_SIDE = 384;
export const PLACE_GAP = 40;
const UPLOAD_SIDE = 480;
const SEARCH_COLUMNS = 4;
const SEARCH_TRIES = 24;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCoordinateWithinSide(value: unknown, side: number): value is number {
    return (
        typeof value === "number" &&
        Number.isFinite(value) &&
        value >= 0 &&
        value <= side
    );
}

function isNondegenerateTriangleWithinImage(
    value: unknown,
    width: number,
    height: number
): value is NonNullable<Mark["triangle"]> {
    if (!Array.isArray(value) || value.length !== 6) return false;
    const [ax, ay, bx, by, cx, cy]: unknown[] = value;
    return (
        isCoordinateWithinSide(ax, width) &&
        isCoordinateWithinSide(ay, height) &&
        isCoordinateWithinSide(bx, width) &&
        isCoordinateWithinSide(by, height) &&
        isCoordinateWithinSide(cx, width) &&
        isCoordinateWithinSide(cy, height) &&
        (bx - ax) * (cy - ay) !== (by - ay) * (cx - ax)
    );
}

function isValidMark(
    value: unknown,
    width: number,
    height: number,
    requiresTriangle: boolean
): value is Mark {
    if (!isRecord(value)) return false;
    const { x, y, w, h, color, triangle } = value;
    return (
        isCoordinateWithinSide(x, width) &&
        isCoordinateWithinSide(y, height) &&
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
        /^#[\da-f]{6}$/i.test(color) &&
        (requiresTriangle
            ? isNondegenerateTriangleWithinImage(triangle, width, height)
            : triangle === undefined)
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
    if (!isRecord(value)) return false;
    const { type, marks, mode, width, height, sourceId } = value;
    if (
        type !== "place" ||
        !MODES.some((supportedMode) => supportedMode === mode) ||
        !isValidSide(width) ||
        !isValidSide(height) ||
        (sourceId !== undefined &&
            (typeof sourceId !== "string" || sourceId.length === 0)) ||
        !Array.isArray(marks) ||
        marks.length === 0 ||
        marks.length > MAX_MARKS
    )
        return false;

    for (let index = 0; index < marks.length; index++) {
        const requiresTriangle = mode === "facets" && index > 0;
        if (!isValidMark(marks[index], width, height, requiresTriangle))
            return false;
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
        const besideSource = {
            x: right(source) + PLACE_GAP,
            y: source.y,
            width: source.height * (width / height),
            height: source.height,
        };
        return besideSource;
    }

    const scale = UPLOAD_SIDE / Math.max(width, height);
    const targetWidth = width * scale;
    const targetHeight = height * scale;
    const centered = {
        x: area ? area.x + (area.width - targetWidth) / 2 : 0,
        y: area ? area.y + (area.height - targetHeight) / 2 : 0,
        width: targetWidth,
        height: targetHeight,
    };
    return centered;
}

export function candidateRects(preferred: Rect): Rect[] {
    const candidates = Array.from({ length: SEARCH_TRIES }, (_, index) => ({
        ...preferred,
        x:
            preferred.x +
            (index % SEARCH_COLUMNS) * (preferred.width + PLACE_GAP),
        y:
            preferred.y +
            Math.floor(index / SEARCH_COLUMNS) * (preferred.height + PLACE_GAP),
    }));
    return candidates;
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
    const free = candidates.find((candidate) =>
        occupied.every((rect) => !overlaps(candidate, rect))
    );
    return free;
}

function coincidentBendsForSharpVertex(vertex: Point): Point[] {
    const bends = [vertex, vertex, vertex];
    return bends;
}

function overlapInteriorEdgesToHideRoundedCorners(
    { x, y, w, h }: MarkBounds,
    imageWidth: number,
    imageHeight: number
): MarkBounds {
    const bleed = Math.min(1, w / 7, h / 7);
    const left = Math.min(x, bleed);
    const top = Math.min(y, bleed);
    const expanded = {
        x: x - left,
        y: y - top,
        w: w + (left + Math.min(imageWidth - x - w, bleed)),
        h: h + (top + Math.max(0, Math.min(imageHeight - y - h, bleed))),
    };
    return expanded;
}

export function markElements(
    marks: Mark[],
    mode: Mode,
    imageWidth: number,
    rect: Rect,
    generateId: () => string
): (Shape | Line)[] {
    const scale = rect.width / imageWidth;
    const groupId = generateId();
    const point = (x: number, y: number): Point => [
        rect.x + x * scale,
        rect.y + y * scale,
    ];
    const elements = marks.map<Shape | Line>((mark, index) => {
        const { color, triangle } = mark;
        if (triangle) {
            const [ax, ay, bx, by, cx, cy] = triangle;
            const vertex = point(bx, by);
            const filledTriangle = {
                type: "line",
                drawdyElementId: generateId(),
                groupId,
                from: point(ax, ay),
                bend: coincidentBendsForSharpVertex(vertex),
                to: point(cx, cy),
                color: "transparent",
                fillColor: color,
                fillStyle: "solid",
                strokeWidth: 0,
                roughness: 0,
            } satisfies Line;
            return filledTriangle;
        }
        const { x, y, w, h } =
            mode === "blocks"
                ? overlapInteriorEdgesToHideRoundedCorners(
                      mark,
                      imageWidth,
                      rect.height / scale
                  )
                : mark;
        const shape = {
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
        } satisfies Shape;
        return shape;
    });
    return elements;
}
