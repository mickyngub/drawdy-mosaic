import { applyTheme, isRecord, parsePanelStyling } from "./theme";
import {
    modeButtons,
    paintMark,
    renderThumbnails,
    requireElement,
} from "./picker";
import { fit, MODES, type Mark, type Mode } from "../src/fit";
import type { DriverToWebview, WebviewToDriver } from "../src/messages";

type DrawdyApi = {
    postMessage(message: WebviewToDriver): void;
    onMessage(listener: (message: unknown) => void): () => void;
};

declare function acquireDrawdyApi(): DrawdyApi;

type Source = {
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
    sourceId?: string;
};

type Mosaic = {
    mode: Mode;
    budget: number;
    marks: Mark[];
};

type BoardRequest = { type: "selection" | "place"; revision: number };
type PanelMessage =
    | Exclude<DriverToWebview, { type: "theme" }>
    | { type: "theme"; styling: Parameters<typeof applyTheme>[0] };
type ImageReadOutcome = "adopted" | "superseded";
type Notice = { text: string; tone?: "error" | "success" };

const WORKING_SIDE_PX = 384;
const THUMBNAIL_SIDE_PX = 96;
const PREVIEW_SCALE = 3;
const FRAME_BUDGET_MS = 8;
const REFINEMENT_LEVELS = 20;
const COARSE_BUDGET = 8;
const DETAIL_DEBOUNCE_MS = 180;
const AUTO_DURATION_MS = 2500;
const REPLAY_DURATION_MS = 10000;

const api = typeof acquireDrawdyApi === "function" ? acquireDrawdyApi() : null;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const number = new Intl.NumberFormat();
const stage = requireElement("#stage", HTMLElement);
const empty = requireElement("#empty-state", HTMLElement);
const preview = requireElement("#preview", HTMLElement);
const actions = requireElement("#preview-actions", HTMLElement);
const mosaicCanvas = requireElement("#mosaic", HTMLCanvasElement);
const originalCanvas = requireElement("#original", HTMLCanvasElement);
const uploadInput = requireElement("#upload-input", HTMLInputElement);
const uploadButtons = findButtons("button[data-upload]");
const selectionButtons = findButtons("button[data-selection]");
const budgetInput = requireElement("#budget", HTMLInputElement);
const budgetValue = requireElement("#budget-value", HTMLElement);
const shapeReadout = requireElement("#shape-readout", HTMLElement);
const shapeCount = requireElement("#shape-count", HTMLElement);
const progress = requireElement("#progress", HTMLProgressElement);
const compare = requireElement("#compare", HTMLButtonElement);
const replay = requireElement("#replay", HTMLButtonElement);
const stop = requireElement("#stop", HTMLButtonElement);
const place = requireElement("#place", HTMLButtonElement);
const status = requireElement("#status", HTMLElement);

let source: Source | null = null;
let mosaic: Mosaic | null = null;
let mode: Mode = "ellipse";
let boardRequest: BoardRequest | null = null;
let notice: Notice | null = null;
let sourceRevision = 0;
let loading = false;
let showOriginal = false;
let frameId = 0;
let detailTimer = 0;

function findButtons(selector: string): HTMLButtonElement[] {
    const buttons = Array.from(document.querySelectorAll(selector)).filter(
        (element) => element instanceof HTMLButtonElement
    );
    return buttons;
}

function formatShapes(count: number): string {
    return `${number.format(count)} ${count === 1 ? "shape" : "shapes"}`;
}

function render(): void {
    const count = mosaic?.marks.length ?? 0;
    const generating = frameId !== 0 || detailTimer !== 0;
    const showSource = showOriginal || count === 0;
    const checkingSelection =
        boardRequest?.type === "selection" &&
        boardRequest.revision === sourceRevision;

    stage.toggleAttribute("data-loaded", source !== null);
    empty.hidden = source !== null;
    preview.hidden = actions.hidden = shapeReadout.hidden = source === null;
    mosaicCanvas.hidden = showSource;
    originalCanvas.hidden = !showSource;
    compare.disabled = count === 0;
    compare.setAttribute("aria-pressed", String(showOriginal));
    replay.hidden = generating;
    replay.disabled = loading || checkingSelection;
    stop.hidden = !generating;

    shapeCount.textContent = formatShapes(count);
    progress.hidden = !generating;
    progress.max = mosaic?.budget ?? budgetInput.valueAsNumber;
    progress.value = count;

    for (const button of selectionButtons)
        button.disabled = !api || boardRequest !== null;
    place.disabled =
        !api ||
        boardRequest !== null ||
        loading ||
        generating ||
        count === 0 ||
        mosaic?.mode !== mode ||
        mosaic.budget !== budgetInput.valueAsNumber;

    const currentStatus =
        boardRequest?.type === "place"
            ? { text: "Placing mosaic…" }
            : loading || checkingSelection
              ? { text: "Reading image…" }
              : (notice ??
                (generating
                    ? { text: "Building mosaic…" }
                    : !api
                      ? { text: "Open in Drawdy to place on a board." }
                      : { text: "" }));

    if (status.textContent !== currentStatus.text)
        status.textContent = currentStatus.text;
    status.dataset.tone = currentStatus.tone ?? "";
}

function cancelGeneration(): void {
    cancelAnimationFrame(frameId);
    clearTimeout(detailTimer);
    frameId = detailTimer = 0;
}

function startGeneration(duration: number): void {
    if (!source) return;

    const context = mosaicCanvas.getContext("2d");
    if (!context) {
        notice = {
            text: "The mosaic preview could not be drawn.",
            tone: "error",
        };
        render();
        return;
    }

    const { width, height, rgba } = source;
    const run: Mosaic = { mode, budget: budgetInput.valueAsNumber, marks: [] };
    const refining = run.mode === "blocks" || run.mode === "facets";
    const createSequence = (budget: number, marks: Mark[]) => ({
        budget,
        marks,
        sequence: fit(rgba, width, height, budget, run.mode),
    });
    let pending = refining ? null : createSequence(run.budget, run.marks);
    let completedBudget = 0;
    mosaic = run;
    context.setTransform(PREVIEW_SCALE, 0, 0, PREVIEW_SCALE, 0, 0);
    context.clearRect(0, 0, width, height);
    let startedAt: number | undefined;

    const step = (now: number): void => {
        if (mosaic !== run) return;
        startedAt ??= now;
        const elapsed =
            duration === 0 ? 1 : Math.min(1, (now - startedAt) / duration);
        const level =
            Math.floor(elapsed * REFINEMENT_LEVELS) / REFINEMENT_LEVELS;
        const coarse = Math.min(COARSE_BUDGET, run.budget);
        const target = refining
            ? Math.ceil(coarse + (run.budget - coarse) * level ** 2)
            : Math.max(1, Math.ceil(run.budget * elapsed ** 3));
        const deadline = performance.now() + FRAME_BUDGET_MS;
        let finished = false;

        try {
            if (!pending && target > completedBudget) {
                pending = createSequence(target, []);
            }
            if (pending) {
                const { budget, marks, sequence } = pending;
                const limit = refining ? budget : target;
                while (marks.length < limit && performance.now() < deadline) {
                    const next = sequence.next();
                    if (next.done) {
                        finished = true;
                        break;
                    }
                    if (!refining)
                        paintMark(context, next.value, run.mode, marks.length);
                    marks.push(next.value);
                }

                finished ||= marks.length === budget;
                if (finished && refining) {
                    context.clearRect(0, 0, width, height);
                    for (const [index, mark] of marks.entries()) {
                        paintMark(context, mark, run.mode, index);
                    }
                    run.marks = marks;
                    completedBudget = budget;
                    pending = null;
                    finished = budget === run.budget;
                }
            }
        } catch {
            frameId = 0;
            mosaic = null;
            notice = {
                text: "The mosaic could not be generated. Try Replay.",
                tone: "error",
            };
            render();
            return;
        }

        if (finished) {
            frameId = 0;
        } else {
            frameId = requestAnimationFrame(step);
        }
        render();
    };

    frameId = requestAnimationFrame(step);
    render();
}

function rebuild(debounce = false, isReplay = false): void {
    if (!source || loading) return;
    cancelGeneration();
    mosaic = null;
    showOriginal = false;
    notice = null;
    const duration = isReplay
        ? REPLAY_DURATION_MS
        : reducedMotion.matches
          ? 0
          : AUTO_DURATION_MS;
    if (debounce) {
        detailTimer = window.setTimeout(() => {
            detailTimer = 0;
            startGeneration(duration);
        }, DETAIL_DEBOUNCE_MS);
        render();
    } else {
        startGeneration(duration);
    }
}

function readRaster(
    image: CanvasImageSource,
    originalWidth: number,
    originalHeight: number,
    longestSide = WORKING_SIDE_PX
): Source {
    const scale = longestSide / Math.max(originalWidth, originalHeight);
    const width = Math.max(1, Math.round(originalWidth * scale));
    const height = Math.max(1, Math.round(originalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable.");

    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, width, height);
    return {
        width,
        height,
        rgba: context.getImageData(0, 0, width, height).data,
    };
}

function adoptRaster(
    image: CanvasImageSource,
    width: number,
    height: number,
    sourceId?: string
): void {
    const raster = readRaster(image, width, height);
    const highWidth = raster.width * PREVIEW_SCALE;
    const highHeight = raster.height * PREVIEW_SCALE;
    originalCanvas.width = mosaicCanvas.width = highWidth;
    originalCanvas.height = mosaicCanvas.height = highHeight;
    const context = originalCanvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable.");

    context.fillStyle = "#fff";
    context.fillRect(0, 0, highWidth, highHeight);
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, highWidth, highHeight);
    source = { ...raster, sourceId };

    const thumbnail = readRaster(
        originalCanvas,
        highWidth,
        highHeight,
        THUMBNAIL_SIDE_PX
    );
    renderThumbnails(thumbnail.rgba, thumbnail.width, thumbnail.height);
}

async function decodeAndAdoptImageIfCurrent(
    blob: Blob,
    revision: number,
    sourceId?: string
): Promise<ImageReadOutcome> {
    let bitmap: ImageBitmap;
    try {
        bitmap = await createImageBitmap(blob);
    } catch {
        if (revision !== sourceRevision) return "superseded";

        const url = URL.createObjectURL(blob);
        try {
            const image = new Image();
            image.src = url;
            await image.decode();
            if (revision !== sourceRevision) return "superseded";
            adoptRaster(
                image,
                image.naturalWidth,
                image.naturalHeight,
                sourceId
            );
            return "adopted";
        } finally {
            URL.revokeObjectURL(url);
        }
    }

    try {
        if (revision !== sourceRevision) return "superseded";
        adoptRaster(bitmap, bitmap.width, bitmap.height, sourceId);
        return "adopted";
    } finally {
        bitmap.close();
    }
}

async function useImage(blob: Blob, sourceId?: string): Promise<void> {
    const revision = ++sourceRevision;
    cancelGeneration();
    loading = true;
    notice = null;
    render();

    const outcome = await decodeAndAdoptImageIfCurrent(
        blob,
        revision,
        sourceId
    ).catch((): "unreadable" => "unreadable");
    if (revision !== sourceRevision || outcome === "superseded") return;
    loading = false;
    if (outcome === "unreadable") {
        notice = {
            text: "That image could not be read. Try another image.",
            tone: "error",
        };
        render();
        return;
    }

    rebuild();
}

function request(message: WebviewToDriver): void {
    try {
        api?.postMessage(message);
    } catch {
        boardRequest = null;
        notice = {
            text: "Drawdy could not be reached. Try again.",
            tone: "error",
        };
        render();
    }
}

function useSelection(): void {
    if (!api || boardRequest) return;
    boardRequest = { type: "selection", revision: sourceRevision };
    notice = null;
    render();
    request({ type: "selection" });
}

function placeMosaic(): void {
    if (place.disabled || !source || !mosaic) return;
    const { width, height, sourceId } = source;
    const { mode, marks } = mosaic;
    boardRequest = { type: "place", revision: sourceRevision };
    notice = null;
    render();
    request({
        type: "place",
        width,
        height,
        mode,
        marks,
        ...(sourceId ? { sourceId } : {}),
    });
}

function parseDriverMessage(value: unknown): PanelMessage | null {
    if (!isRecord(value)) return null;
    switch (value.type) {
        case "theme": {
            const styling = parsePanelStyling(value.styling);
            return styling ? { type: "theme", styling } : null;
        }
        case "source": {
            const { blob, sourceId } = value;
            if (
                !(blob instanceof Blob) ||
                typeof sourceId !== "string" ||
                !sourceId
            )
                return null;
            return { type: "source", blob, sourceId };
        }
        case "placed": {
            const { count } = value;
            if (
                typeof count !== "number" ||
                !Number.isSafeInteger(count) ||
                count < 1
            )
                return null;
            return { type: "placed", count };
        }
        case "error":
            return typeof value.message === "string"
                ? { type: "error", message: value.message }
                : null;
        case "reset":
            return { type: "reset" };
        default:
            return null;
    }
}

function handleDriverMessage(message: PanelMessage): void {
    switch (message.type) {
        case "theme":
            applyTheme(message.styling);
            return;
        case "reset":
            boardRequest = null;
            render();
            return;
        case "source": {
            const selection =
                boardRequest?.type === "selection" ? boardRequest : null;
            if (selection) boardRequest = null;
            const current = selection
                ? selection.revision === sourceRevision
                : sourceRevision === 0;
            if (current) {
                void useImage(message.blob, message.sourceId);
            } else {
                render();
            }
            return;
        }
        case "placed": {
            if (boardRequest?.type !== "place") return;
            const current = boardRequest.revision === sourceRevision;
            boardRequest = null;
            if (current)
                notice = {
                    text: `Placed ${formatShapes(message.count)} on the board.`,
                    tone: "success",
                };
            render();
            return;
        }
        case "error": {
            const relevant =
                !boardRequest || boardRequest.revision === sourceRevision;
            boardRequest = null;
            if (relevant) notice = { text: message.message, tone: "error" };
            render();
        }
    }
}

function imageFile(transfer: DataTransfer | null): File | undefined {
    return Array.from(transfer?.files ?? []).find((file) =>
        file.type.startsWith("image/")
    );
}

for (const button of uploadButtons)
    button.addEventListener("click", () => uploadInput.click());
for (const button of selectionButtons)
    button.addEventListener("click", useSelection);

uploadInput.addEventListener("change", () => {
    const file = uploadInput.files?.[0];
    uploadInput.value = "";
    if (file) void useImage(file);
});

stage.addEventListener("dragover", (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    stage.toggleAttribute("data-dragover", true);
});
stage.addEventListener("dragleave", (event) => {
    if (
        !(event.relatedTarget instanceof Node) ||
        !stage.contains(event.relatedTarget)
    ) {
        stage.removeAttribute("data-dragover");
    }
});
stage.addEventListener("drop", (event) => {
    event.preventDefault();
    stage.removeAttribute("data-dragover");
    const file = imageFile(event.dataTransfer);
    if (file) void useImage(file);
    else if (event.dataTransfer?.files.length) {
        notice = {
            text: "Drop an image file to make a mosaic.",
            tone: "error",
        };
        render();
    }
});

document.addEventListener("paste", (event) => {
    const file = imageFile(event.clipboardData);
    if (!file) return;
    event.preventDefault();
    void useImage(file);
});

for (const key of MODES) {
    modeButtons[key].addEventListener("click", () => {
        if (mode === key) return;
        modeButtons[mode].setAttribute("aria-pressed", "false");
        mode = key;
        modeButtons[mode].setAttribute("aria-pressed", "true");
        rebuild();
    });
}

budgetInput.addEventListener("input", () => {
    budgetValue.textContent = number.format(budgetInput.valueAsNumber);
    rebuild(true);
});

compare.addEventListener("click", () => {
    showOriginal = !showOriginal;
    render();
});

replay.addEventListener("click", () => {
    rebuild(false, true);
    stop.focus();
});

stop.addEventListener("click", () => {
    cancelGeneration();
    notice = { text: "Stopped. Replay to build the mosaic again." };
    render();
    replay.focus();
});

place.addEventListener("click", placeMosaic);
document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !api || event.repeat) return;
    event.preventDefault();
    request({ type: "close" });
});

budgetInput.value = budgetInput.max;
budgetValue.textContent = number.format(budgetInput.valueAsNumber);
render();
api?.onMessage((value) => {
    const message = parseDriverMessage(value);
    if (message) handleDriverMessage(message);
});
request({ type: "ready" });
