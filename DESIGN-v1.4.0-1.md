# DESIGN v1.4.0-1 — doc_roots ergonomics: file-root sibling discovery + exclude list (issue #26, enhancement on v1.4.0)

Label: **Patch** (index.js scan + start schema + status/guidance; no new files on disk, no panel change).
Delivered as the first increment on top of the v1.4.0 branch (PR #25) — the v1.4.x cascade (#18–#23) is NOT shifted; the release ships notes + this together.

## Context

v1.3.4 discovers new/changed files **under** `doc_roots` (mtime/size manifest + lease watcher). Real usage (a workflow started with `doc_roots: ["… Risposta alla RFP v.2.0_Capgemini_Update 1.pdf"]`, a single PDF) exposed two gaps:

1. A `doc_roots` entry that is a **file** puts only that file in the manifest — a new document landing in the same folder is invisible.
2. A `doc_roots` entry of `["."]` scans **everything** (only `.`-dirs and `node_modules` are skipped) — no way to exclude a folder like `non_usare/`.

## Decision

**Sibling scan (file roots).** `scanRootFiles` keeps its recursive walk for directory roots. When a root is a **file**, the manifest records the file itself **plus a one-level, non-recursive scan of its parent directory** (plain files only; dotfiles and `node_modules` skipped; shared `SCAN_FILE_CAP`; deduped against the recorded root). Subdirectories of the parent are NOT scanned — the root is the file, not the tree. `leaseArm` already falls back to watching the workspace root when no directory root exists, so fs events for siblings trigger the debounced reconcile; headless `status`/`leaseApi.reconcile` re-scan through the same choke point.

**Exclude list.** `start` gains `exclude: [string]` (optional) → `normalizeExclude` (posix, strips `./` and trailing `/`, drops empty/`.`/`..` segments) → persisted as `state.exclude`. Matching is **normalized relative-path prefix**: a scanned path is excluded when `rel === e` (exact file) or `rel.startsWith(e + '/')` (directory subtree). Applied in `scanRootFiles` (directory recursion **prunes** excluded dirs before descending; the file-root sibling scan filters per candidate). `snapshotDocRoots(cwd, docRoots, exclude)` is the single choke point — the start baseline, the live status diff (`discoverDocs`), the ingest snapshot refresh and the lease reconcile all honor it. `migrateState` fills `exclude: []` (additive, version stays 3 — the v3.1/v1.4.0 precedent). `statusPayload` exposes `exclude`; `guidanceFor` adds an `EXCLUDE active` line at the reading stage; `objective.md` records the list.

**Immutability.** `exclude` is fixed at `start` — no mid-workflow editing (YAGNI; a reset restarts the workflow anyway).

## Rejected

- **Glob / .gitignore syntax** — prefix matching covers the real need; pattern engines add parser surface and surprise (issue #23 territory).
- **Recursive sibling scan** — a file root means "this document", not "this tree"; recursion would duplicate the directory-root mode.
- **`add_root` at runtime** — extending `doc_roots` mid-workflow is a separate concern (future issue if demanded).
- **Panel UI for exclude** — status payload exposes it; the panel renders state.json fields generically enough; no composer needed for a start-time setting.
- **Referenced-but-missing detection** (documents cited by the corpus) — different axis, grilling concluded out of scope.

## Tests

e2e §24 (RX1–RX9, `ws-roots`…`ws-roots5` fixtures): schema exposes `start.exclude` · file-root start normalizes `./non_usare/` → `["non_usare"]`, snapshot = exactly the root file, guidance names the exclude · sibling `docs/b.md` discovered, excluded `non_usare/x.md` never surfaces · ingest acknowledges the sibling and keeps the excluded file out of the snapshot · `leaseApi.reconcile` on a file-root state surfaces a sibling · `doc_roots: ["."]` + `exclude: ["non_usare"]`: root-level `top2.md` discovered, excluded subtree pruned · exact-file exclude hides `secret.md` · migration fills the `exclude` shell (version stays 3) · string `exclude` rejected with a clear error.

Suite: 169 checks (v1.4.0 §23 NT1–NT18 + this §24), Node 20/22/24.
