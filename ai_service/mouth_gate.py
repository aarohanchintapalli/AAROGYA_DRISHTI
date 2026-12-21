"""Local CLIP image check. Scores measure similarity to prompts, not medical confidence."""
import json
from functools import lru_cache
from pathlib import Path

import numpy as np
import onnxruntime as ort
from PIL import Image

ASSETS = Path(__file__).resolve().parents[1] / "client/public/models"
RETAKE = "Please take a clear close-up inside the mouth showing teeth, gums, tongue or inner cheek."


@lru_cache(maxsize=1)
def load_gate():
    config = json.loads((ASSETS / "mouth-gate-v2.json").read_text())
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    model = ort.InferenceSession(str(ASSETS / "mouth-clip-v1.onnx"), options,
                                 providers=["CPUExecutionProvider"])
    vectors = np.asarray(config.pop("vectors"), dtype=np.float32)
    if vectors.shape[1] != 512 or not 0 < config["positiveCount"] < len(vectors):
        raise ValueError("Invalid mouth prompt vectors")
    return model, vectors, config


def image_vector(image: Image.Image, model, config):
    # Preserve the whole frame so a small mouth in a portrait cannot dominate a center crop.
    rgb = image.convert("RGB").resize((224, 224), Image.Resampling.BICUBIC)
    pixels = np.asarray(rgb, dtype=np.float32) / 255
    normalized = (pixels - config["mean"]) / config["std"]
    inputs = normalized.transpose(2, 0, 1)[None].astype(np.float32)
    vector = model.run(["image_embeds"], {"pixel_values": inputs})[0][0]
    length = np.linalg.norm(vector)
    if not np.isfinite(length) or length <= 0:
        return None
    return vector / length


def is_mouth(image: Image.Image) -> bool:
    model, prompts, config = load_gate()
    vector = image_vector(image, model, config)
    return accepts_vector(vector, prompts, config)


def accepts_vector(vector, prompts, config):
    if vector is None:
        return False
    scores = prompts @ vector
    split = config["positiveCount"]
    best = float(scores[:split].max())
    other = float(scores[split:].max())
    if best >= config["minScore"] and best - other >= config["minMargin"]:
        return True
    # Only resolve close prompt ties when the frame also resembles the training photos.
    tie = config["tieBreak"]
    return bool(best >= tie["minScore"] and best - other >= tie["minMargin"]
                and vector @ tie["centroid"] >= tie["minSimilarity"])
