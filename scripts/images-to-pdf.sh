#!/usr/bin/env bash
# OCR payslip screenshots into searchable PDFs (invisible text layer + word boxes),
# which is what parse_payslip needs. A plain image->PDF would have no text at all.
#
# Usage: scripts/images-to-pdf.sh OUT_DIR IMAGE...
# Needs: tesseract (with the `dan` model; set TESSDATA_PREFIX if it is elsewhere), imagemagick.
#
# The Intega font is fixed-width: 6 pt per character in the original PDFs. The parser's
# thresholds (column tolerance, minus width, ...) are in points, so each image is given a
# DPI that makes "perioden" (8 chars, from the letterhead line) 8 * 6 pt = 48 pt wide.
set -euo pipefail
out=$1; shift
mkdir -p "$out"
scale=2
for img in "$@"; do
  base=$(basename "${img%.*}")
  tmp=$(mktemp -d)
  magick "$img" -colorspace Gray -resize "${scale}00%" -normalize "$tmp/in.png"
  # pass 1: find the pixel width of the word "perioden" to calibrate the DPI
  tesseract "$tmp/in.png" "$tmp/p1" -l dan --psm 4 --dpi 300 tsv >/dev/null 2>&1
  width=$(awk -F'\t' '$12 == "perioden" {print $9; exit}' "$tmp/p1.tsv")
  : "${width:?could not find 'perioden' in $img}"
  dpi=$(awk -v w="$width" 'BEGIN { printf "%d", w / 48 * 72 + 0.5 }')
  echo "$img: perioden=${width}px -> dpi=$dpi"
  tesseract "$tmp/in.png" "$out/$base" -l dan --psm 4 --dpi "$dpi" pdf >/dev/null 2>&1
  rm -rf "$tmp"
done
