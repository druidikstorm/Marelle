#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# AAB et APK universel. Sans MARELLE_KEY, création locale d’une clé de développement.
set -euo pipefail
cd "$(dirname "$0")"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
TOOLS="$SDK/build-tools/36.0.0"
PLATFORM="$SDK/platforms/android-36/android.jar"
BUNDLETOOL="${BUNDLETOOL:-$HOME/Library/Android/bundletool-all-1.18.3.jar}"
OUT=build
ALIAS="${MARELLE_ALIAS:-marelle}"
for tool in java javac keytool jarsigner python3 zip unzip; do
  command -v "$tool" >/dev/null || { echo "Outil absent : $tool" >&2; exit 1; }
done
for file in "$TOOLS/aapt2" "$TOOLS/d8" "$PLATFORM" "$BUNDLETOOL"; do
  [[ -f "$file" ]] || { echo "Fichier absent : $file" >&2; exit 1; }
done

if [[ -n "${MARELLE_KEY:-}" ]]; then
  KEY="$MARELLE_KEY"
  PASS="$KEY.pass"
else
  KEY=".local-signing/dev.keystore"
  PASS="$KEY.pass"
  if [[ ! -e "$KEY" && ! -e "$PASS" ]]; then
    (
      umask 077
      mkdir -p .local-signing
      python3 -I -c 'import secrets, sys; open(sys.argv[1], "x").write(secrets.token_hex(24))' "$PASS"
      keytool -genkeypair -keystore "$KEY" -storepass:file "$PASS" -alias "$ALIAS" \
        -keyalg RSA -keysize 3072 -validity 10000 -dname "CN=Marelle Local Development"
    )
  fi
  echo "Signature de développement locale. Ne pas diffuser cette clé."
fi
[[ -s "$KEY" && -s "$PASS" ]] || { echo "Clé ou fichier de mot de passe manquant." >&2; exit 1; }

rm -rf "$OUT"
mkdir -p "$OUT/assets" "$OUT/classes" "$OUT/res" "$OUT/gen" "$OUT/dex" "$OUT/ort" "$OUT/base/manifest" "$OUT/base/dex"

# Les bancs d'essai restent sur le Mac, et sur le téléphone le modèle tourne avec le moteur natif.
cp -R ../www "$OUT/assets/www"
cp ../LICENSE ../NOTICE "$OUT/assets/"
rm -rf "$OUT/assets/www/test" "$OUT/assets/www/vendor/onnxruntime"
find "$OUT/assets" -type f \( -name '.DS_Store' -o -name '._*' \) -delete
python3 -I - "$OUT/assets/www/index.html" "${MARELLE_DEVTOOLS:-}" <<'PY'
import re, sys
path, debug = sys.argv[1], sys.argv[2]
html = open(path, encoding='utf-8').read()
if debug != '1':
    html, n = re.subn(r'<html lang="en">', '<html lang="en" data-edition="public">', html)
    assert n == 1
open(path, 'w', encoding='utf-8').write(html)
PY

DEBUG_FLAG=""
if [[ "${MARELLE_DEBUG:-}" == 1 ]]; then DEBUG_FLAG=--debug-mode; fi
"$TOOLS/aapt2" compile --dir res -o "$OUT/res/res.zip"
"$TOOLS/aapt2" link --proto-format $DEBUG_FLAG -I "$PLATFORM" --manifest AndroidManifest.xml \
  --java "$OUT/gen" -A "$OUT/assets" -o "$OUT/proto.apk" "$OUT/res/res.zip"

unzip -q -o libs/onnxruntime-android-1.31.1.aar classes.jar 'jni/arm64-v8a/*' 'jni/armeabi-v7a/*' -d "$OUT/ort"
javac -source 8 -target 8 -nowarn -Xlint:-options -bootclasspath "$PLATFORM" -classpath "$OUT/ort/classes.jar" -d "$OUT/classes" \
  "$OUT/gen/fr/marelle/app/R.java" src/fr/marelle/app/*.java
"$TOOLS/d8" --release --min-api 26 --lib "$PLATFORM" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class') "$OUT/ort/classes.jar"

# Module de base, au format attendu par bundletool.
unzip -q -o "$OUT/proto.apk" -d "$OUT/base"
mv "$OUT/base/AndroidManifest.xml" "$OUT/base/manifest/"
mv "$OUT"/dex/classes*.dex "$OUT/base/dex/"
mv "$OUT/ort/jni" "$OUT/base/lib"
(cd "$OUT/base" && zip -q -r ../base.zip .)

java -jar "$BUNDLETOOL" build-bundle --modules="$OUT/base.zip" --config=BundleConfig.json --output="$OUT/marelle.aab"

jarsigner -keystore "$KEY" -storepass:file "$PASS" -keypass:file "$PASS" -sigalg SHA256withRSA -digestalg SHA-256 "$OUT/marelle.aab" "$ALIAS" >/dev/null
java -jar "$BUNDLETOOL" build-apks --bundle="$OUT/marelle.aab" --output="$OUT/marelle.apks" --mode=universal --aapt2="$TOOLS/aapt2" \
  --ks="$KEY" --ks-pass="file:$PASS" --ks-key-alias="$ALIAS" --key-pass="file:$PASS"
unzip -q -o -p "$OUT/marelle.apks" universal.apk > "$OUT/marelle-universal.apk"
ls -lh "$OUT/marelle.aab" "$OUT/marelle-universal.apk"
