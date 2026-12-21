"""Prepare the shared offline CLIP assets. Runtime inference needs no network or tokenizer.
Run from the project root after installing ai_service requirements and tokenizers==0.21.4.
"""
import hashlib
import json
import shutil
import tempfile
import sys
import urllib.request
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / "client/public/models"
BASE = "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523/"
FILES = {
    "onnx/vision_model_quantized.onnx": "583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299",
    "onnx/text_model_quantized.onnx": "73baab855d406190da9faa498cfedf65f15cf309f4cc7385b7b032e6d08e5c3a",
    "tokenizer.json": "f7f3b7af117d467b58374797691a6438d3e6b9e9cef800dfd5dced7f697a90cd",
}


def fit_reference(settings):
    """Fit a single normalized reference using only distinct, clear training images."""
    sys.path.insert(0, str(ROOT))
    from ai_service.mouth_gate import image_vector
    from ai_service.quality import check_image_quality
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    model = ort.InferenceSession(str(TARGET / "mouth-clip-v1.onnx"), opts, providers=["CPUExecutionProvider"])
    prompts = np.asarray(settings["vectors"], dtype=np.float32)
    seen, usable = set(), []
    for path in sorted((ROOT / "ai_service/mod_data/Training").glob("*/*.jpg")):
        digest = hashlib.sha256(path.read_bytes()).digest()
        if digest in seen:
            continue
        seen.add(digest)
        with Image.open(path) as source:
            photo = ImageOps.exif_transpose(source).convert("RGB")
        if not check_image_quality(photo)["ok"]:
            continue
        v = image_vector(photo, model, settings)
        if v is None:
            continue
        scores = prompts @ v
        n = settings["positiveCount"]
        best = scores[:n].max()
        if best >= settings["minScore"] and best - scores[n:].max() >= settings["minMargin"]:
            usable.append(v)
    if not usable:
        raise ValueError("No eligible training examples")
    center = np.mean(usable, axis=0)
    return dict(minScore=0.296, minMargin=-0.004, minSimilarity=0.83, trainingCount=len(usable),
                centroid=[round(float(x), 7) for x in center / np.linalg.norm(center)])


def prepare(folder):
    for key, digest in FILES.items():
        asset = folder / Path(key).name
        if not asset.exists():
            urllib.request.urlretrieve(BASE + key, asset)
        if hashlib.sha256(asset.read_bytes()).hexdigest() != digest:
            raise ValueError(f"Unexpected asset contents for {key}")
    prompts = json.loads((ROOT / "ai_service/config/mouth_prompts.json").read_text())
    tokenizer = Tokenizer.from_file(str(folder / "tokenizer.json"))
    text = ort.InferenceSession(str(folder / "text_model_quantized.onnx"), providers=["CPUExecutionProvider"])
    vectors = []
    for prompt in prompts["pos"] + prompts["neg"]:
        ids = np.asarray([tokenizer.encode(prompt).ids], dtype=np.int64)
        embedding = text.run(["text_embeds"], {"input_ids": ids})[0][0]
        vectors.append([round(float(v), 7) for v in embedding / np.linalg.norm(embedding)])
    settings = dict(positiveCount=len(prompts["pos"]), minScore=0.298, minMargin=0.004,
                    mean=[0.48145466, 0.4578275, 0.40821073], std=[0.26862954, 0.26130258, 0.27577711],
                    vectors=vectors)
    TARGET.mkdir(exist_ok=True, parents=True)
    shutil.copyfile(folder / "vision_model_quantized.onnx", TARGET / "mouth-clip-v1.onnx")
    settings["tieBreak"] = fit_reference(settings)
    (TARGET / "mouth-gate-v2.json").write_text(json.dumps(settings, separators=(",", ":")))


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        prepare(Path(tmp))
