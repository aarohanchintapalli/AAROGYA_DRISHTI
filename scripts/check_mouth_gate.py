"""Compare the original and updated mouth-photo checks on distinct oral images.
Run with the AI environment from the repository root. No network requests.
"""
import hashlib
from collections import Counter
from pathlib import Path
import sys

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from ai_service.mouth_gate import load_gate, image_vector
from ai_service.quality import check_image_quality


def compare():
    model, prompts, cfg = load_gate()
    data = ROOT / "ai_service/mod_data"
    seen = set()
    tie = cfg["tieBreak"]
    for split in ("Training", "Testing", "Validation"):
        counts = Counter()
        for path in sorted((data / split).glob("*/*.jpg")):
            digest = hashlib.sha256(path.read_bytes()).digest()
            if digest in seen:
                counts["excluded"] += 1
                continue
            seen.add(digest)
            counts["distinct"] += 1
            if split == "Training":
                continue
            with Image.open(path) as source:
                image = ImageOps.exif_transpose(source).convert("RGB")
            if not check_image_quality(image)["ok"]:
                counts["quality_rejected"] += 1
                continue
            vec = image_vector(image, model, cfg)
            if vec is None:
                counts["invalid"] += 1
                continue
            scores = prompts @ vec
            limit = cfg["positiveCount"]
            best, other = float(scores[:limit].max()), float(scores[limit:].max())
            before = best >= cfg["minScore"] and best-other >= cfg["minMargin"]
            close = best >= tie["minScore"] and best-other >= tie["minMargin"] and vec @ tie["centroid"] >= tie["minSimilarity"]
            counts["original_accepted"] += int(before)
            counts["updated_accepted"] += int(before or close)
            counts["mouth_rejected"] += int(not (before or close))
        print(split, dict(counts))


if __name__ == "__main__":
    compare()
