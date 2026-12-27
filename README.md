# Marelle

*Offline Comic Reader*

**English** · [Français](README.fr.md) · [![Downloads](https://raw.githubusercontent.com/druidikstorm/Marelle/badges/downloads.svg)](https://github.com/druidikstorm/Marelle/releases)

**An open-source Android comic and manga reader with intelligent, fully offline panel-by-panel navigation.**

Open a CBZ, CBR or PDF file. Marelle uses on-device AI to find the panels, work out the reading order and zoom in to fit your screen. Tap **Page** at any time to see the whole page.

**100% free. No ads, no subscriptions, no telemetry.**

**[Download Marelle for Android (.apk)](https://github.com/druidikstorm/Marelle/releases/latest/download/Marelle.apk)** · [Installation and verification](https://github.com/druidikstorm/Marelle/releases/latest)

Android 8.0 or later · ARM64 and ARMv7. If you have a test build installed, read the installation instructions before uninstalling it to avoid losing your library.

## From page to panel

<p align="center">
  <img src="docs/couverture-android.jpg" width="32%" alt="Cover of La pêche aux étoiles in Marelle on Android. A black cat in a red scarf looks up at a star on the end of its fishing line.">
  <img src="docs/planche-android.jpg" width="32%" alt="Page mode on Android shows all four panels at once.">
  <img src="docs/lecture-android.gif" width="32%" alt="Panels mode on Android follows the cat through four panels as it catches a star and sends it back into the sky.">
</p>

**[Download the sample comic “La pêche aux étoiles” (CBZ, 2.1 MiB)](https://github.com/druidikstorm/Marelle/raw/refs/heads/main/docs/La_p%C3%AAche_aux_%C3%A9toiles.cbz)** · In Marelle, tap **+** and select the file. Open the comic, turn past the cover and tap **Panels**. Tap the right side of the screen to advance.

The screenshots and GIF show Marelle 1.0.1 running on an Android emulator. The cover and comic page were created with generative AI for this demo.

## Features

- **Reading** · Choose left-to-right or right-to-left reading for each comic, view double-page spreads, zoom freely and pick up where you left off.
- **Library** · Import multiple files at once, search your library, organize comics into collections and track your progress. Press and hold a comic to open its menu.
- **Interface** · English, French and German. Choose a light or dark theme, or follow your system settings.
- **Privacy** · No account, ads or telemetry. The Android manifest requests no permissions, including Internet access. The optional support button in Settings opens Ko-fi in your browser. There are no automatic reminders.

## Try it on your computer

With Python 3.9 or later installed, start the local server from the project root.

```sh
python3 serve.py
```

Open [localhost:5173](http://localhost:5173) in a recent Chromium-based browser and select **Try a demo comic** on the empty bookshelf. The server only serves files from `www/`. To start it without opening a browser automatically, run `MARELLE_NO_BROWSER=1 python3 serve.py`.

<details>
<summary>Preview the built-in web demo</summary>

<p align="center">
  <img src="docs/bibliotheque.png" width="30%" alt="Bookshelf with the option to resume reading the demo comic">
  <img src="docs/page.png" width="30%" alt="Full page of the demo comic with all seven panels visible">
  <img src="docs/case.png" width="30%" alt="The reader zoomed in on the first of the seven panels">
</p>

</details>

| Action | Touch or mouse | Keyboard |
| --- | --- | --- |
| Move forward or back | Tap either side or swipe horizontally | Arrow keys or Space |
| Show or hide controls | Tap the center | U |
| Switch between panels and full pages | Panels / Page | M |
| Reverse reading direction | Comic / Manga | D |
| Zoom freely | Pinch or double-tap the center | Ctrl + mouse wheel |
| Close the reader | Back arrow | Esc |

Manga mode swaps the left and right tap zones. Marelle stores a local copy of each imported comic in your browser or the Android app. Keep your original files. Clearing the app’s data also erases your library and reading progress.

## Build for Android

Marelle requires Android 8.0 (API 26) or later and targets API 36. The native libraries support ARM64 and ARMv7. Use an up-to-date Android WebView.

| Tool | Tested configuration |
| --- | --- |
| Environment | macOS, Bash, Python 3, `zip` and `unzip` |
| Java | JDK 25 with `javac`, `keytool` and `jarsigner` on your PATH |
| Android SDK | `platforms;android-36` and `build-tools;36.0.0` |
| [bundletool 1.18.3](https://github.com/google/bundletool/releases/tag/1.18.3) | `bundletool-all-1.18.3.jar` |

The build script looks for the SDK in `$ANDROID_HOME`, then `$ANDROID_SDK_ROOT`, then `~/Library/Android/sdk`. The default bundletool path is `~/Library/Android/bundletool-all-1.18.3.jar`. To override it, set `BUNDLETOOL` to an absolute path.

```sh
bash android/build.sh
```

All app dependencies are bundled. The build runs offline without Gradle. It recreates `android/build/` and produces `marelle-universal.apk` for testing and `marelle.aab` for distribution.

**Signing.** The first build generates a local development key in `android/.local-signing/`. Subsequent builds reuse it. Android cannot install one APK over another with the same package name if their signing keys differ. Use a test device or an ARM emulator to avoid losing an existing library.

For diagnostics, run `MARELLE_DEBUG=1 MARELLE_DEVTOOLS=1 bash android/build.sh`. The first flag enables WebView inspection. The second enables the panel inspector, which you can also open in the browser by pressing **I**. Both flags are off by default.

See the [contribution and signing guide (in French)](CONTRIBUTING.md) for testing, dependencies and release builds.

## How panel detection works

The [Manga Panel Detector by forkger](https://huggingface.co/forkger/manga-panel-rfdetr) is a version of Roboflow’s RF-DETR Medium fine-tuned on **[Manga109-s](https://huggingface.co/datasets/hal-utokyo/Manga109-s)**. Marelle uses a conversion of the Core ML model to ONNX. Inference runs locally using native ONNX Runtime on Android and WebAssembly on desktop.

Marelle then determines the reading order and checks for areas of the page that might otherwise be skipped. If the model is unavailable, a traditional image-processing algorithm takes over. Unusual layouts can lead to framing errors. **Page** mode skips model inference.

Marelle loads CBR files into memory. Multi-volume RAR archives and password-protected documents are unsupported.

## Contributors

[**druidikstorm**](https://github.com/druidikstorm) created and maintains Marelle with help from two AI assistants.

- **Claude (Anthropic)** helped develop the first version of the app.
- **Codex (OpenAI)** fixed a bug that occurred when closing a comic while it was loading, added regression tests and prepared the source code and APK for publication on GitHub.

## License

Marelle’s original code is distributed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and the [third-party credits](www/THIRD-PARTY.txt). Dependencies, the model and fonts retain their respective licenses. The [unRAR engine](www/vendor/unrar/UNRAR-LICENSE.txt) allows extraction and redistribution under its own terms, which restrict the development of a RAR-compatible compressor.

You can also read the license notices in Marelle’s settings. No commercial comics are included.
