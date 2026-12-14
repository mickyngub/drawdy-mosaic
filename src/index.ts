import type { DriverModule, ModuleStyling } from "@drawdy/driver-protocol";
import {
    connectBoard,
    findFreeRect,
    revealMosaic,
    visibleArea,
    type Send,
} from "./board";
import type { DriverToWebview, WebviewToDriver } from "./messages";
import {
    isValidPlacement,
    markElements,
    preferredRect,
    type PlaceMessage,
} from "./placement";
import { WEBVIEW_HTML } from "./webview-html";
import { ACTION_BUTTON_SVG } from "./action-button";

const PICK_IMAGE_MESSAGE =
    "Select one image on the board, then click Use board selection.";
const PERMISSION_MESSAGE =
    "Reload the board and click Allow to let Mosaic read and edit it.";
const READ_FAILED_MESSAGE =
    "Mosaic couldn’t open that image. Try selecting it again or uploading the file.";
const PLACE_FAILED_MESSAGE = "Mosaic couldn’t place the result. Try again.";
const BOARD_FULL_MESSAGE =
    "This mosaic would exceed the board’s 10,000-element limit. Lower the detail or make room on the board.";

type Driver = {
    send: Send;
    generateId: () => string;
    styling: ModuleStyling;
    actionButtonId: string;
    webviewDomId: string;
    open: boolean;
    ready: boolean;
    viewSeq: number;
    readSeq: number;
    placing: boolean;
};

let driver: Driver | null = null;

function post(current: Driver, message: DriverToWebview): void {
    if (current !== driver) return;
    void current
        .send({
            type: "command:webview:post-message",
            req: { webviewDomId: current.webviewDomId, message },
        })
        .catch(() => {});
}

function postError(current: Driver, message: string): void {
    post(current, { type: "error", message });
}

export const activate: DriverModule["activate"] = async ({
    manifest,
    issueCommand,
    generateId,
    styling,
}) => {
    const send = connectBoard(manifest.driverId, issueCommand);
    const actionButtonId = `${manifest.driverId}:action-button`;
    const webviewDomId = `${manifest.driverId}:webview`;
    driver = {
        send,
        generateId,
        styling,
        actionButtonId,
        webviewDomId,
        open: false,
        ready: false,
        viewSeq: 0,
        readSeq: 0,
        placing: false,
    };

    const created = await send({
        type: "command:dom:create-action-button",
        req: { domElementId: actionButtonId, svg: ACTION_BUTTON_SVG },
    });
    if (created.res.error) return;

    await Promise.all([
        send({
            type: "subscription:dom:element-clicked",
            req: { domElementId: actionButtonId },
        }),
        send({ type: "subscription:webview:message", req: { webviewDomId } }),
        send({ type: "subscription:dom:theme-changed" }),
    ]);
};

async function openWebview(current: Driver): Promise<void> {
    const seq = ++current.viewSeq;
    current.open = true;
    const created = await current
        .send({
            type: "command:webview:create",
            req: {
                webviewDomId: current.webviewDomId,
                htmlContent: WEBVIEW_HTML,
                keepStateWhenClosed: true,
            },
        })
        .catch(() => null);
    if (seq !== current.viewSeq || current !== driver) return;
    if (!created || created.res.error) {
        current.open = false;
        return;
    }
    if (created.res.value?.created === false && current.ready) {
        await loadSelection(current, false);
    }
}

async function loadSelection(
    current: Driver,
    explicit: boolean
): Promise<void> {
    const seq = ++current.readSeq;
    const active = () =>
        current === driver && current.open && seq === current.readSeq;
    try {
        const selection = await current.send({
            type: "command:scene:get-current-selected-drawdy-elements",
        });
        if (!active()) return;
        if (selection.res.error) {
            if (selection.res.error.type === "unauthorized")
                postError(current, PERMISSION_MESSAGE);
            else if (explicit) postError(current, READ_FAILED_MESSAGE);
            return;
        }

        const ids = selection.res.value.drawdyElementIds;
        if (ids.length !== 1) {
            if (explicit) postError(current, PICK_IMAGE_MESSAGE);
            return;
        }

        const sourceId = ids[0];
        const source = await current.send({
            type: "command:scene:get-image-source",
            req: { drawdyElementId: sourceId },
        });
        if (!active()) return;
        if (!source.res.error) {
            post(current, {
                type: "source",
                sourceId,
                blob: source.res.value.blob,
            });
            return;
        }
        switch (source.res.error.type) {
            case "unauthorized":
                postError(current, PERMISSION_MESSAGE);
                return;
            case "not-found":
            case "bad-argument":
                if (explicit) postError(current, PICK_IMAGE_MESSAGE);
                return;
            default:
                postError(current, READ_FAILED_MESSAGE);
        }
    } catch {
        if (active()) postError(current, READ_FAILED_MESSAGE);
    }
}

async function place(current: Driver, message: PlaceMessage): Promise<void> {
    const { send, webviewDomId, generateId } = current;
    const { marks, mode, width, height, sourceId } = message;
    const sourceReply = sourceId
        ? await send({
              type: "command:scene:element-rects",
              req: { drawdyElementIds: [sourceId] },
          })
        : null;
    if (sourceReply?.res.error?.type === "unauthorized") {
        postError(current, PERMISSION_MESSAGE);
        return;
    }

    const source = sourceReply?.res.value?.rects[0]?.rect ?? null;
    const area = source ? null : await visibleArea(send, webviewDomId);
    const rect = await findFreeRect(
        send,
        preferredRect(width, height, source, area)
    );
    const elements = markElements(marks, mode, width, rect, generateId);
    const added = await send({
        type: "command:scene:add-drawdy-elements",
        req: { elements },
    });
    if (added.res.error) {
        postError(
            current,
            added.res.error.type === "unauthorized"
                ? PERMISSION_MESSAGE
                : PLACE_FAILED_MESSAGE
        );
        return;
    }

    const firstId = elements[0].drawdyElementId;
    const verified = await send({
        type: "command:scene:element-rects",
        req: { drawdyElementIds: [firstId] },
    });
    if (verified.res.error) {
        postError(
            current,
            verified.res.error.type === "unauthorized"
                ? PERMISSION_MESSAGE
                : PLACE_FAILED_MESSAGE
        );
        return;
    }
    // The host can acknowledge a batch without adding it when the board is full.
    if (
        !verified.res.value.rects.some(
            ({ drawdyElementId }) => drawdyElementId === firstId
        )
    ) {
        postError(current, BOARD_FULL_MESSAGE);
        return;
    }

    await revealMosaic(send, webviewDomId, rect).catch(() => {});
    post(current, { type: "placed", count: elements.length });
}

async function handleMessage(
    current: Driver,
    message: WebviewToDriver
): Promise<void> {
    if (!current.open) return;
    switch (message.type) {
        case "ready":
            current.ready = true;
            post(current, { type: "theme", styling: current.styling });
            await loadSelection(current, false);
            return;
        case "selection":
            await loadSelection(current, true);
            return;
        case "close":
            current.open = false;
            current.viewSeq++;
            current.readSeq++;
            await current.send({
                type: "command:webview:hide",
                req: { webviewDomId: current.webviewDomId },
            });
            return;
        case "place":
            if (current.placing) return;
            if (!isValidPlacement(message)) {
                postError(
                    current,
                    "Mosaic couldn’t read the result. Rebuild the preview and try again."
                );
                return;
            }
            current.placing = true;
            try {
                await place(current, message);
            } catch {
                postError(current, PLACE_FAILED_MESSAGE);
            } finally {
                current.placing = false;
            }
    }
}

export const onEvent: DriverModule["onEvent"] = async (event) => {
    if (!driver) return;
    const current = driver;
    if (event.type === "subscription:dom:theme-changed") {
        current.styling = event.body.styling;
        if (current.ready) {
            post(current, { type: "theme", styling: current.styling });
        }
        return;
    }
    if (
        event.type === "subscription:dom:element-clicked" &&
        event.body.domElementId === current.actionButtonId
    ) {
        await openWebview(current);
        return;
    }
    if (
        event.type !== "subscription:webview:message" ||
        event.body.webviewDomId !== current.webviewDomId
    )
        return;
    const { message } = event.body;
    if (!message || typeof message !== "object" || !("type" in message)) return;
    await handleMessage(current, message as WebviewToDriver).catch(() => {});
};
