# Local photo reports

Run `node open-local-demo.cjs` from the repository root and open `http://127.0.0.1:5173/local-model/`. Choose A, B, C or a local demo photo and run both models. Expand a score to see its meaning and reference median. The language selector changes the report without resending the image. Test results includes a live check and a separate recorded benchmark.

The browser uses the same six score definitions as the patient and doctor portals. The four lining outputs are competing categories. The two dental outputs are independent. The dental model sets flags before rounding, so displayed values can equal the cutoff on either side. The report preserves the original flags. A missing result never counts as a negative. Local results describe model responses only. They cannot locate a change, explain its cause or establish a clinical condition.

## Grow the reference set

1. Add approved, de-identified demo JPEG or PNG files under `ai_service/mod_data/Training/`. Keep test and validation photos separate. Keep patient uploads out of the dataset.
2. Run `.git\ai-venv\Scripts\python.exe scripts\build_score_reference.py` in this Windows checkout, or use a Python environment with the AI service dependencies and local weights.
3. Inspect `client/src/services/scoreReference.json` and rerun the live checks. The builder excludes exact decoded pixel matches with either holdout split, removes exact duplicates and requires both quality and mouth checks. Similar photos and repeated subjects may remain. Only aggregate medians, sample count, review threshold and model versions go into the reference. Comparisons disappear for mismatched model versions.

This recalculates descriptive benchmarks. It leaves weights, screening cutoffs and image acceptance unchanged. The medians depend on the mix of training photos and cannot be used to assess accuracy.

## Extend the dictionary

Edit the `portal.photoReport` entries in `client/src/i18n/locales/{en,te,hi}.json`. Each supported key has a display name, a meaning and a question for the clinician. Logic lives in `client/src/portal/PhotoReport.tsx`. Run `npx vitest run tests/photoReport.test.ts tests/smokeTestAllModules.test.ts` from `server`.

Adding another detectable category requires separately labeled examples, trained and evaluated weights, model and API support, a patient-safe label mapping and matching dictionary entries. Text edits alone cannot add detection capabilities.

## Local training experiment · Sonata

The add-on uses the [Kellection Sonata dental dataset](https://huggingface.co/datasets/Kellection/sonata-dental-dataset/tree/95a4034a2afce4e7af5e73eb18728203eaef17ff) under [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/). Local, noncommercial research only. No image is included in a Git commit. The original oral and dental checkpoints are unchanged.

The importer reads the detection subset's LabelMe annotations and image bytes. Each rectangle label becomes an image-level presence label. Absence of a rectangle is treated as a negative and can be noisy. For multi-view files the first view is used. No patient uploads, filenames or demo outcomes enter the predictors. Of 1,645 incoming files, 264 failed image quality, 116 failed the mouth filter, 7 were duplicates or conflicts and 104 were near matches or overlapped the original project. The duplicate check uses decoded pixels, mirrored 64-bit perceptual hashes within 8 bits and, among eligible new images, embedding cosine similarity at least 0.975. It keeps one representative per component. This cannot guarantee different patients across splits.

The 1,154 retained photos were split using seed 1741 and multilabel counts only. Frozen CLIP ViT-B/32 features fed three separately trained, class-balanced logistic regressions. Training used 692 photos. On 231 validation photos, average precision selected the regularization strength. The flag cutoff maximized F1 among cutoffs with at least 60% precision and 35% recall. These are experimental choices, with no clinical interpretation. When none qualified, the model was withheld and its best validation F1 cutoff was evaluated for comparison only.

| Pattern | Training positives | Test precision | Test recall | Demo |
| --- | ---: | ---: | ---: | --- |
| Tartar buildup | 311 | 70.8% | 77.7% | Enabled |
| Mouth ulcer | 58 | 88.9% | 76.2% | Enabled |
| Tooth discoloration | 79 | 30.0% | 10.7% | Withheld |

All three results use the same 231 held-out, accepted photos. These metrics exclude rejected images. They measure agreement with dataset annotations. Independent clinical validation, patient-disjoint testing, localization and calibration have not been established. Five held-out multi-view files were replayed as lossless PNGs of the first view. The app continues to reject multi-frame inputs.

### Reproduce from the repository root

The Windows local environment uses the AI requirements, requests, scipy and scikit-learn 1.7.2. Keep the existing local CLIP assets. Use a fresh cache when changing the encoder or filtering rules. Only the fetch step requires an external connection.

```powershell
$python = '.git\ai-venv\Scripts\python.exe'
& $python -B scripts/fetch_oral_patterns.py
& $python -B scripts/embed_oral_patterns.py
& $python -B scripts/train_oral_patterns.py
```

The local cache under `.git/oral-learning` includes annotations, feature vectors, split.json, metrics.json and patterns.json. This location is local to the current checkout. The add-on reads its parameters once per process. Restart only the add-on after retraining. The local launcher starts it if weights are present. To start it independently when port 8001 is free, run the following in a separate terminal.

```powershell
& .git\ai-venv\Scripts\python.exe -B -m uvicorn ai_service.pattern_api:app --host 127.0.0.1 --port 8001 --no-access-log
```

Run `.git\ai-venv\Scripts\python.exe -B scripts/check_oral_patterns.py` for the withheld set replay. On a future training iteration, set aside fresh evaluation data before tuning. Preserve the current results as the original experiment.
