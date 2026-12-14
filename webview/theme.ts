import type { ModuleStyling } from "@drawdy/driver-protocol";

type PanelStyling = {
    theme: ModuleStyling["theme"];
    tokens: Record<string, string>;
    legacy: Record<string, string>;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== "object") return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function isStringRecord(value: unknown): value is Record<string, string> {
    return (
        isRecord(value) &&
        Object.values(value).every((x) => typeof x === "string")
    );
}

export function parsePanelStyling(value: unknown): PanelStyling | null {
    if (!isRecord(value)) return null;
    const { theme, tokens, ...legacy } = value;
    if (theme !== "light" && theme !== "dark") return null;
    if (tokens !== undefined && !isStringRecord(tokens)) return null;
    if (!isStringRecord(legacy)) return null;
    const styling = {
        theme,
        tokens: tokens ?? {},
        legacy,
    } satisfies PanelStyling;
    return styling;
}

let appliedVariables = new Set<string>();

export function applyTheme({ theme, tokens, legacy }: PanelStyling): void {
    const root = document.documentElement;
    const variables = new Map<string, string>();
    for (const [key, value] of Object.entries(legacy)) {
        const kebabKey = key.replace(
            /[A-Z]/g,
            (letter) => `-${letter.toLowerCase()}`
        );
        variables.set(`--drawdy-${kebabKey}`, value);
    }
    for (const [name, value] of Object.entries(tokens)) {
        if (name.startsWith("--dd-")) variables.set(name, value);
    }
    for (const name of appliedVariables) {
        if (!variables.has(name)) root.style.removeProperty(name);
    }
    for (const [name, value] of variables) root.style.setProperty(name, value);
    appliedVariables = new Set(variables.keys());
    root.dataset.theme = theme;
}
