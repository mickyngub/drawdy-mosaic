import type {
    DistributiveOmit,
    DriverCommandIssuer,
    DriverCommandRequest,
    DriverCommandResponseFor,
} from "@drawdy/driver-protocol";
import {
    PLACE_GAP,
    bottom,
    candidateRects,
    firstFreeRect,
    right,
    type Rect,
} from "./placement";

const DRAWER_MARGIN_PX = 16;
const DRAWER_FALLBACK_PX = 360;
const FLY_DURATION_MS = 350;
let requestId = 0;

type Command = DistributiveOmit<DriverCommandRequest, "requestId" | "driverId">;
type Reply<T extends Command> = DriverCommandResponseFor<
    Extract<DriverCommandRequest, { type: T["type"] }>
>;

export function connectBoard(
    driverId: string,
    issueCommand: DriverCommandIssuer
) {
    return <const T extends Command>(command: T) => {
        const request = {
            ...command,
            driverId,
            requestId: String(requestId++),
        };
        return issueCommand(request) as Promise<Reply<T>>;
    };
}

export type Send = ReturnType<typeof connectBoard>;

async function zoomLevel(send: Send): Promise<number> {
    const reply = await send({ type: "command:camera:get-info" });
    return reply.res.value?.zoom || 1;
}

export async function visibleArea(
    send: Send,
    webviewDomId: string
): Promise<Rect | null> {
    const view = await send({ type: "command:camera:get-viewport-rect" });
    const viewport = view.res.value?.rect;
    if (!viewport) return null;

    const drawer = await send({
        type: "command:dom:element-rect",
        req: { elementId: webviewDomId },
    });
    let drawerLeft: number | undefined;
    if (drawer.res.value && drawer.res.value.width > 0) {
        const point = await send({
            type: "command:camera:screen-to-canvas",
            req: {
                x: drawer.res.value.x - DRAWER_MARGIN_PX,
                y: drawer.res.value.y,
            },
        });
        drawerLeft = point.res.value?.x;
    }
    drawerLeft ??=
        right(viewport) - DRAWER_FALLBACK_PX / (await zoomLevel(send));
    const width = Math.min(right(viewport), drawerLeft) - viewport.x;
    return { ...viewport, width: width > 0 ? width : viewport.width };
}

export async function findFreeRect(send: Send, preferred: Rect): Promise<Rect> {
    const candidates = candidateRects(preferred);
    const hits = await send({
        type: "command:scene:query-rect",
        req: {
            rect: {
                x: preferred.x - PLACE_GAP,
                y: preferred.y - PLACE_GAP,
                width:
                    Math.max(...candidates.map(right)) -
                    preferred.x +
                    2 * PLACE_GAP,
                height:
                    Math.max(...candidates.map(bottom)) -
                    preferred.y +
                    2 * PLACE_GAP,
            },
            properties: ["type"],
        },
    });
    const ids = hits.res.value?.drawdyElements
        .filter((element) => element.type !== "frame")
        .map((element) => element.id);
    if (!ids?.length) return preferred;

    const occupied = await send({
        type: "command:scene:element-rects",
        req: { drawdyElementIds: ids },
    });
    const rects = occupied.res.value?.rects;
    return (
        (rects &&
            firstFreeRect(
                candidates,
                rects.map(({ rect }) => rect)
            )) ??
        preferred
    );
}

export async function revealMosaic(
    send: Send,
    webviewDomId: string,
    placed: Rect
): Promise<void> {
    // Selecting every shape hides the mosaic behind thousands of selection outlines.
    await send({ type: "command:scene:clear-selection" });
    const area = await visibleArea(send, webviewDomId);
    if (
        area &&
        placed.x >= area.x &&
        placed.y >= area.y &&
        right(placed) <= right(area) &&
        bottom(placed) <= bottom(area)
    )
        return;

    const view = await send({ type: "command:camera:get-viewport-rect" });
    const zoom = await zoomLevel(send);
    const viewport = view.res.value?.rect;
    const covered =
        area && viewport
            ? right(viewport) - right(area)
            : DRAWER_FALLBACK_PX / zoom;
    await send({
        type: "command:camera:fly-to-rect",
        req: {
            rect: { ...placed, width: placed.width + Math.max(0, covered) },
            flyDurationMs: FLY_DURATION_MS,
            zoom,
        },
    });
}
