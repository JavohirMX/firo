# Known-broken CI gates

## Bundle Size check @firo/editor

**Status: red on every pull request since at least 13 November 2026, and it measures nothing.**

The workflow (`.github/workflows/size-limit.yml`) runs `build:esm` in `packages/editor` and then
`size-limit` against `packages/editor/.size-limit.json`. Two things are wrong with that pairing.

### 1. The configured artifact is not produced

`.size-limit.json` measures `dist/excalidraw.production.min.js`. Nothing in this repo produces that
file: there is no reference to the name in any script, build file or package manifest. `build:esm`
runs `scripts/buildPackage.js`, which emits:

| artifact | size (bytes, uncompressed) |
| --- | --- |
| `dist/prod/index.js` | 901,269 |
| `dist/prod/chunk-Z5NKEFVG.js` (vendor) | 1,824,966 |
| `dist/prod/chunk-GGZFQZSO.js` | 190,021 |
| `dist/prod/locales/` | directory |

The path is a leftover from the upstream Excalidraw build this fork replaced.

### 2. Repointing it does not make it measure

Pointing the config at the real artifacts still fails, because size-limit bundles its input with
webpack and the editor's production build **externalises the workspace packages**:

```
ERROR in ./dist/prod/chunk-GGZFQZSO.js 1:180-247
Module not found: Error: Can't resolve '@firo/common' in '.../dist/prod'
  ... '@firo/element', '@firo/math', 'roughjs/bin/rough'
```

`ignore: ["@firo/*"]` on the entry does not help: the failure comes from the chunk glob, which
imports them directly. So the tool never reaches a number, and the action reports its failure as
"Size limit has been exceeded".

### What a working gate would take

One of:

- a build target that emits a self-contained artifact (the workspace packages inlined) for the size
  step to measure, or
- `ignore` entries that cover every artifact in the config, including the chunk glob, and a limit
  converted to the same measure the tool reports (brotli), set from a measured baseline.

Neither is done. Until one is, treat a red "Bundle Size check" as this note, not as a regression.
