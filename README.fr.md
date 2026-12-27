# Marelle

*Offline Comic Reader*

[English](README.md) · **Français** · [![Downloads](https://raw.githubusercontent.com/druidikstorm/Marelle/badges/downloads.svg)](https://github.com/druidikstorm/Marelle/releases)

**Un lecteur de BD Android qui passe de case en case.** Ouvrez un fichier CBZ, CBR ou PDF. Une IA repère les cases directement sur l’appareil. Marelle en détermine l’ordre de lecture et ajuste le zoom à l’écran. Un appui sur **Page** permet de revoir toute la planche.

**100 % gratuite. Sans publicité, sans abonnement et sans télémétrie.**

**[Télécharger Marelle pour Android (.apk)](https://github.com/druidikstorm/Marelle/releases/latest/download/Marelle.apk)** · [Instructions d’installation et vérification](https://github.com/druidikstorm/Marelle/releases/latest)

Android 8.0 ou plus récent · ARM64 et ARMv7. Si vous avez une version de test, consultez les instructions avant de la désinstaller pour éviter de perdre votre bibliothèque.

## De la planche à la case

<p align="center">
  <img src="docs/couverture-android.jpg" width="32%" alt="Couverture de La pêche aux étoiles dans Marelle sur Android. Un chat noir en écharpe rouge admire une étoile au bout de sa ligne.">
  <img src="docs/planche-android.jpg" width="32%" alt="Mode Page sur Android. Les quatre cases de la planche sont visibles ensemble.">
  <img src="docs/lecture-android.gif" width="32%" alt="Mode Cases sur Android. Marelle suit le chat qui pêche une étoile puis la renvoie dans le ciel, en quatre cadrages successifs.">
</p>

**[Télécharger la BD d’essai « La pêche aux étoiles » (CBZ, 2,1 Mio)](https://github.com/druidikstorm/Marelle/raw/refs/heads/main/docs/La_p%C3%AAche_aux_%C3%A9toiles.cbz)** · Dans Marelle, touchez **+** et choisissez le fichier. Ouvrez l’album, passez la couverture puis touchez **Cases**. Un appui à droite fait avancer l’histoire.

Les captures et le GIF proviennent de Marelle 1.0.1 sur un émulateur Android. La couverture et la planche ont été créées avec une IA générative pour cette démonstration.

## Fonctionnalités

- **Lecture** · Sens BD ou manga par album, doubles pages, zoom libre et reprise à la dernière page lue.
- **Bibliothèque** · Import multiple, recherche, collections et suivi de lecture. Un appui long ouvre le menu d’un album.
- **Interface** · Français, anglais et allemand. Thème clair, sombre ou automatique.
- **Confidentialité** · Pas de compte, de publicité ni de télémétrie. Le manifeste Android ne demande aucune permission, y compris Internet. Le bouton de soutien facultatif se trouve dans les réglages et ouvre Ko-fi dans le navigateur externe. Aucun rappel automatique ne s’affiche.

## Essayer sur ordinateur

Depuis la racine du projet, avec Python 3.9 ou plus récent, lancer le serveur local.

```sh
python3 serve.py
```

Ouvrir [localhost:5173](http://localhost:5173) dans un navigateur Chromium récent et choisir **Essayer avec une BD de démo** sur l’étagère vide. Le serveur ne donne accès qu’au dossier `www/`. Pour le lancer sans ouverture automatique du navigateur, utiliser `MARELLE_NO_BROWSER=1 python3 serve.py`.

<details>
<summary>Voir la démo intégrée à la version web</summary>

<p align="center">
  <img src="docs/bibliotheque.png" width="30%" alt="Étagère et reprise de lecture de l’album de démonstration">
  <img src="docs/page.png" width="30%" alt="Planche entière de la démo, composée de sept cases">
  <img src="docs/case.png" width="30%" alt="Cadrage sur la première case de la même planche">
</p>

</details>

| Action | Tactile ou souris | Clavier |
| --- | --- | --- |
| Avancer ou reculer | Appui sur un côté ou balayage horizontal | Flèches ou espace |
| Afficher les commandes | Appui au centre | U |
| Passer de la page aux cases | Cases / Page | M |
| Inverser le sens | BD / Manga | D |
| Zoom libre | Pincement ou double appui au centre | Ctrl + molette |
| Fermer le lecteur | Flèche de retour | Échap |

Le sens manga inverse les côtés. Les imports restent dans le stockage local du navigateur ou de l’application Android. Marelle conserve une copie des albums. Garder les originaux, car supprimer les données de l’application efface aussi la bibliothèque et la progression.

## Construire pour Android

Android 8.0 minimum (API 26), cible API 36. Les bibliothèques natives couvrent ARM64 et ARMv7. Utiliser une WebView à jour.

| Outil | Configuration testée |
| --- | --- |
| Environnement | macOS, Bash, Python 3, `zip` et `unzip` |
| Java | JDK 25 avec `javac`, `keytool` et `jarsigner` dans le PATH |
| SDK Android | `platforms;android-36` et `build-tools;36.0.0` |
| [bundletool 1.18.3](https://github.com/google/bundletool/releases/tag/1.18.3) | Fichier `bundletool-all-1.18.3.jar` |

Le script cherche le SDK dans `$ANDROID_HOME`, puis `$ANDROID_SDK_ROOT`, puis `~/Library/Android/sdk`. Le chemin par défaut de bundletool est `~/Library/Android/bundletool-all-1.18.3.jar`. Définir `BUNDLETOOL` avec un chemin absolu pour le changer.

```sh
bash android/build.sh
```

Les dépendances de l’application sont incluses. La compilation ne télécharge rien et ne nécessite pas Gradle. Elle recrée `android/build/` et y produit `marelle-universal.apk` pour les essais et `marelle.aab` pour la distribution.

**Signature.** La première compilation génère une clé de développement locale dans `android/.local-signing/`. Les compilations suivantes la réutilisent. Deux APK de même identifiant signés avec des clés différentes ne se mettent pas à jour l’un sur l’autre. Utiliser un appareil d’essai ou un émulateur ARM pour éviter de perdre une bibliothèque existante.

Pour les diagnostics, lancer `MARELLE_DEBUG=1 MARELLE_DEVTOOLS=1 bash android/build.sh`. Le premier réglage autorise l’inspection de la WebView. Le second active l’inspecteur de cases, également disponible avec **I** dans le navigateur. Les deux options sont désactivées par défaut.

Consulter le [guide de contribution et de signature](CONTRIBUTING.md) pour les tests, les dépendances et la création d’une version de distribution.

## Comment fonctionne la détection

Le modèle [Manga Panel Detector de forkger](https://huggingface.co/forkger/manga-panel-rfdetr) est une adaptation de RF-DETR Medium de Roboflow, entraînée sur **[Manga109-s](https://huggingface.co/datasets/hal-utokyo/Manga109-s)**. Marelle utilise une conversion du modèle Core ML vers ONNX. L’inférence passe par ONNX Runtime natif sur Android et WebAssembly sur ordinateur.

Le moteur calcule ensuite l’ordre de lecture et recherche les parties de la planche qui risquent d’être sautées. Si le modèle est indisponible, un détecteur classique prend le relais. Les mises en page atypiques peuvent entraîner des erreurs de cadrage. Le mode **Page** évite l’analyse par le modèle.

Les CBR sont chargés en mémoire. Les archives RAR multi-volumes et les documents protégés par mot de passe ne sont pas pris en charge.

## Contributeurs

[**druidikstorm**](https://github.com/druidikstorm) a créé Marelle et assure la maintenance du projet avec l’aide de deux assistants IA.

- **Claude (Anthropic)** a participé au développement de la première version de l’application.
- **Codex (OpenAI)** a corrigé le bug de fermeture pendant le chargement d’une BD, ajouté les tests de régression et préparé la publication du code et de l’APK sur GitHub.

## Licence

Le code original de Marelle est distribué sous [Apache License 2.0](LICENSE). Voir [NOTICE](NOTICE) et les [crédits des composants tiers](www/THIRD-PARTY.txt). Les dépendances, le modèle et les polices conservent leurs licences respectives. Le moteur [unRAR](www/vendor/unrar/UNRAR-LICENSE.txt) autorise l’extraction et la redistribution sous ses propres conditions, qui restreignent notamment la création d’un compresseur compatible RAR.

Les notices sont aussi accessibles dans les réglages de Marelle. Aucun album commercial n’est inclus.
