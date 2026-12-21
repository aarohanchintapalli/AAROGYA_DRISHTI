"""Fit and evaluate local image-level classifiers. Does not modify either original checkpoint."""
import json
import os
from collections import Counter

os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["MKL_NUM_THREADS"] = "1"
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, precision_recall_curve, roc_auc_score

from fetch_oral_patterns import CACHE, REV

LABELS = {"calculus": "Calculus", "ulcer": "Mouth_Ulcer", "discoloration": "Tooth_Discoloration"}
SEED = 1741


def deduplicate(rows):
    # Exclude near matches to *all* existing MOD photos, including the local UI samples.
    old = [r for r in rows if r["labels"] is None]
    new = sorted((r for r in rows if r["labels"] is not None), key=lambda r: r["file"])
    if len(new) != 1645:
        raise ValueError("Incomplete Sonata feature cache")
    stats = Counter(r["skipped"] for r in new if "skipped" in r)
    known = set(LABELS.values()) | {"Caries"}
    if any(set(r["labels"]) - known for r in new):
        raise ValueError("Unexpected annotation name")
    kept = {}
    conflicts = set()
    for r in new:
        if "vector" not in r:
            continue
        key = r["digest"]
        if key in kept and kept[key]["labels"] != r["labels"]:
            conflicts.add(key)
        kept.setdefault(key, r)
    candidates = [v for k, v in kept.items() if k not in conflicts]
    stats["duplicate_or_conflict"] = len(new) - sum(stats.values()) - len(candidates)
    # A 64-bit perceptual hash on original and flipped views, then cosine similarity.
    # Build connected components, keeping just one example per component.
    items = old + candidates
    parents = list(range(len(items)))
    def find(i):
        while i != parents[i]:
            parents[i] = parents[parents[i]]
            i = parents[i]
        return i
    vectors = np.array([r["vector"] for r in candidates])
    similarities = vectors @ vectors.T
    for i in range(len(old), len(items)):
        a, mirror = items[i]["phash"]
        for j in range(i):
            b = items[j]["phash"][0]
            if min((a ^ b).bit_count(), (mirror ^ b).bit_count()) <= 8 or (
                    j >= len(old) and similarities[i-len(old), j-len(old)] >= 0.975):
                left, right = find(i), find(j)
                parents[max(left, right)] = min(left, right)
    unique = [items[i] for i in range(len(old), len(items)) if find(i) == i]
    stats["near_or_existing"] = len(candidates) - len(unique)
    return unique, dict(stats)


def split(y):
    # Deterministic stratification by annotation counts only. No predictions involved.
    n = len(y)
    rng = np.random.default_rng(SEED)
    def proposals():
        for _ in range(2000):
            parts = np.split(rng.permutation(n), [int(n * .60), int(n * .80)])
            cost = sum(np.sum((y[p].sum(0) - len(p)*y.mean(0))**2 / (1 + len(p)*y.mean(0))) for p in parts)
            yield cost, parts
    return min(proposals(), key=lambda pair: pair[0])[1]


def evaluate(y, scores, threshold):
    pred = scores >= threshold
    tp = int((pred & y).sum())
    fp = int((pred & ~y).sum())
    fn = int((~pred & y).sum())
    return dict(positives=int(y.sum()), tp=tp, fp=fp, fn=fn, tn=int((~pred & ~y).sum()),
                precision=round(tp / max(1, tp+fp), 4), recall=round(tp / max(1, tp+fn), 4),
                f1=round(2*tp / max(1, 2*tp+fp+fn), 4),
                averagePrecision=round(float(average_precision_score(y, scores)), 4),
                auc=round(float(roc_auc_score(y, scores)), 4))


def fit(x, y, train, dev):
    if min(y[train].sum(), y[dev].sum()) < 5:
        raise ValueError("Too few positives")
    candidates = []
    for c in (1, 10, 100):
        model = LogisticRegression(C=c, solver="liblinear", class_weight="balanced", random_state=SEED, max_iter=1000)
        model.fit(x[train], y[train])
        scores = model.predict_proba(x[dev])[:, 1]
        candidates.append((average_precision_score(y[dev], scores), model, scores))
    _, model, scores = max(candidates, key=lambda pair: pair[0])
    precision, recall, thresholds = precision_recall_curve(y[dev], scores)
    f1 = 2*precision*recall / np.maximum(precision+recall, 1e-12)
    valid = (precision[:-1] >= .60) & (recall[:-1] >= .35)
    index = np.argmax(np.where(valid, f1[:-1], -1) if valid.any() else f1[:-1])
    threshold = float(thresholds[index])
    return dict(weights=model.coef_[0].tolist(), bias=float(model.intercept_[0]),
                C=model.C, threshold=threshold, enabled=bool(valid.any()),
                validation=evaluate(y[dev], scores, threshold))


def run():
    rows = [json.loads(line) for line in (CACHE / "features-v2.jsonl").read_bytes().splitlines()]
    data, excluded = deduplicate(rows)
    x = np.asarray([row["vector"] for row in data], dtype=np.float64)
    y = np.array([[label in row["labels"] for label in LABELS.values()] for row in data], dtype=bool)
    train, dev, test = split(y)
    parts = {"train": train, "validation": dev, "test": test}
    ids = {name: [data[i]["file"] for i in ids] for name, ids in parts.items()}
    assert len(set(sum(ids.values(), []))) == len(data)
    (CACHE / "split.json").write_text(json.dumps(ids, indent=2))
    report = dict(source=REV, received=1645, excluded=excluded, sizes={k: len(v) for k,v in parts.items()},
                  trainingPositives={k: int(y[train,j].sum()) for j,k in enumerate(LABELS)})
    heads = {key: fit(x, y[:, j], train, dev) for j,key in enumerate(LABELS)}
    report["classes"] = {}
    for j, (key, head) in enumerate(heads.items()):
        # Evaluate the actual serialized coefficients, never optimize on the test split.
        scores = 1 / (1 + np.exp(-(x[test] @ head["weights"] + head["bias"])))
        summary = {k: v for k, v in head.items() if k not in {"weights","bias"}}
        summary["test"] = evaluate(y[test,j], scores, head["threshold"])
        report["classes"][key] = summary
    output = CACHE / "patterns.json"
    tmp = output.with_suffix(".tmp")
    tmp.write_text(json.dumps(dict(version="sonata-clip-linear-1", heads=heads), allow_nan=False))
    tmp.replace(output)
    (CACHE / "metrics.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    run()
