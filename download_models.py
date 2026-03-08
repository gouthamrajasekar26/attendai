"""
Run this ONCE to download face-api.js model weights into the /weights folder.
Flask will serve them so the browser can load them for client-side face recognition.
"""
import urllib.request, os, sys

WEIGHTS_DIR = os.path.join(os.path.dirname(__file__), "weights")
BASE = "https://github.com/justadudewhohacks/face-api.js/raw/master/weights/"

FILES = [
    "tiny_face_detector_model-weights_manifest.json",
    "tiny_face_detector_model-shard1",
    "face_landmark_68_model-weights_manifest.json",
    "face_landmark_68_model-shard1",
    "face_recognition_model-weights_manifest.json",
    "face_recognition_model-shard1",
    "face_recognition_model-shard2",
]

os.makedirs(WEIGHTS_DIR, exist_ok=True)

for fname in FILES:
    dest = os.path.join(WEIGHTS_DIR, fname)
    if os.path.exists(dest):
        print(f"  ✓ {fname} (cached)")
        continue
    print(f"  ↓ Downloading {fname} ...", end="", flush=True)
    try:
        urllib.request.urlretrieve(BASE + fname, dest)
        print(f" done ({os.path.getsize(dest)//1024} KB)")
    except Exception as e:
        print(f" FAILED: {e}")
        sys.exit(1)

print("\n✅ All models ready in ./weights/")
print("   Now restart app.py — models will be served at http://localhost:5000/weights/")
