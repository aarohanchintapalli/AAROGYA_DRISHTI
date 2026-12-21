"""Noncommercial, loopback-only add-on. Uses no accounts, cloud services or patient storage."""
import json
from functools import lru_cache
from pathlib import Path

import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from starlette.concurrency import run_in_threadpool
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .mouth_gate import RETAKE, accepts_vector, image_vector, load_gate
from .photo_input import _decode_and_validate_image
from .quality import check_image_quality

CACHE = Path(__file__).resolve().parents[1] / ".git/oral-learning"
KEYS = ("calculus", "ulcer", "discoloration")
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"])
app.add_middleware(CORSMiddleware, allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
                   allow_methods=["GET", "POST"], allow_headers=["Content-Type"])


@lru_cache(maxsize=1)
def parameters():
    data = json.loads((CACHE / "patterns.json").read_bytes())
    if data["version"] != "sonata-clip-linear-1" or set(data["heads"]) != set(KEYS):
        raise ValueError("Unsupported model")
    for head in data["heads"].values():
        weights = np.asarray(head["weights"], dtype=np.float64)
        if (weights.shape != (512,) or not np.isfinite(weights).all() or not np.isfinite(head["bias"])
                or not 0 < head["threshold"] < 1 or type(head["enabled"]) is not bool):
            raise ValueError("Invalid trained weights")
        head["weights"] = weights
    return data


def infer(photo):
    quality = check_image_quality(photo)
    if not quality["ok"]:
        raise HTTPException(422, detail={"code": "IMAGE_QUALITY_REJECTED", "message": quality["reason"]})
    model, prompts, config = load_gate()
    vector = image_vector(photo, model, config)
    if not accepts_vector(vector, prompts, config):
        raise HTTPException(422, detail={"code": "MOUTH_PHOTO_REQUIRED", "message": RETAKE})
    data = parameters()
    results = []
    for key in KEYS:
        head = data["heads"][key]
        if not head["enabled"]:
            continue
        logit = float(vector @ head["weights"]) + head["bias"]
        score = float(1 / (1 + np.exp(-logit)))
        results.append(dict(key=key, score=score, cutoff=head["threshold"],
                            flagged=score >= head["threshold"]))
    return dict(version=data["version"], mouth_verified=True, patterns=results, simulation=True)


@app.post("/patterns")
async def predict(image: UploadFile = File(...)):
    photo = await _decode_and_validate_image(image)
    try:
        return await run_in_threadpool(infer, photo)
    except HTTPException:
        raise
    except Exception as err:
        raise HTTPException(503, detail="Local research model unavailable.") from err


@app.get("/metrics")
def metrics():
    data = parameters()
    return dict(version=data["version"], report=json.loads((CACHE / "metrics.json").read_bytes()))

