import type { DriverModule, ModuleStyling } from "@drawdy/driver-protocol";
import {
    clearSelectionAndRevealMosaicIfViewActive,
    connectBoard,
    findFreeRect,
    visibleArea,
    type Send,
} from "./board";
import type { DriverToWebview } from "./messages";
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
const PLACEMENT_BUSY_MESSAGE =
    "The previous placement is still finishing. Try again.";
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
    placingViewSeq: number | null;
};

type PlacementOutcome =
    | { type: "placed"; count: number }
    | { type: "inactive" | "unauthorized" | "failed" | "full" };

const PLACEMENT_ERRORS = {
    unauthorized: PERMISSION_MESSAGE,
    failed: PLACE_FAILED_MESSAGE,
    full: BOARD_FULL_MESSAGE,
} satisfies Record<
    Exclude<PlacementOutcome["type"], "placed" | "inactive">,
    string
>;

let driver: Driver | null = null;

function isOpenView(current: Driver, viewSeq: number): boolean {
    return current === driver && current.open && current.viewSeq === viewSeq;
}

async function postToCurrentDriverPanel(
    current: Driver,
    message: DriverToWebview
): Promise<void> {
    if (current !== driver) return;
    await current
        .send({
            type: "command:webview:post-message",
            req: { webviewDomId: current.webviewDomId, message },
        })
        .catch(() => {});
}

function postError(current: Driver, message: string): void {
    void postToCurrentDriverPanel(current, { type: "error", message });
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
    const current: Driver = {
        send,
        generateId,
        styling,
        actionButtonId,
        webviewDomId,
        open: false,
        ready: false,
        viewSeq: 0,
        readSeq: 0,
        placingViewSeq: null,
    };
    driver = current;

    const created = await send({
        type: "command:dom:create-action-button",
        req: { domElementId: actionButtonId, svg: ACTION_BUTTON_SVG },
    });
    if (current !== driver || created.res.error) return;

    await Promise.all([
        send({
            type: "subscription:dom:element-clicked",
            req: { domElementId: actionButtonId },
        }),
        send({ type: "subscription:webview:message", req: { webviewDomId } }),
        send({ type: "subscription:dom:theme-changed" }),
    ]);
};

async function openWebviewAndReadSelection(current: Driver): Promise<void> {
    const reset = current.open && current.ready;
    const viewSeq = ++current.viewSeq;
    const readSeq = ++current.readSeq;
    current.open = true;
    if (reset) {
        await postToCurrentDriverPanel(current, { type: "reset" });
        if (!isOpenView(current, viewSeq)) return;
    }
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
    if (!isOpenView(current, viewSeq)) return;
    if (!created || created.res.error) {
        current.open = false;
        return;
    }
    if (
        !created.res.value.created &&
        current.ready &&
        current.readSeq === readSeq
    ) {
        await readAndPostSelectedImageIfViewActive(current, false);
    }
}

async function readAndPostSelectedImageIfViewActive(
    current: Driver,
    explicit: boolean
): Promise<void> {
    const viewSeq = current.viewSeq;
    const readSeq = ++current.readSeq;
    const isReadActive = () =>
        isOpenView(current, viewSeq) && readSeq === current.readSeq;
    try {
        const selection = await current.send({
            type: "command:scene:get-current-selected-drawdy-elements",
        });
        if (!isReadActive()) return;
        if (selection.res.error) {
            if (explicit)
                postError(
                    current,
                    selection.res.error.type === "unauthorized"
                        ? PERMISSION_MESSAGE
                        : READ_FAILED_MESSAGE
                );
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
        if (!isReadActive()) return;
        if (!source.res.error) {
            void postToCurrentDriverPanel(current, {
                type: "source",
                sourceId,
                blob: source.res.value.blob,
            });
            return;
        }
        if (!explicit) return;
        switch (source.res.error.type) {
            case "unauthorized":
                postError(current, PERMISSION_MESSAGE);
                return;
            case "not-found":
            case "bad-argument":
                postError(current, PICK_IMAGE_MESSAGE);
                return;
            default:
                postError(current, READ_FAILED_MESSAGE);
        }
    } catch {
        if (explicit && isReadActive()) postError(current, READ_FAILED_MESSAGE);
    }
}

async function addAndVerifyMosaicIfViewActive(
    current: Driver,
    message: PlaceMessage,
    isViewActive: () => boolean
): Promise<PlacementOutcome> {
    const { send, webviewDomId, generateId } = current;
    const { marks, mode, width, height, sourceId } = message;
    const sourceReply = sourceId
        ? await send({
              type: "command:scene:element-rects",
              req: { drawdyElementIds: [sourceId] },
          })
        : null;
    if (!isViewActive()) return { type: "inactive" };
    if (sourceReply?.res.error?.type === "unauthorized")
        return { type: "unauthorized" };

    const source = sourceReply?.res.value?.rects[0]?.rect ?? null;
    const area = source ? null : await visibleArea(send, webviewDomId);
    if (!isViewActive()) return { type: "inactive" };

    const rect = await findFreeRect(
        send,
        preferredRect(width, height, source, area)
    );
    if (!isViewActive()) return { type: "inactive" };

    const elements = markElements(marks, mode, width, rect, generateId);
    const added = await send({
        type: "command:scene:add-drawdy-elements",
        req: { elements },
    });
    if (added.res.error)
        return {
            type:
                added.res.error.type === "unauthorized"
                    ? "unauthorized"
                    : "failed",
        };

    const firstId = elements[0].drawdyElementId;
    const verified = await send({
        type: "command:scene:element-rects",
        req: { drawdyElementIds: [firstId] },
    });
    if (verified.res.error)
        return {
            type:
                verified.res.error.type === "unauthorized"
                    ? "unauthorized"
                    : "failed",
        };
    if (
        !verified.res.value.rects.some(
            ({ drawdyElementId }) => drawdyElementId === firstId
        )
    )
        return { type: "full" };

    await clearSelectionAndRevealMosaicIfViewActive(
        send,
        webviewDomId,
        rect,
        isViewActive
    ).catch(() => {});
    return { type: "placed", count: elements.length };
}

async function resetPendingRequestsAndHideWebview(
    current: Driver
): Promise<void> {
    current.open = false;
    const viewSeq = ++current.viewSeq;
    current.readSeq++;
    await postToCurrentDriverPanel(current, { type: "reset" });
    if (current !== driver || current.viewSeq !== viewSeq) return;

    await current.send({
        type: "command:webview:hide",
        req: { webviewDomId: current.webviewDomId },
    });
}

async function addMosaicOnceAndReportOutcome(
    current: Driver,
    message: unknown
): Promise<void> {
    const viewSeq = current.viewSeq;
    if (current.placingViewSeq === viewSeq) return;
    if (!isValidPlacement(message)) {
        postError(
            current,
            "Mosaic couldn’t read the result. Rebuild the preview and try again."
        );
        return;
    }
    current.readSeq++;
    if (current.placingViewSeq !== null) {
        postError(current, PLACEMENT_BUSY_MESSAGE);
        return;
    }

    current.placingViewSeq = viewSeq;
    const isViewActive = () => isOpenView(current, viewSeq);
    try {
        const outcome = await addAndVerifyMosaicIfViewActive(
            current,
            message,
            isViewActive
        ).catch((): PlacementOutcome => ({ type: "failed" }));
        if (!isViewActive() || outcome.type === "inactive") return;
        if (outcome.type === "placed")
            void postToCurrentDriverPanel(current, outcome);
        else postError(current, PLACEMENT_ERRORS[outcome.type]);
    } finally {
        current.placingViewSeq = null;
    }
}

async function handleWebviewMessage(
    current: Driver,
    message: unknown
): Promise<void> {
    if (
        !current.open ||
        !message ||
        typeof message !== "object" ||
        !("type" in message)
    )
        return;
    switch (message.type) {
        case "ready":
            current.ready = true;
            void postToCurrentDriverPanel(current, {
                type: "theme",
                styling: current.styling,
            });
            if (current.placingViewSeq !== current.viewSeq)
                await readAndPostSelectedImageIfViewActive(current, false);
            return;
        case "selection":
            await readAndPostSelectedImageIfViewActive(current, true);
            return;
        case "close":
            await resetPendingRequestsAndHideWebview(current);
            return;
        case "place":
            await addMosaicOnceAndReportOutcome(current, message);
    }
}

export const onEvent: DriverModule["onEvent"] = async (event) => {
    if (!driver) return;
    const current = driver;
    if (event.type === "subscription:dom:theme-changed") {
        current.styling = event.body.styling;
        if (current.ready) {
            void postToCurrentDriverPanel(current, {
                type: "theme",
                styling: current.styling,
            });
        }
        return;
    }
    if (
        event.type === "subscription:dom:element-clicked" &&
        event.body.domElementId === current.actionButtonId
    ) {
        await openWebviewAndReadSelection(current);
        return;
    }
    if (
        event.type !== "subscription:webview:message" ||
        event.body.webviewDomId !== current.webviewDomId
    )
        return;
    const { message } = event.body;
    await handleWebviewMessage(current, message).catch(() => {});
};
