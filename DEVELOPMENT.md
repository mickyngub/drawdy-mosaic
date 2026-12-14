# Developing Mosaic

Use Node 24 and the pnpm version pinned in package.json.

1. Run `pnpm install --frozen-lockfile` and `pnpm dev`.
2. Open a local Drawdy board and press Cmd/Ctrl+K.
3. Choose **Add extension dev server** and connect to `localhost:5190`.
4. Select a board image and open Mosaic. Try all six styles, stop a replay and place the result. One undo removes the group.

## How conversion works

The panel works on a 384-pixel grid along the long side and composites transparency onto white. The shape budget includes any background. Facets uses filled Drawdy lines with coincident bends to form straight triangle edges. Blocks slightly overlaps interior edges to cover gaps on renderers with rounded corners.

## Preparing a release

Keep the package version, manifest driverVersion and newest CHANGELOG heading in sync. Run `pnpm build`, stage the generated panel alongside your edits, then run `pnpm run preflight` before committing. It rebuilds the panel, typechecks the project, runs tests checks formatting and fails if rebuilding changes the staged panel. Commit the generated `src/webview-html.ts` with the panel changes. Drawdy builds from `src/index.ts` without running the local panel build.

The local archive is `dist/mickyngub-mosaic.drawdyx`. The [Drawdy Driver Protocol](https://ddp.drawdy.io/) describes the commands used by the extension. The marketplace reads the README from the submitted commit. Its demo and documentation links target the public main branch of `mickyngub/drawdy-mosaic`.
