"""Cache the same frozen visual features used by the local upload path."""
import base64
import hashlib
import io
import json
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps
from scipy.fft import dctn

from fetch_oral_patterns import CACHE, ROOT

sys.path.insert(0, str(ROOT))
from ai_service.mouth_gate import accepts_vector, image_vector, load_gate
from ai_service.quality import check_image_quality


def fingerprints(photo):
    img = photo.convert("L").resize((32, 32), Image.Resampling.LANCZOS)
    for gray in [img, ImageOps.mirror(img)]:
        freq = dctn(np.asarray(gray, dtype=float))[:8, :8]
        yield int.from_bytes(np.packbits(freq > np.median(freq)).tobytes(), "big")


def extract(path, gate):
    if path.suffix == ".json":
        record = json.loads(path.read_bytes())
        labels = sorted(set(shape["label"] for shape in record["shapes"]))
        source = io.BytesIO(base64.b64decode(record["imageData"]))
    else:
        labels, source = None, path
    with Image.open(source) as im:
        photo = ImageOps.exif_transpose(im).convert("RGB")
    digest = hashlib.sha256(photo.tobytes()).hexdigest()
    row = dict(labels=labels, digest=digest, phash=list(fingerprints(photo)))
    if labels is None:
        return row  # original project photos are exclusion references only
    if not check_image_quality(photo)["ok"]:
        return dict(row, skipped="quality")
    model, prompts, config = gate
    vector = image_vector(photo, model, config)
    if not accepts_vector(vector, prompts, config):
        return dict(row, skipped="mouth")
    return dict(row, vector=vector.tolist())


if __name__ == "__main__":
    gate = load_gate()
    cache = CACHE / "features-v2.jsonl"
    done = {json.loads(line)["file"] for line in cache.read_bytes().splitlines()} if cache.exists() else set()
    original = sorted((ROOT / "ai_service/mod_data").rglob("*.jpg"))
    with cache.open("a", encoding="utf8") as out:
        while True:
            incoming = sorted((CACHE / "annotations").glob("*.json"))
            for path in original + incoming:
                name = path.relative_to(ROOT).as_posix()
                if name in done:
                    continue
                row = extract(path, gate)
                out.write(json.dumps(dict(row, file=name)) + "\n")
                done.add(name)
                if len(done) % 100 == 0:
                    out.flush()
                    print(len(done), "processed", flush=True)
            out.flush()
            if len(incoming) == 1645 or "--follow" not in sys.argv:
                break
            time.sleep(4)
