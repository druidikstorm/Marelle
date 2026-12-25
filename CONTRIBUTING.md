# Contribuer à Marelle

## Repères dans le code

| Chemin | Responsabilité |
| --- | --- |
| `www/index.html`, `www/css/app.css` | Structure et styles de l’interface |
| `www/js/main.js`, `settings.js`, `i18n.js` | Initialisation, préférences et traductions |
| `www/js/library.js`, `db.js` | Étagère et base locale IndexedDB |
| `www/js/formats/` | Lecture de ZIP, RAR et PDF |
| `www/js/reader.js`, `plan.js` | Navigation, gestes et cadrages |
| `www/js/detector/` | File de calcul, cache, inférence et traitement des cases |
| `android/src/fr/marelle/app/` | WebView, sélection des fichiers et moteur ONNX natif |

Conserver les trois traductions de chaque nouveau texte. Si le résultat de l’analyse change, incrémenter `DETECTOR_VERSION` dans `panels.js` pour invalider le cache. Une modification du schéma IndexedDB demande une migration qui conserve les albums existants.

## Vérifications locales

Lancer `python3 serve.py` depuis la racine dans un terminal. Tous les exemples utilisent des dessins synthétiques.

1. [Banc des formats et du détecteur classique](http://localhost:5173/test/index.html) · 108 planches, 12 contrôles de doubles pages et 6 contrôles de formats. Le paramètre `?all` affiche également les réussites. Les échecs de cadrage sont visualisés en rose. Ce banc mesure le moteur de secours.
2. [Test du modèle](http://localhost:5173/test/ml-bench.html) · cliquer sur **Lancer le test**. Trois planches vérifient que le modèle s’exécute et que l’ordre manga contient toutes les cases détectées. Ce contrôle ne mesure pas la précision sur de vrais albums.
3. **Régression du lecteur** · dans un autre terminal, utiliser Node.js avec Playwright et Chromium. Si ces outils ne sont pas déjà disponibles, les installer localement depuis la racine.

```sh
npm install --no-save --package-lock=false playwright
npx playwright install chromium
node www/test/reader-close.cjs
```

La variable `BROWSER_PATH` accepte le chemin absolu d’un Chromium déjà installé. Le test utilise un profil temporaire. Il interrompt l’ouverture de CBZ, CBR et PDF, passe d’un album à l’autre et vérifie que la file de décodage RAR est libérée.

Sur Android, vérifier également la fermeture pendant l’ouverture avec le bouton système, la reprise après redémarrage, la rotation et le sélecteur de fichiers. Ne pas joindre de planches protégées aux rapports de bogue.

## Préparer une distribution

Le script utilise une clé locale pour les essais. Pour signer avec une autre clé, définir `MARELLE_KEY` avec le chemin absolu du keystore et `MARELLE_ALIAS` avec son alias (par défaut `marelle`). Le script lit le mot de passe dans le fichier voisin portant le suffixe `.pass`. La clé et le keystore doivent partager le même mot de passe. Conserver ces deux fichiers hors du dépôt et en restreindre les droits de lecture.

Avant une mise à jour, vérifier l’identité du paquet, la continuité de la signature et le `versionCode` dans `android/AndroidManifest.xml`. Conserver l’origine de la WebView pour préserver les données locales. Laisser les options de diagnostic désactivées et sauvegarder les paquets nécessaires avant de reconstruire, car le script recrée `android/build/`.

## Mettre à jour les composants

Le projet garde les ressources nécessaires à une construction hors ligne. Les fichiers les plus volumineux sont le modèle ONNX et le moteur Android. Utiliser Git pour les transferts. Les sources et licences figurent dans [les crédits](www/THIRD-PARTY.txt).

- [PDF.js](https://www.npmjs.com/package/pdfjs-dist/v/6.5.438) utilise les modules de `legacy/build/`. Conserver les notices des ressources sélectionnées. Les quatre TTF de [Liberation Sans 2.1.5](https://github.com/liberationfonts/liberation-fonts/releases/tag/2.1.5) et leur licence remplacent ceux de la distribution PDF.js.
- [node-unrar-js](https://www.npmjs.com/package/node-unrar-js/v/2.0.2) fournit les modules ESM utilisés pour l’extraction en mémoire. Les deux imports relatifs de `ExtractorData.js` comportent le suffixe `.js` pour le navigateur. Préserver la licence MIT et la notice unRAR.
- Utiliser des versions cohérentes d’[ONNX Runtime Web](https://www.npmjs.com/package/onnxruntime-web/v/1.31.1) et du [moteur Android](https://repo.maven.apache.org/maven2/com/microsoft/onnxruntime/onnxruntime-android/1.31.1/). Actualiser les [notices Microsoft](https://github.com/microsoft/onnxruntime/blob/v1.31.1/ThirdPartyNotices.txt) dans `www/vendor/ort-licenses/`.
- La [conversion ONNX livrée](www/models/LISEZMOI.txt) reçoit des valeurs RVB de 0 à 255 sur l’entrée `image`. Tout changement de modèle doit être vérifié à la fois dans `model.js` et dans `PanelEngine.java`. Conserver [l’attribution du modèle](www/models/NOTICE).

Pour contrôler les empreintes des fichiers fournis, exécuter `shasum -a 256 -c docs/SHA256SUMS` depuis la racine. Après une mise à jour, contrôler les licences et la provenance des nouveaux fichiers avant de recalculer les empreintes. Vérifier la liste des fichiers indexés par Git afin d’exclure les clés, les archives privées et les sorties de compilation.
