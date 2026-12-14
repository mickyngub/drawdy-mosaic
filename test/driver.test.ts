import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import type {
    DrawdyElementSchema,
    DriverCommandRequest,
    DriverCommandResponse,
    DriverCommandResponseFor,
    DriverManifest,
    DriverModule,
    ModuleStyling,
} from "@drawdy/driver-protocol";
import type { DriverToWebview, WebviewToDriver } from "../src/messages";

const MANIFEST = {
    driverId: "test.mosaic",
    driverName: "Mosaic",
    driverVersion: "1.0.0",
    main: "main.js",
    permissions: ["dom", "scene"],
} satisfies DriverManifest;

function fakeStyling(theme: ModuleStyling["theme"]): ModuleStyling {
    const foreground = theme === "light" ? "#555555" : "#aaaaaa";
    return {
        theme,
        background: foreground,
        foreground,
        surface: foreground,
        surface2: foreground,
        mutedForeground: foreground,
        primary: foreground,
        primaryForeground: foreground,
        accent: foreground,
        accentForeground: foreground,
        border: foreground,
        input: foreground,
        ring: foreground,
        destructive: foreground,
        success: foreground,
        warning: foreground,
        radiusSm: "4px",
        radiusMd: "8px",
        radiusLg: "12px",
        tokens: {
            "--dd-surface-panel": foreground,
            "--dd-surface-section": foreground,
            "--dd-surface-elevated": foreground,
            "--dd-surface-overlay": foreground,
            "--dd-surface-tooltip": foreground,
            "--dd-text-primary": foreground,
            "--dd-text-secondary": foreground,
            "--dd-text-tertiary": foreground,
            "--dd-text-disabled": foreground,
            "--dd-icon-disabled": foreground,
            "--dd-border-subtle": foreground,
            "--dd-border-medium": foreground,
            "--dd-border-strong": foreground,
            "--dd-divider": foreground,
            "--dd-divider-strong": foreground,
            "--dd-interaction-subtle": foreground,
            "--dd-interaction-hover": foreground,
            "--dd-interaction-pressed": foreground,
            "--dd-interaction-active": foreground,
            "--dd-interaction-disabled": foreground,
            "--dd-focus-ring": foreground,
            "--dd-control-surface-subtle": foreground,
            "--dd-control-surface": foreground,
            "--dd-status-info": foreground,
            "--dd-status-info-subtle": foreground,
            "--dd-status-success": foreground,
            "--dd-status-success-subtle": foreground,
            "--dd-status-warning": foreground,
            "--dd-status-warning-subtle": foreground,
            "--dd-status-danger": foreground,
            "--dd-status-danger-subtle": foreground,
            "--dd-accent": foreground,
            "--dd-accent-hover": foreground,
            "--dd-accent-pressed": foreground,
            "--dd-accent-subtle": foreground,
            "--dd-accent-text": foreground,
            "--dd-on-accent": foreground,
            "--dd-font-sans": foreground,
            "--dd-font-mono": foreground,
            "--dd-type-heading-size": foreground,
            "--dd-type-heading-line": foreground,
            "--dd-type-heading-weight": foreground,
            "--dd-type-label-size": foreground,
            "--dd-type-label-line": foreground,
            "--dd-type-label-weight": foreground,
            "--dd-type-body-size": foreground,
            "--dd-type-body-line": foreground,
            "--dd-type-body-weight": foreground,
            "--dd-type-caption-size": foreground,
            "--dd-type-caption-line": foreground,
            "--dd-type-caption-weight": foreground,
            "--dd-space-2": foreground,
            "--dd-space-4": foreground,
            "--dd-space-6": foreground,
            "--dd-space-8": foreground,
            "--dd-space-12": foreground,
            "--dd-space-16": foreground,
            "--dd-space-24": foreground,
            "--dd-control-xs": foreground,
            "--dd-control-sm": foreground,
            "--dd-control-md": foreground,
            "--dd-icon-sm": foreground,
            "--dd-icon-md": foreground,
            "--dd-radius-sm": foreground,
            "--dd-radius-md": foreground,
            "--dd-radius-lg": foreground,
            "--dd-radius-full": foreground,
        },
    };
}

function fakePlacement(): Extract<WebviewToDriver, { type: "place" }> {
    return {
        type: "place",
        mode: "ellipse",
        width: 80,
        height: 60,
        marks: [
            { x: 0, y: 0, w: 80, h: 60, color: "#eedeaa" },
            { x: 1, y: 3, w: 30, h: 54, color: "#123456" },
        ],
    };
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
    let resolvePromise: (() => void) | undefined;
    const promise = new Promise<void>((resolve) => {
        resolvePromise = resolve;
    });
    return {
        promise,
        resolve: () => {
            assert.ok(resolvePromise);
            resolvePromise();
        },
    };
}

type CommandType = DriverCommandRequest["type"];

type DriverHarness = {
    lightStyling: ModuleStyling;
    batches: DrawdyElementSchema[][];
    commands: CommandType[];
    replies: unknown[];
    openWebview: () => Promise<void>;
    sendWebviewMessage: (message: WebviewToDriver) => Promise<void>;
    sendThemeChange: (styling: ModuleStyling) => Promise<void>;
    selectImage: (id: string, image: Blob) => void;
    refuseNewBatchesWithoutError: () => void;
    holdNextCommandUntilReleased: (type: CommandType) => {
        issued: Promise<void>;
        release: () => void;
    };
};

async function activateAndOpenBundledDriver(): Promise<DriverHarness> {
    const { outputFiles } = await build({
        entryPoints: ["src/index.ts"],
        bundle: true,
        write: false,
        format: "cjs",
        platform: "browser",
    });
    const module: { exports: Partial<DriverModule> } = { exports: {} };
    new Function("exports", "module", outputFiles[0].text)(
        module.exports,
        module
    );
    const { activate, onEvent } = module.exports;
    assert.ok(typeof activate === "function");
    assert.ok(typeof onEvent === "function");

    const lightStyling = fakeStyling("light");
    const batches: DrawdyElementSchema[][] = [];
    const replies: unknown[] = [];
    const commands: CommandType[] = [];
    const images = new Map<string, Blob>();
    const placedIds = new Set<string>();
    const gates = new Map<CommandType, () => Promise<void>>();
    const rect = { x: 0, y: 0, width: 900, height: 600 };
    let button = "";
    let panel = "";
    let serial = 0;
    let full = false;
    let selectedId = "";
    const generateId = () => "test-" + ++serial;

    function issueCommand<R extends DriverCommandRequest>(
        request: R
    ): Promise<DriverCommandResponseFor<R>>;
    async function issueCommand(
        command: DriverCommandRequest
    ): Promise<DriverCommandResponse> {
        const { type, driverId, requestId } = command;
        const header = { driverId, requestId };
        commands.push(type);
        const hold = gates.get(type);
        if (hold) {
            gates.delete(type);
            await hold();
        }
        switch (type) {
            case "command:dom:create-action-button":
                button = command.req.domElementId;
                return { ...header, type, res: { value: { created: true } } };
            case "command:webview:create": {
                const created = panel === "";
                panel = command.req.webviewDomId;
                assert.equal(command.req.keepStateWhenClosed, true);
                return { ...header, type, res: { value: { created } } };
            }
            case "command:webview:post-message":
                replies.push(command.req.message);
                return { ...header, type, res: { value: { posted: true } } };
            case "command:dom:element-rect":
                return {
                    ...header,
                    type,
                    res: { error: { type: "not-found" } },
                };
            case "command:camera:get-viewport-rect":
                return { ...header, type, res: { value: { rect } } };
            case "command:camera:get-info":
                return {
                    ...header,
                    type,
                    res: { value: { x: 0, y: 0, zoom: 1 } },
                };
            case "command:scene:get-current-selected-drawdy-elements":
                return {
                    ...header,
                    type,
                    res: {
                        value: {
                            drawdyElementIds: selectedId ? [selectedId] : [],
                        },
                    },
                };
            case "command:scene:get-image-source": {
                const blob = images.get(command.req.drawdyElementId);
                const res = blob
                    ? { value: { blob } }
                    : { error: { type: "not-found" as const } };
                return { ...header, type, res };
            }
            case "command:scene:query-rect":
                return {
                    ...header,
                    type,
                    res: { value: { drawdyElements: [] } },
                };
            case "command:scene:add-drawdy-elements":
                batches.push(command.req.elements);
                if (!full)
                    for (const element of command.req.elements)
                        placedIds.add(element.drawdyElementId);
                return { ...header, type, res: { value: undefined } };
            case "command:scene:element-rects": {
                const rects = command.req.drawdyElementIds
                    .filter((id) => images.has(id) || placedIds.has(id))
                    .map((id) => ({ drawdyElementId: id, rect }));
                return { ...header, type, res: { value: { rects } } };
            }
            case "command:webview:hide":
            case "command:scene:clear-selection":
            case "command:camera:fly-to-rect":
                return { ...header, type, res: { value: undefined } };
            case "subscription:dom:element-clicked":
            case "subscription:webview:message":
            case "subscription:dom:theme-changed":
                return {
                    ...header,
                    type,
                    res: { value: { subscriptionId: generateId() } },
                };
            default:
                throw new Error(`unexpected command ${type}`);
        }
    }

    await activate({
        manifest: MANIFEST,
        generateId,
        issueCommand,
        styling: lightStyling,
    });
    assert.ok(button);

    const openWebview = () =>
        onEvent({
            type: "subscription:dom:element-clicked",
            subscriptionId: "action-button",
            body: { domElementId: button, clientX: 0, clientY: 0 },
        });
    await openWebview();
    assert.ok(panel);

    return {
        lightStyling,
        batches,
        replies,
        commands,
        openWebview,
        sendWebviewMessage: (message) =>
            onEvent({
                type: "subscription:webview:message",
                subscriptionId: "webview",
                body: { webviewDomId: panel, message },
            }),
        sendThemeChange: (styling) =>
            onEvent({
                type: "subscription:dom:theme-changed",
                subscriptionId: "theme",
                body: { styling },
            }),
        selectImage: (id, image) => {
            images.set(id, image);
            selectedId = id;
        },
        refuseNewBatchesWithoutError: () => {
            full = true;
        },
        holdNextCommandUntilReleased: (type) => {
            const issued = createDeferred();
            const released = createDeferred();
            gates.set(type, () => {
                issued.resolve();
                return released.promise;
            });
            return { issued: issued.promise, release: released.resolve };
        },
    };
}

test("onEvent sends the initial theme and selection on ready and forwards theme changes after hiding", async () => {
    const driver = await activateAndOpenBundledDriver();
    const image = new Blob(["image"], { type: "image/png" });
    driver.selectImage("selected-image", image);
    const darkStyling = fakeStyling("dark");

    await driver.sendWebviewMessage({ type: "ready" });
    await driver.sendThemeChange(darkStyling);
    await driver.sendWebviewMessage({ type: "close" });
    await driver.sendThemeChange(driver.lightStyling);

    assert.ok(driver.commands.includes("subscription:dom:theme-changed"));
    assert.deepEqual(driver.replies, [
        { type: "theme", styling: driver.lightStyling },
        { type: "source", sourceId: "selected-image", blob: image },
        { type: "theme", styling: darkStyling },
        { type: "reset" },
        { type: "theme", styling: driver.lightStyling },
    ] satisfies DriverToWebview[]);
    assert.deepEqual(driver.commands.slice(-3), [
        "command:webview:post-message",
        "command:webview:hide",
        "command:webview:post-message",
    ]);
});

test("onEvent inserts a concurrent placement once, clears selection and reports a later refused batch without retrying", async () => {
    const driver = await activateAndOpenBundledDriver();
    const payload = fakePlacement();

    await Promise.all([
        driver.sendWebviewMessage(payload),
        driver.sendWebviewMessage(payload),
    ]);
    driver.refuseNewBatchesWithoutError();
    await driver.sendWebviewMessage(payload);

    assert.deepEqual(
        driver.batches.map((batch) => batch.length),
        [2, 2]
    );
    assert.deepEqual(
        driver.commands.filter(
            (type) =>
                type === "command:scene:clear-selection" ||
                type === "command:scene:set-selection"
        ),
        ["command:scene:clear-selection"]
    );
    assert.deepEqual(driver.replies, [
        { type: "placed", count: 2 },
        {
            type: "error",
            message:
                "This mosaic would exceed the board’s 10,000-element limit. Lower the detail or make room on the board.",
        },
    ] satisfies DriverToWebview[]);
});

test("onEvent resets the panel before hiding when a placement is looking for space and adds nothing", async () => {
    const driver = await activateAndOpenBundledDriver();
    const lookup = driver.holdNextCommandUntilReleased(
        "command:scene:query-rect"
    );

    const placement = driver.sendWebviewMessage(fakePlacement());
    await lookup.issued;
    await driver.sendWebviewMessage({ type: "close" });
    lookup.release();
    await placement;

    assert.deepEqual(driver.replies, [
        { type: "reset" },
    ] satisfies DriverToWebview[]);
    assert.deepEqual(driver.commands.slice(-2), [
        "command:webview:post-message",
        "command:webview:hide",
    ]);
    assert.deepEqual(driver.batches, []);
});

test("onEvent drops an implicit image reply when an explicit selection supersedes it", async () => {
    const driver = await activateAndOpenBundledDriver();
    const oldImage = new Blob(["old image"], { type: "image/png" });
    const latest = new Blob(["latest image"], { type: "image/png" });
    driver.selectImage("old-image", oldImage);
    const source = driver.holdNextCommandUntilReleased(
        "command:scene:get-image-source"
    );

    const autoSelection = driver.sendWebviewMessage({ type: "ready" });
    await source.issued;
    driver.selectImage("latest-image", latest);
    await driver.sendWebviewMessage({ type: "selection" });
    source.release();
    await autoSelection;

    assert.deepEqual(driver.replies, [
        { type: "theme", styling: driver.lightStyling },
        { type: "source", sourceId: "latest-image", blob: latest },
    ] satisfies DriverToWebview[]);
});

test("onEvent keeps a committed placement when the panel reopens, reports busy and skips the stale reply and camera change", async () => {
    const driver = await activateAndOpenBundledDriver();
    await driver.sendWebviewMessage({ type: "ready" });
    driver.replies.length = 0;
    const verify = driver.holdNextCommandUntilReleased(
        "command:scene:element-rects"
    );

    const placement = driver.sendWebviewMessage(fakePlacement());
    await verify.issued;
    await driver.openWebview();
    await driver.sendWebviewMessage(fakePlacement());
    verify.release();
    await placement;

    assert.deepEqual(
        driver.batches.map((batch) => batch.length),
        [2]
    );
    assert.deepEqual(driver.replies, [
        { type: "reset" },
        {
            type: "error",
            message: "The previous placement is still finishing. Try again.",
        },
    ] satisfies DriverToWebview[]);
    assert.deepEqual(
        driver.commands.filter(
            (type) =>
                type === "command:scene:clear-selection" ||
                type === "command:camera:fly-to-rect"
        ),
        []
    );
});
