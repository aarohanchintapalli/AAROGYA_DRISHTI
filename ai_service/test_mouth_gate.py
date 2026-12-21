"""Run with the prepared local models: python -B -m unittest ai_service.test_mouth_gate"""
import io
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException, UploadFile

from . import main

ROOT = Path(__file__).resolve().parents[1]
LOGO = ROOT / "client/public/assets/nurse/aarogyalogo.png"
MOUTH = ROOT / "ai_service/mod_data/Testing/Gum/_400.jpg"


def upload(content):
    # Use the same filename regardless of content.
    return UploadFile(io.BytesIO(content), filename="mouth.jpg")


class MouthPhotoTests(unittest.IsolatedAsyncioTestCase):
    async def test_logo_never_reaches_predictors(self):
        with patch.object(main.model_instance, "predict") as oral, patch.object(main.dental_model_instance, "predict") as dental:
            for endpoint in (main.validate_mouth, main.predict_oral_lesion, main.predict_dental_findings):
                with self.assertRaises(HTTPException) as error:
                    await endpoint(upload(LOGO.read_bytes()))
                self.assertEqual(error.exception.status_code, 422)
                self.assertEqual(error.exception.detail["code"], "MOUTH_PHOTO_REQUIRED")
            oral.assert_not_called()
            dental.assert_not_called()

    async def test_oral_photo_accepted_by_both(self):
        self.assertTrue((await main.predict_oral_lesion(upload(MOUTH.read_bytes())))["mouth_verified"])
        self.assertTrue((await main.predict_dental_findings(upload(MOUTH.read_bytes())))["mouth_verified"])

    async def test_unavailable_checker_fails_closed(self):
        with patch.object(main, "is_mouth", side_effect=RuntimeError("unavailable")):
            with self.assertRaises(HTTPException) as error:
                await main.predict_oral_lesion(upload(MOUTH.read_bytes()))
            self.assertEqual(error.exception.status_code, 503)

    async def test_corrupt_upload_rejected(self):
        with self.assertRaises(HTTPException) as error:
            await main.validate_mouth(upload(b"not an image"))
        self.assertEqual(error.exception.status_code, 400)
