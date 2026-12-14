import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = new URL("..", import.meta.url).pathname;
const read = (path: string) => readFileSync(join(ROOT, path));
const manifest = JSON.parse(read("manifest.json").toString("utf8"));
const LIMITS = {
    id: 100,
    name: 100,
    description: 500,
    icon: 256 * 1024,
    readme: 200 * 1024,
    changelog: 200 * 1024,
};
const IMPORTABLE = ["@drawdy/driver-protocol"];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

test("keeps the manifest within Drawdy submission limits", () => {
    assert.match(
        manifest.driverId,
        /^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/
    );
    assert.ok(manifest.driverId.length <= LIMITS.id);
    assert.ok(
        manifest.driverName.length >= 1 &&
            manifest.driverName.length <= LIMITS.name
    );
    assert.match(
        manifest.driverVersion,
        /^\d+\.\d+\.\d+$/,
        "driverVersion is not plain semver"
    );
    assert.ok(
        manifest.description.length <= LIMITS.description,
        `the description is ${manifest.description.length} characters; Drawdy takes ${LIMITS.description}`
    );
    assert.match(
        manifest.icon,
        /^(?!\/)(?!.*(^|\/)\.\.(\/|$))[A-Za-z0-9._/-]+\.(png|webp|svg)$/i
    );
    assert.ok(manifest.icon.length <= 200);
    assert.ok(manifest.main.length <= 100);
    assert.deepEqual(manifest.permissions, ["dom", "scene"]);
    assert.equal(
        manifest.driverVersion,
        JSON.parse(read("package.json").toString()).version
    );
    assert.match(manifest.main, /^[A-Za-z0-9._-]+\.js$/);
});

test("keeps listing files within limits and documents the current version", () => {
    const icon = read(manifest.icon);
    assert.ok(
        icon.length <= LIMITS.icon,
        `the icon is ${icon.length} bytes; Drawdy takes ${LIMITS.icon}`
    );
    if (manifest.icon.endsWith(".png"))
        assert.deepEqual(
            [...icon.subarray(0, 8)],
            PNG_SIGNATURE,
            "the icon is not a PNG"
        );
    assert.ok(
        read("README.md").length <= LIMITS.readme,
        "README.md is over Drawdy's listing limit"
    );
    const changelog = read("CHANGELOG.md");
    assert.ok(
        changelog.length <= LIMITS.changelog,
        "CHANGELOG.md is over Drawdy's listing limit"
    );
    assert.match(
        changelog.toString("utf8"),
        new RegExp(
            `^## ${manifest.driverVersion.replaceAll(".", "\\.")}$`,
            "m"
        ),
        `CHANGELOG.md has no section for ${manifest.driverVersion}`
    );
});

test("restricts driver imports to packages available in the marketplace build", () => {
    assert.ok(
        existsSync(join(ROOT, "src", "index.ts")),
        "src/index.ts is missing"
    );
    const sources = (dir: string): string[] =>
        readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
            e.isDirectory()
                ? sources(join(dir, e.name))
                : /\.(ts|js)$/.test(e.name)
                  ? [join(dir, e.name)]
                  : []
        );
    for (const file of sources("src")) {
        const code = read(file).toString("utf8");
        for (const [, specifier] of code.matchAll(
            /(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g
        )) {
            if (specifier.startsWith(".")) continue;
            assert.ok(
                IMPORTABLE.includes(specifier),
                `${file} imports ${specifier}, which Drawdy's build cannot resolve`
            );
        }
    }
});
