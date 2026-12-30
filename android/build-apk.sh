#!/usr/bin/env bash
set -euo pipefail

# Builds and signs WavePilot.apk using preinstalled Android SDK build-tools
# with ZERO external Maven/Gradle downloads required.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
ANDROID_HOME="${ANDROID_HOME:-/opt/android-sdk}"
BUILD_TOOLS="${ANDROID_HOME}/build-tools/35.0.0"
PLATFORM_JAR="${ANDROID_HOME}/platforms/android-35/android.jar"

OUT_DIR="${SCRIPT_DIR}/build"
ASSETS_WWW="${OUT_DIR}/assets/www"
GEN_DIR="${OUT_DIR}/gen"
OBJ_DIR="${OUT_DIR}/obj"
DEX_DIR="${OUT_DIR}/dex"
RES_ZIP="${OUT_DIR}/res.zip"
UNSIGNED_APK="${OUT_DIR}/WavePilot-unsigned.apk"
ALIGNED_APK="${OUT_DIR}/WavePilot-aligned.apk"
FINAL_APK="${ROOT_DIR}/WavePilot.apk"
KEYSTORE="${OUT_DIR}/wavepilot-debug.jks"

echo "==> Cleaning build output..."
rm -rf "${OUT_DIR}"
mkdir -p "${ASSETS_WWW}" "${GEN_DIR}" "${OBJ_DIR}" "${DEX_DIR}"

echo "==> Staging offline web app into APK assets/www/..."
cp "${ROOT_DIR}/index.html" "${ROOT_DIR}/styles.css" "${ROOT_DIR}/manifest.webmanifest" "${ROOT_DIR}/sw.js" "${ASSETS_WWW}/"
cp -r "${ROOT_DIR}/src" "${ASSETS_WWW}/src"
cp -r "${ROOT_DIR}/assets" "${ASSETS_WWW}/assets"

echo "==> Generating density-scaled launcher icons..."
python3 - <<'PYEOF'
import os, zlib, struct, math

root = os.environ.get("WP_ANDROID_RES", "android/res")
sizes = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}

def write_icon(path, size):
    w = h = size
    bg = (14, 16, 18, 255)
    card = (22, 25, 29, 255)
    teal = (20, 184, 166, 255)
    teal_soft = (20, 184, 166, 95)
    white = (244, 246, 248, 255)
    def blend(dst, src):
        sa, da = src[3]/255.0, dst[3]/255.0
        oa = sa + da*(1-sa)
        if oa == 0: return (0,0,0,0)
        return (int((src[0]*sa + dst[0]*da*(1-sa))/oa), int((src[1]*sa + dst[1]*da*(1-sa))/oa), int((src[2]*sa + dst[2]*da*(1-sa))/oa), int(oa*255))
    def rrect(x,y,cx,cy,hw,hh,rad):
        dx, dy = abs(x-cx)-hw+rad, abs(y-cy)-hh+rad
        return math.hypot(max(dx,0),max(dy,0)) + min(max(dx,dy),0) - rad
    def ring(x,y,cx,cy,r,t): return abs(math.hypot(x-cx,y-cy)-r)-t
    raw = bytearray()
    cx = cy = w/2.0
    outer_r = (w/2.0)*0.88
    for y in range(h):
        raw.append(0)
        for x in range(w):
            px, py = x+0.5, y+0.5
            c = bg if rrect(px,py,cx,cy,w*0.48,h*0.48,w*0.21)<=0 else (0,0,0,0)
            if rrect(px,py,cx,cy,outer_r*0.86,outer_r*0.86,outer_r*0.26)<=0:
                c = blend(c, card)
            dist = math.hypot(px-cx, py-cy)
            ang = math.atan2(py-cy, px-cx)
            if (-2.45<ang<-0.69) or (0.69<ang<2.45):
                if ring(px,py,cx,cy,outer_r*0.64,max(1.0,outer_r*0.05))<=0:
                    c = blend(c, teal_soft)
            if (-2.15<ang<-0.99) or (0.99<ang<2.15):
                if ring(px,py,cx,cy,outer_r*0.47,max(1.0,outer_r*0.058))<=0:
                    c = blend(c, teal)
            if dist <= outer_r*0.21: c = blend(c, white)
            if dist <= outer_r*0.085: c = blend(c, teal)
            raw.extend(c)
    def chunk(tag, data): return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag+data)&0xffffffff)
    ihdr = struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)
    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + chunk(b'IDAT', zlib.compress(bytes(raw), 9)) + chunk(b'IEND', b'')
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb') as f: f.write(png)

for folder, sz in sizes.items():
    write_icon(os.path.join(root, folder, "ic_launcher.png"), sz)
PYEOF

echo "==> Compiling Android resources with aapt2..."
"${BUILD_TOOLS}/aapt2" compile --dir "${SCRIPT_DIR}/res" -o "${RES_ZIP}"

echo "==> Linking resources & generating R.java..."
"${BUILD_TOOLS}/aapt2" link \
  -o "${UNSIGNED_APK}" \
  -I "${PLATFORM_JAR}" \
  --manifest "${SCRIPT_DIR}/AndroidManifest.xml" \
  -A "${OUT_DIR}/assets" \
  -0 .task \
  -0 .tflite \
  -0 .wasm \
  --java "${GEN_DIR}" \
  --auto-add-overlay \
  "${RES_ZIP}"

echo "==> Compiling Java sources..."
javac --release 11 \
  -classpath "${PLATFORM_JAR}" \
  -d "${OBJ_DIR}" \
  $(find "${GEN_DIR}" "${SCRIPT_DIR}/src" -name '*.java')

echo "==> Converting bytecode to DEX with d8..."
"${BUILD_TOOLS}/d8" \
  --lib "${PLATFORM_JAR}" \
  --output "${DEX_DIR}" \
  $(find "${OBJ_DIR}" -name '*.class')

echo "==> Packaging classes.dex into APK..."
(cd "${DEX_DIR}" && zip -qj "${UNSIGNED_APK}" classes.dex)

echo "==> Aligning APK with zipalign..."
"${BUILD_TOOLS}/zipalign" -f -p 4 "${UNSIGNED_APK}" "${ALIGNED_APK}"

echo "==> Generating debug signing keystore..."
export KS_PASS="${KEYSTORE_PASS:-$(openssl rand -hex 16)}"
keytool -genkeypair \
  -v \
  -keystore "${KEYSTORE}" \
  -alias wavepilot \
  -keyalg RSA \
  -keysize 2048 \
  -validity 10000 \
  -storepass "${KS_PASS}" \
  -keypass "${KS_PASS}" \
  -dname "CN=WavePilot, O=Local" \
  >/dev/null 2>&1

echo "==> Signing WavePilot.apk with apksigner (v1 + v2 + v3)..."
"${BUILD_TOOLS}/apksigner" sign \
  --ks "${KEYSTORE}" \
  --ks-pass "env:KS_PASS" \
  --key-pass "env:KS_PASS" \
  --ks-key-alias wavepilot \
  --v1-signing-enabled true \
  --v2-signing-enabled true \
  --v3-signing-enabled true \
  --out "${FINAL_APK}" \
  "${ALIGNED_APK}"

echo "==> Verifying APK signature..."
"${BUILD_TOOLS}/apksigner" verify --verbose "${FINAL_APK}" | head -n 12
ls -lh "${FINAL_APK}"
echo "==> Done! Ready to install: ${FINAL_APK}"
