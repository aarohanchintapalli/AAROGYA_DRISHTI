# Aarogya Drishti for Flutter

This is a local Android demo. Use simulated data only. It has no clinical validation.

Flutter renders the home screen, English/Telugu/Hindi selection and searchable village directory. The camera, gallery, example photos and portal use the shared Android activity from `../android-local` through a restricted platform channel. The photo check runs the bundled ONNX models and local pattern classifiers on the device. Compare with live AI requires a separate upload confirmation. The bundled portal uses the hosted Render simulation API. Speech input requires an explicit microphone permission and a working server transcriber. Continuous listening is disabled.

## Build on this workstation

Run `./build-local.ps1` from PowerShell. The script rebuilds the Android assets first. The artifact is `build/app/outputs/flutter-apk/app-release.apk`. Run `./check-apk.ps1` to verify the signature, logo, directory, model files and runtime libraries. The package is `org.itda.drishtiflutter` and can coexist with `org.itda.drishtilocal`. Both use a local debug signing key and are intended for testing.

For a repeat build after a Flutter-only change, run `./build-local.ps1 -UseExistingAndroidBuild`. The assets depend on the local classifier data in the sibling AAROGYA_DRISHTI checkout. A fresh Git clone alone is insufficient.

## Demo

Choose Try a sample, select a photo, then Run all checks. The fourth tile is a logo that should trigger a retake. To open the directory, go back to the Flutter home and choose Village directory. Try the PIN 531024.

## Live services in 1.3.0

The portal checks https://aarogya-drishti-api.onrender.com/api/v1/health and requires the simulation flag and connected database. It uses the packaged UI and does not need USB forwarding. The browser deployment is https://aarogya-drishti-web.onrender.com. The new secure app origin separates the live session from prior local demo data. You must sign in again.

The photo comparison sends a re-encoded, mouth-checked demo JPEG by multipart POST to https://aarogya-drishti-ai.onrender.com/api/analyze-oral-image after confirmation. Do not upload patient images. The hosted model accepted a logo during testing. Treat results as experimental. The deployed service did not expose the two prediction paths expected by the repository. The direct comparison is separate from authenticated portal screening and does not save a portal record.

Use the local Flutter SDK to run flutter test from this folder after preparing local assets.
