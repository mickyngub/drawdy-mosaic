import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { build } from "esbuild";
import type { DrawdyElementSchema } from "@drawdy/driver-protocol";
import type { DriverToWebview, WebviewToDriver } from "../src/messages";

test("the bundled driver inserts once and reports a refused batch without retrying", async () => {
    const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
    const { outputFiles } = await build({
        entryPoints: ["src/index.ts"],
        bundle: true,
        write: false,
        format: "cjs",
        platform: "browser",
    });
    const module = { exports: {} as typeof import("../src/index") };
    new Function("exports", "module", outputFiles[0].text)(
        module.exports,
        module
    );
    const driver = module.exports;
    const batches: DrawdyElementSchema[][] = [];
    const replies: DriverToWebview[] = [];
    let button = "",
        panel = "",
        serial = 0;
    let full = false;
    const image = new Blob(["image"], { type: "image/png" });
    const rect = { x: 0, y: 0, width: 900, height: 600 };
    const generateId = () => "test-" + ++serial;
    const issueCommand = async ({
        type,
        req,
    }: {
        type: string;
        req: Record<string, any>;
    }) => {
        let value: unknown;
        switch (type) {
            case "command:dom:create-action-button":
                button = req.domElementId;
                break;
            case "command:webview:create":
                panel = req.webviewDomId;
                value = { created: true };
                break;
            case "command:webview:post-message":
                replies.push(req.message);
                value = { delivered: true };
                break;
            case "command:camera:get-viewport-rect":
                value = { rect };
                break;
            case "command:scene:get-current-selected-drawdy-elements":
                value = { drawdyElementIds: ["selected-image"] };
                break;
            case "command:scene:get-image-source":
                assert.equal(req.drawdyElementId, "selected-image");
                value = { blob: image };
                break;
            case "command:scene:query-rect":
                value = { drawdyElements: [] };
                break;
            case "command:scene:add-drawdy-elements":
                batches.push(req.elements);
                break;
            case "command:scene:element-rects":
                value = {
                    rects: full
                        ? []
                        : req.drawdyElementIds.map(
                              (drawdyElementId: string) => ({
                                  drawdyElementId,
                                  rect,
                              })
                          ),
                };
                break;
            default:
                if (type.startsWith("subscription:"))
                    value = { subscriptionId: generateId() };
        }
        return { type, res: { value } };
    };
    await driver.activate({
        manifest,
        generateId,
        issueCommand,
        styling: {},
    } as unknown as Parameters<typeof driver.activate>[0]);
    const emit = (type: string, body: unknown) =>
        driver.onEvent({ type, body } as Parameters<typeof driver.onEvent>[0]);
    assert.ok(button);
    await emit("subscription:dom:element-clicked", { domElementId: button });
    assert.ok(panel);
    const send = (message: WebviewToDriver) =>
        emit("subscription:webview:message", { webviewDomId: panel, message });
    await send({ type: "ready" });
    assert.deepEqual(replies.at(-1), {
        type: "source",
        sourceId: "selected-image",
        blob: image,
    });
    const payload: WebviewToDriver = {
        type: "place",
        mode: "ellipse",
        width: 80,
        height: 60,
        marks: [
            { x: 0, y: 0, w: 80, h: 60, color: "#eedeaa" },
            { x: 1, y: 3, w: 30, h: 54, color: "#123456" },
        ],
    };
    await Promise.all([send(payload), send(payload)]);
    assert.equal(batches.length, 1);
    assert.equal(batches[0].length, 2);
    assert.deepEqual(replies.at(-1), { type: "placed", count: 2 });
    full = true;
    await send(payload);
    assert.equal(batches.length, 2);
    assert.equal(replies.at(-1)?.type, "error");
});
