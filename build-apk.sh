#!/usr/bin/env bash
# Compile Mon Budget en APK signé SANS Gradle ni Android Studio (Linux / WSL).
# Prérequis (Debian/Ubuntu) : sudo apt install openjdk-17-jdk aapt apksigner zipalign dalvik-exchange android-sdk-platform-23 nodejs npm
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$PWD
OUT=$ROOT/build-native
VERSION_NAME=$(node -p "require('./package.json').version")
VERSION_CODE=$(node -p "require('./package.json').versionCode || 1")
ANDROID_JAR=${ANDROID_JAR:-$(ls /usr/lib/android-sdk/platforms/*/android.jar 2>/dev/null | sort -V | tail -1)}
DX=$(command -v dalvik-exchange || command -v dx || true)
KEYSTORE=${KEYSTORE:-$ROOT/monbudget.keystore}
KS_PASS=${KS_PASS:?Définis KS_PASS, le mot de passe de ta clé de signature}
[ -f "$ANDROID_JAR" ] || { echo "android.jar introuvable (paquet android-sdk-platform-23)"; exit 1; }
[ -n "$DX" ] || { echo "dx introuvable (paquet dalvik-exchange)"; exit 1; }

echo "[1/6] Interface web (Vite)"
[ -d node_modules ] || npm install
npm test
npm run build

echo "[2/6] Préparation"
rm -rf "$OUT"; mkdir -p "$OUT"/{classes,assets/public}
cp -r dist/. "$OUT/assets/public/"

echo "[3/6] Compilation Java"
javac -source 8 -target 8 -nowarn -Xlint:-options -encoding UTF-8 -bootclasspath "$ANDROID_JAR" \
  -d "$OUT/classes" $(find native/src -name '*.java')

echo "[4/6] Conversion DEX"
"$DX" --dex --min-sdk-version=24 --output="$OUT/classes.dex" "$OUT/classes"

echo "[5/6] Empaquetage"
aapt package -f -M native/AndroidManifest.xml -S native/res -A "$OUT/assets" -I "$ANDROID_JAR" \
  --min-sdk-version 24 --target-sdk-version 34 --version-code "$VERSION_CODE" --version-name "$VERSION_NAME" \
  -0 arsc -F "$OUT/unsigned.apk"
(cd "$OUT" && aapt add unsigned.apk classes.dex >/dev/null)
zipalign -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"

echo "[6/6] Signature"
if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -keystore "$KEYSTORE" -storepass "$KS_PASS" -keypass "$KS_PASS" -alias monbudget \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Mon Budget, O=fLO, C=FR" >/dev/null 2>&1
  echo "  → nouvelle clé créée : $KEYSTORE (garde-la pour pouvoir mettre à jour l'appli)"
fi
apksigner sign --ks "$KEYSTORE" --ks-pass "pass:$KS_PASS" --ks-key-alias monbudget --out "MonBudget-$VERSION_NAME.apk" "$OUT/aligned.apk"
apksigner verify "MonBudget-$VERSION_NAME.apk"
rm -f "MonBudget-$VERSION_NAME.apk.idsig"
echo "OK → $ROOT/MonBudget-$VERSION_NAME.apk"
