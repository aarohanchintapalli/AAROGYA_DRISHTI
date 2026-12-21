"""Replay the full withheld set through the actual loopback HTTP upload endpoint."""
import base64
import io
import json
import requests
from PIL import Image, ImageOps
from fetch_oral_patterns import ROOT, CACHE
from train_oral_patterns import LABELS


def check():
    api = "http://127.0.0.1:8001"
    client = requests.Session()
    client.trust_env = False
    metrics = client.get(api + "/metrics", timeout=10).json()["report"]
    keys = {key for key, value in metrics["classes"].items() if value["enabled"]}
    assert keys
    def upload(data):
        return client.post(api + "/patterns", files={"image": ("photo.jpg", data, "image/jpeg")}, timeout=20)
    for negative in (b"bad file", (ROOT / "client/public/assets/nurse/aarogyalogo.png").read_bytes()):
        r = upload(negative)
        assert r.status_code in (400, 422) and "patterns" not in r.json()
    counts = {key: dict(tp=0, fp=0, tn=0, fn=0) for key in keys}
    test = json.loads((CACHE / "split.json").read_bytes())["test"]
    assert len(test) == metrics["sizes"]["test"]
    converted = 0
    for path in test:
        data = json.loads((ROOT / path).read_bytes())
        labels = {s["label"] for s in data["shapes"]}
        raw = base64.b64decode(data["imageData"])
        with Image.open(io.BytesIO(raw)) as im:
            if im.format == "MPO":
                # The dataset reader uses the first view. The app rejects multi-frame uploads.
                buf = io.BytesIO()
                ImageOps.exif_transpose(im).convert("RGB").save(buf, format="PNG")
                raw = buf.getvalue()
                converted += 1
        r = upload(raw)
        r.raise_for_status()
        result = r.json()
        assert result["mouth_verified"] and {x["key"] for x in result["patterns"]} == keys
        for item in result["patterns"]:
            key = item["key"]
            flag = item["flagged"]
            assert flag == (item["score"] >= item["cutoff"])
            outcome = ("t" if flag == (LABELS[key] in labels) else "f") + ("p" if flag else "n")
            counts[key][outcome] += 1
    for key, values in counts.items():
        assert all(n == metrics["classes"][key]["test"][k] for k,n in values.items())
    print(f"Matched evaluation on {len(test)} withheld photos ({converted} MPO first views as PNG). Logo and corrupt bytes rejected.")


if __name__ == "__main__":
    check()
