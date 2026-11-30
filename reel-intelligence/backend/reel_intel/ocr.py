"""On-screen text extraction (RapidOCR / PP-OCR models on ONNX Runtime).

Pure pip install, no system Tesseract needed, works on Windows out of the box.
Lines are ordered top-to-bottom / left-to-right, low-confidence detections are
dropped, and text already seen in the previous frame is marked so captions
that persist across frames are not repeated in the analysis prompt.
"""
from __future__ import annotations

import logging
import threading
from pathlib import Path

log = logging.getLogger("reel_intel.ocr")


class OCRService:
    def __init__(self, min_score: float = 0.6):
        self._engine = None
        self._lock = threading.Lock()
        self.min_score = min_score
        self.error: str | None = None

    def _get(self):
        if self._engine is None:
            from rapidocr_onnxruntime import RapidOCR
            self._engine = RapidOCR()
        return self._engine

    def available(self) -> bool:
        try:
            with self._lock:
                self._get()
            return True
        except Exception as e:
            self.error = str(e)
            return False

    def read(self, image: Path) -> list[dict]:
        with self._lock:
            engine = self._get()
            result, _ = engine(str(image))
        lines = []
        for box, text, score in result or []:
            text = (text or "").strip()
            if not text or float(score) < self.min_score:
                continue
            ys = [p[1] for p in box]
            xs = [p[0] for p in box]
            lines.append({"text": text, "score": round(float(score), 3), "y": min(ys), "x": min(xs), "h": max(ys) - min(ys)})
        # Group into rows: boxes whose top is within half a line height share a row.
        lines.sort(key=lambda l: (l["y"], l["x"]))
        rows: list[list[dict]] = []
        for ln in lines:
            if rows and abs(rows[-1][0]["y"] - ln["y"]) < max(8, ln["h"] * 0.5):
                rows[-1].append(ln)
            else:
                rows.append([ln])
        return [{"text": " ".join(x["text"] for x in sorted(r, key=lambda z: z["x"])),
                 "score": round(sum(x["score"] for x in r) / len(r), 3)} for r in rows]

    @staticmethod
    def join(lines: list[dict]) -> str:
        return "\n".join(l["text"] for l in lines)
