import type { ModuleStyling } from "@drawdy/driver-protocol";

let appliedVariables = new Set<string>();

export function applyTheme({ theme, tokens, ...flat }: ModuleStyling): void {
    const root = document.documentElement;
    const variables = new Map<string, string>();
    for (const [key, value] of Object.entries(flat)) {
        const kebabKey = key.replace(
            /[A-Z]/g,
            (letter) => `-${letter.toLowerCase()}`
        );
        variables.set(`--drawdy-${kebabKey}`, value);
    }
    for (const [name, value] of Object.entries(tokens ?? {})) {
        if (name.startsWith("--dd-")) variables.set(name, value);
    }
    for (const name of appliedVariables) {
        if (!variables.has(name)) root.style.removeProperty(name);
    }
    for (const [name, value] of variables) root.style.setProperty(name, value);
    appliedVariables = new Set(variables.keys());
    root.dataset.theme = theme;
}
