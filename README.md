# Mosaic for Drawdy

Turn a photo, sketch or illustration into a group of editable shapes. Mosaic works locally in the extension panel. It leaves the original image in place.

1. Select one image on the board and open **Mosaic**, or upload, drop or paste an image into the panel.
2. Choose **Ellipses** for broad overlapping patches, **Dots** for round marks or **Tiles** for straight edges.
3. Set the shape budget. Watch the preview build, stop early if you like the result, or replay it.
4. Choose **Place on board**. Move the group as a whole or ungroup it to edit individual shapes. Undo removes the placement in one step.

## Image and board limits

Mosaic reads the original image, including any parts hidden by a board crop. It fits the image to a 384-pixel working grid on the long side and flattens transparency onto white. Each result starts with a solid background. The remaining shapes gradually refine the areas with the largest color differences. Ellipses and tiles are aligned with the canvas axes.

The budget includes the background. A flat image may need just one shape. Mosaic starts at the maximum of 4,650 shapes. Lower the budget for a simpler result. Each shape counts toward your board limit. Reducing the budget also makes a large board easier to edit.

## Privacy

The extension requests access to the panel and the board. The panel loads Google Sans Flex from jsDelivr. Your images stay local during conversion. Placed shapes follow the board's normal storage and sharing settings.

## Development

Use Node 24 and pnpm. Run `pnpm install --frozen-lockfile`, then `pnpm dev`. On a local Drawdy board, open the command palette with Cmd/Ctrl+K, choose **Add extension dev server**, and connect to `localhost:5190`.

Run `pnpm build` to refresh `src/webview-html.ts`, the standalone preview in `dist/webview-standalone.html` and the extension archive in `dist/mickyngub-mosaic.drawdyx`. Commit the generated module with panel changes because Drawdy builds directly from `src/index.ts`. Run `pnpm typecheck` and `pnpm test` before committing.

[Drawdy Driver Protocol](https://ddp.drawdy.io/)
