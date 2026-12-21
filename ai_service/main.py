"""
Aarogya-Drishti AI Microservice (FastAPI)
AI Engine with Multi-Module Oral Health Capabilities:
  - MODULE A: Mucosal Lesion Screening (POST /predict) - Configurable classes
  - MODULE B: Dental Multi-Label Screening (POST /predict/dental) - Sigmoid & per-class thresholds
  - Probe: GET /health
"""

from .photo_input import _decode_and_validate_image
from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from .mouth_gate import RETAKE, is_mouth, load_gate
from starlette.concurrency import run_in_threadpool

from .model import model_instance
from .dental_model import dental_model_instance
from .quality import check_image_quality

app = FastAPI(
    title="Aarogya-Drishti Oral Screening AI Engine",
    description="Community-based oral mucosal screening and dental triage AI microservice",
    version="2.0.0",
)

# CORS configuration
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
async def health_check():
    """Service health and engine metadata probe."""
    try:
        await run_in_threadpool(load_gate)
        ready = True
    except Exception:
        ready = False
    return {
        "status": "ok" if ready else "degraded",
        "mouth_gate": {"ready": ready, "version": "clip-v2"},
        "service": "aarogya-drishti-ai-engine",
        "modules": {
            "module_a_mucosal": {
                "loaded": True,
                "model_version": model_instance.model_version,
                "is_placeholder": model_instance.is_placeholder,
                "classes": model_instance.classes,
                "referral_classes": model_instance.referral_classes,
            },
            "module_b_dental": {
                "loaded": True,
                "model_version": dental_model_instance.model_version,
                "is_placeholder": dental_model_instance.is_placeholder,
                "labels": dental_model_instance.labels,
                "thresholds": dental_model_instance.thresholds,
            },
            "module_c_risk": {
                "loaded": True,
                "description": "Rule-based multi-lingual patient risk questionnaire with clinical validation requirements",
            },
        },
        "simulation": True,
        "disclaimer": "This AI model provides screening assistance only, never a confirmed diagnosis. All results require professional clinical assessment.",
    }


async def _verified_image(image: UploadFile):
    photo = await _decode_and_validate_image(image)
    quality = check_image_quality(photo)
    if not quality["ok"]:
        raise HTTPException(422, detail={"code": "IMAGE_QUALITY_REJECTED", "message": quality["reason"]})
    try:
        accepted = await run_in_threadpool(is_mouth, photo)
    except Exception as error:
        raise HTTPException(503, detail="Mouth photo verification unavailable.") from error
    if not accepted:
        raise HTTPException(422, detail={"code": "MOUTH_PHOTO_REQUIRED", "message": RETAKE})
    return photo, quality


@app.post("/validate-mouth")
async def validate_mouth(image: UploadFile = File(...)):
    """Preflight for routes that can also send photos to external providers."""
    await _verified_image(image)
    return {"mouth_verified": True}


@app.post("/predict")
async def predict_oral_lesion(image: UploadFile = File(...)):
    """
    MODULE A: Mucosal Lesion Screening (EfficientNet-B0).
    Evaluates blur/dark/size quality, then infers across configurable classes.
    """
    pil_image, quality_result = await _verified_image(image)
    prediction = model_instance.predict(pil_image)

    return {
        "label": prediction["label"],
        "confidence": prediction["confidence"],
        "probabilities": prediction["probabilities"],
        "refer_to_specialist": prediction["refer_to_specialist"],
        "model_version": prediction["model_version"],
        "mouth_verified": True,
        "is_placeholder": prediction["is_placeholder"],
        "classes": prediction["classes"],
        "image_quality": {
            "ok": True,
            "reason": None,
            "blur_score": quality_result["blur_score"],
            "brightness": quality_result["brightness"],
        },
        "disclaimer": "This AI result is a screening aid, not a diagnosis. Please consult a doctor.",
    }


@app.post("/predict/dental")
async def predict_dental_findings(image: UploadFile = File(...)):
    """
    MODULE B: Dental Examination (Multi-label EfficientNet-B0 with Sigmoid).
    Labels: caries, gingivitis, calculus, plaque_soft_deposit, discoloration.
    Per-class thresholds applied from thresholds.json.
    """
    pil_image, quality_result = await _verified_image(image)
    prediction = dental_model_instance.predict(pil_image)

    return {
        "findings": prediction["findings"],
        "see_dentist_recommended": prediction["see_dentist_recommended"],
        "model_version": prediction["model_version"],
        "mouth_verified": True,
        "is_placeholder": prediction["is_placeholder"],
        "image_quality": {
            "ok": True,
            "reason": None,
            "blur_score": quality_result["blur_score"],
            "brightness": quality_result["brightness"],
        },
        "disclaimer": "This AI result is a screening aid, not a diagnosis. Please consult a dentist.",
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("ai_service.main:app", host="0.0.0.0", port=8000, reload=True)
