import { fit, MODES, type Mark, type Mode } from "../src/fit";

const THUMBNAIL_BUDGET_MS = 4;
const THUMBNAIL_SCALE = 2;
const INK_THUMBNAIL_MARKS = 700;
const DEFAULT_THUMBNAIL_MARKS = 300;

export function requireElement<T extends Element>(
    selector: string,
    elementType: abstract new () => T,
    root: ParentNode = document
): T {
    const element = root.querySelector(selector);
    if (!(element instanceof elementType))
        throw new Error(`Missing Mosaic element ${selector}`);
    return element;
}

function requireModeButton(mode: Mode): HTMLButtonElement {
    return requireElement(`#${mode}`, HTMLButtonElement);
}

export const modeButtons = {
    ellipse: requireModeButton("ellipse"),
    dot: requireModeButton("dot"),
    rect: requireModeButton("rect"),
    blocks: requireModeButton("blocks"),
    ink: requireModeButton("ink"),
    facets: requireModeButton("facets"),
} satisfies Record<Mode, HTMLButtonElement>;

let thumbnailFrame = 0;

export function paintMark(
    context: CanvasRenderingContext2D,
    { x, y, w, h, color, triangle }: Mark,
    mode: Mode,
    index: number
): void {
    context.fillStyle = color;
    if (triangle) {
        const [ax, ay, bx, by, cx, cy] = triangle;
        context.beginPath();
        context.moveTo(ax, ay);
        context.lineTo(bx, by);
        context.lineTo(cx, cy);
        context.closePath();
        context.fill();
    } else if (index === 0 || mode === "rect" || mode === "blocks") {
        context.fillRect(x, y, w, h);
    } else {
        context.beginPath();
        context.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, 2 * Math.PI);
        context.fill();
    }
}

export function renderThumbnails(
    rgba: Uint8ClampedArray,
    width: number,
    height: number
): void {
    cancelAnimationFrame(thumbnailFrame);
    const thumbnails = MODES.map((mode) => {
        const button = modeButtons[mode];
        const canvas = requireElement("canvas", HTMLCanvasElement, button);
        button.removeAttribute("data-thumbnail");
        canvas.hidden = true;
        return { mode, button, canvas };
    });

    let tile = 0;
    function nextThumbnail(): void {
        thumbnailFrame = 0;
        const { mode, button, canvas } = thumbnails[tile];
        canvas.width = width * THUMBNAIL_SCALE;
        canvas.height = height * THUMBNAIL_SCALE;
        const context = canvas.getContext("2d");
        if (!context) {
            advance();
            return;
        }
        context.scale(THUMBNAIL_SCALE, THUMBNAIL_SCALE);

        const marks = fit(
            rgba,
            width,
            height,
            mode === "ink" ? INK_THUMBNAIL_MARKS : DEFAULT_THUMBNAIL_MARKS,
            mode
        );
        let painted = 0;
        const step = (): void => {
            const deadline = performance.now() + THUMBNAIL_BUDGET_MS;
            try {
                do {
                    const next = marks.next();
                    if (next.done) {
                        if (painted > 0) {
                            canvas.hidden = false;
                            button.toggleAttribute("data-thumbnail", true);
                        }
                        advance();
                        return;
                    }
                    paintMark(context, next.value, mode, painted++);
                } while (performance.now() < deadline);
            } catch {
                advance();
                return;
            }
            thumbnailFrame = requestAnimationFrame(step);
        };
        step();
    }

    function advance(): void {
        tile++;
        if (tile < thumbnails.length)
            thumbnailFrame = requestAnimationFrame(nextThumbnail);
    }

    thumbnailFrame = requestAnimationFrame(nextThumbnail);
}
