"""Download the noncommercial Sonata detection subset for local research only."""
import base64
import io
import json
import random
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".git/oral-learning"
REPO = "Kellection/sonata-dental-dataset"
REV = "95a4034a2afce4e7af5e73eb18728203eaef17ff"
URL = f"https://huggingface.co/datasets/{REPO}/resolve/{REV}/"
local = threading.local()


def fetch(name):
    target = CACHE / "annotations" / Path(name).name
    if target.exists():
        return True
    if not hasattr(local, "session"):
        local.session = requests.Session()
    for attempt in range(4):
        try:
            res = local.session.get(URL + name, timeout=35)
            if res.status_code == 429:
                time.sleep(int(res.headers.get("Retry-After", 90)))
                continue
            res.raise_for_status()
            data = res.json()
            if not data.get("imageData"):
                photo = local.session.get(URL + "image/" + Path(data["imagePath"]).name, timeout=35)
                photo.raise_for_status()
                data["imageData"] = base64.b64encode(photo.content).decode()
            with Image.open(io.BytesIO(base64.b64decode(data["imageData"]))) as im:
                im.verify()
            temp = target.with_suffix(".tmp")
            temp.write_text(json.dumps({key: data[key] for key in ("imageData", "shapes")}), encoding="utf8")
            temp.replace(target)
            return True
        except (ValueError, OSError, KeyError, requests.RequestException):
            time.sleep(2 ** attempt)
    return False


if __name__ == "__main__":
    (CACHE / "annotations").mkdir(parents=True, exist_ok=True)
    r = requests.get(f"https://huggingface.co/api/datasets/{REPO}/revision/{REV}", timeout=30)
    r.raise_for_status()
    meta = r.json()
    if meta["sha"] != REV or meta["cardData"]["license"] != "cc-by-nc-4.0":
        raise ValueError("Check the pinned release and license")
    files = [s["rfilename"] for s in meta["siblings"] if s["rfilename"].startswith("label/") and s["rfilename"].endswith(".json")]
    random.Random(71).shuffle(files)
    print(f"Kellection / Sonata · CC BY-NC 4.0 · {len(files)} annotations", flush=True)
    with ThreadPoolExecutor(max_workers=10) as pool:
        ok = 0
        for i, result in enumerate(pool.map(fetch, files), 1):
            ok += int(result)
            if i % 100 == 0 or i == len(files):
                print(f"{i} checked, {ok} available", flush=True)
    if ok != len(files):
        raise SystemExit("Incomplete download. Run again to resume.")
