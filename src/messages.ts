import type { Mark, Mode } from "./fit";

export type WebviewToDriver =
    | { type: "ready" }
    | { type: "selection" }
    | { type: "close" }
    | {
          type: "place";
          marks: Mark[];
          mode: Mode;
          width: number;
          height: number;
          sourceId?: string;
      };

export type DriverToWebview =
    | { type: "source"; blob: Blob; sourceId: string }
    | { type: "error"; message: string }
    | { type: "placed"; count: number };
