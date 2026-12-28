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

echo "==> Generating launcher icons..."
cp "${ROOT_DIR}/assets/icons/icon-192.png" "${SCRIPT_DIR}/res/mipmap-xxxhdpi/ic_launcher.png"
cp "${ROOT_DIR}/assets/icons/icon-192.png" "${SCRIPT_DIR}/res/mipmap-xxhdpi/ic_launcher.png"
cp "${ROOT_DIR}/assets/icons/icon-192.png" "${SCRIPT_DIR}/res/mipmap-xhdpi/ic_launcher.png"
cp "${ROOT_DIR}/assets/icons/icon-192.png" "${SCRIPT_DIR}/res/mipmap-hdpi/ic_launcher.png"
cp "${ROOT_DIR}/assets/icons/icon-192.png" "${SCRIPT_DIR}/res/mipmap-mdpi/ic_launcher.png"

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

echo "==> Signing WavePilot.apk with apksigner..."
"${BUILD_TOOLS}/apksigner" sign \
  --ks "${KEYSTORE}" \
  --ks-pass "env:KS_PASS" \
  --key-pass "env:KS_PASS" \
  --ks-key-alias wavepilot \
  --out "${FINAL_APK}" \
  "${ALIGNED_APK}"

echo "==> Verifying APK signature..."
"${BUILD_TOOLS}/apksigner" verify --verbose "${FINAL_APK}" | head -n 12
ls -lh "${FINAL_APK}"
echo "==> Done! Ready to install: ${FINAL_APK}"
