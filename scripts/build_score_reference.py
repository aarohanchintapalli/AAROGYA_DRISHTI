"""Build aggregate score benchmarks locally. Never index patient records or label from filenames."""
import hashlib
import json
import statistics
import sys
from pathlib import Path

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "ai_service/mod_data"
TARGET = ROOT / "client/src/services/scoreReference.json"
GROUPS = dict(normal="typical", benign_inflammatory="irritation",
              opmd="patch_to_monitor", suspected_malignant="high_concern")


def photos(folder):
    for path in sorted(folder.rglob("*")):
        if path.suffix.lower() not in {".jpg", ".jpeg", ".png"}:
            continue
        with Image.open(path) as raw:
            photo = ImageOps.exif_transpose(raw).convert("RGB")
        yield (photo.size, hashlib.sha256(photo.tobytes()).digest()), photo


def build():
    sys.path.insert(0, str(ROOT))
    import torch
    torch.set_num_threads(3)
    from ai_service.quality import check_image_quality
    from ai_service.mouth_gate import is_mouth
    from ai_service.model import model_instance as lining
    from ai_service.dental_model import dental_model_instance as dental

    if lining.is_placeholder or dental.is_placeholder:
        raise ValueError("Both trained models are required")
    if set(lining.classes) != set(GROUPS) or set(dental.labels) != {"caries", "gingivitis"}:
        raise ValueError("Update the score dictionary for the new model classes first")
    seen = {key for split in ("Testing", "Validation") for key, _ in photos(DATA / split)}
    scores = {key: [] for key in [*GROUPS.values(), *dental.labels]}
    for key, photo in photos(DATA / "Training"):
        if key in seen:
            continue
        seen.add(key)
        if not check_image_quality(photo)["ok"] or not is_mouth(photo):
            continue
        for label, score in lining.predict(photo)["probabilities"].items():
            scores[GROUPS[label]].append(score)
        for item in dental.predict(photo)["findings"]:
            scores[item["label"]].append(item["probability"])
    count = len(scores["typical"])
    if count < 5 or any(len(values) != count for values in scores.values()):
        raise ValueError("Insufficient complete score sets")
    data = dict(count=count, reviewThreshold=lining.confidence_threshold,
                liningVersion=lining.model_version, dentalVersion=dental.model_version,
                medians={key: round(statistics.median(values), 5) for key, values in scores.items()})
    TARGET.write_text(json.dumps(data, indent=2, allow_nan=False) + "\n", encoding="utf8")
    print(f"Built six reference medians from {count} distinct training photos.")


if __name__ == "__main__":
    build()
