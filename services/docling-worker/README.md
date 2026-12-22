# docling-worker

DocLens stage 2 (FastAPI + Docling parse/OCR, CPU-only). Tests: `pytest` (Docling is never imported by them).

## Dependencies are locked (#853)

`uv.lock` is committed and is the **exact** reviewed Python graph. The image (`Dockerfile`) copies
`pyproject.toml` + `uv.lock` and runs `uv sync --frozen --no-dev --extra docling`, then `uv pip check`
(the build fails on an incompatible graph). uv verifies the hashes recorded in the lock. torch/torchvision
come from the PyTorch CPU index (`[tool.uv.sources]`), so no CUDA wheels. The lock targets Linux
(x86_64, aarch64) only. The base image and uv are pinned by digest.

`bun run arch:docling-lock` (part of `arch:fitness`) runs `uv lock --check` and fails when `uv.lock` is stale vs
`pyproject.toml`.

Security floors (pillow >= 13, certifi, filelock, setuptools, wheel, jaraco.context) are ordinary dependencies in
`pyproject.toml`, so the lock records them. The `docling` extra also requires transformers >= 5.25.0 for
CVE-2026-145808.
pillow 12.x has fixable HIGH/CRITICAL CVEs. Older docling releases capped
`pillow<13`; docling >= 2.143 does not. If an upgrade re-caps it, `uv lock` fails; then add
`[tool.uv] override-dependencies = ["pillow>=13.0.0,<14"]` with a comment naming the advisory, and remove it when
upstream lifts the cap.

CI (`ci.yml`, same job as `arch:docling-lock`) runs `uv run --frozen --no-dev --extra test pytest` from the lock. It
omits the `docling` extra (multi-GB torch): the tests inject the converter and never import Docling. The full graph is
built and `uv pip check`ed by the image build in `pr-image-gate`.

## Updating (cadence: monthly, and on any Trivy finding in the release or `pr-image-gate` scan)

```sh
cd services/docling-worker
uv lock --upgrade            # or --upgrade-package <name> for a targeted security bump
git diff uv.lock             # review the changed versions
docker build --target build -t dw-test .    # runs uv pip check; the build stage keeps uv
docker run --rm -v "$PWD/app:/srv/app:ro" -v "$PWD/tests:/srv/tests:ro" \
  -v "$PWD/pyproject.toml:/srv/pyproject.toml:ro" -v "$PWD/uv.lock:/srv/uv.lock:ro" dw-test sh -c \
  'uv sync --frozen --no-install-project --extra docling --extra test && python -m pytest -q'
```

Commit `pyproject.toml` and `uv.lock` together. Refresh the Wolfi base digest in the same pass
(`docker pull cgr.dev/chainguard/wolfi-base:latest`, then copy the digest into `WOLFI_BASE` in the `Dockerfile`).

## OCR engines

Tesseract is the primary engine; RapidOCR (PaddleOCR's PP-OCR models on onnxruntime, baked into the image by
`docling-tools models download ... rapidocr`) is the backup. If the primary raises on a document, `/parse` parses the
same document again with the backup (so a corrupt document is parsed twice before its 422); the warning carries the job
and correlation ids and the exception class, never text. The backup loads its own layout models on first use:
measured peak memory is ~1.4 GB with Tesseract alone and ~2.5 GB once the backup has loaded, so production
(`mem_limit: 2g`) sets `DOCLING_OCR_BACKUP=none`; raise the limit before removing that. The RapidOCR model files are pinned by SHA-256
in `rapidocr-models.sha256` (the build fails if upstream changes them) and the unused PyTorch `.pth` checkpoints are
removed from the image. `DOCLING_OCR_ENGINE` picks the primary
and `DOCLING_OCR_BACKUP` the backup (`tesseract`, `rapidocr` or `easyocr`; backup `none` turns the fallback off).
Why Tesseract leads: on the DocLens complex-packet fixture the two scored alike on key phrases and ICD codes (50 vs 49
of 55, 23 vs 24 of 25), but through the whole intake pipeline RapidOCR lost one document date (it ran
"09/17/2026Author:" together) and doubled the stage-5 disagreements (10 to 20), at about twice the CPU time.

## Base image

Wolfi (`cgr.dev/chainguard/wolfi-base`), Chainguard's minimal glibc distro, not Debian: torch, easyocr and opencv
ship glibc-only (manylinux) wheels, so musl/Alpine and distroless-without-Python are out. The runtime stage adds only
`python-3.12` and `tesseract` (+ `eng` and `osd` data); the build stage carries uv. No libGL/glib: the lock has
`opencv-python-headless` only.
