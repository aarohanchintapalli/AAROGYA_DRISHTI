"""Shared byte limits and photo decoding for local image endpoints."""
import io
from fastapi import HTTPException, UploadFile, status
from PIL import Image, ImageOps


async def _decode_and_validate_image(image: UploadFile) -> Image.Image:
    """Helper to validate MIME type, file size <= 8MB, and decode to PIL Image."""
    content_type = (image.content_type or "").lower()
    if not (
        content_type in ["image/jpeg", "image/png", "image/jpg", "application/octet-stream"]
        or (image.filename or "").lower().endswith((".jpg", ".jpeg", ".png"))
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid image format. Only JPEG and PNG formats are permitted.",
        )

    try:
        raw_bytes = await image.read(8 * 1024 * 1024 + 1)
        if len(raw_bytes) == 0:
            raise ValueError("Uploaded file is empty.")
        if len(raw_bytes) > 8 * 1024 * 1024:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail="Image exceeds maximum 8 MB limit.",
            )
        pil_image = Image.open(io.BytesIO(raw_bytes))
        if pil_image.format not in ("JPEG", "PNG") or getattr(pil_image, "is_animated", False):
            raise ValueError("Expected a still JPEG or PNG")
        if pil_image.width * pil_image.height > 25_000_000:
            raise ValueError("Image too large")
        pil_image.load()
        return ImageOps.exif_transpose(pil_image).convert("RGB")
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please choose a readable JPEG or PNG photo up to 25 megapixels.",
        )
