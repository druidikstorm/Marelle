// SPDX-License-Identifier: Apache-2.0
package fr.marelle.app;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.util.Base64;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtException;
import ai.onnxruntime.OrtSession;

/** Détecteur de cases natif (ONNX Runtime), appelé depuis la page sous le nom MarelleNative. */
public class PanelEngine {
    private static final String TAG = "Marelle";
    private static final String MODEL_ASSET = "www/models/panels-rfdetr-medium-576.onnx";
    private static final int MAX_THREADS = 4;
    private static final int MODEL_SIZE = 576;

    private final Context context;
    private final WebView web;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private OrtEnvironment environment;
    private OrtSession session;

    PanelEngine(Context context, WebView web) {
        this.context = context.getApplicationContext();
        this.web = web;
    }

    /** Renvoie aussitôt : le résultat revient par window.marelleModelDone(request, cases, erreur). */
    @JavascriptInterface
    public void detect(int request, String base64, int size, double threshold) {
        worker.execute(new Job(this, request, base64, size, threshold));
    }

    void release() {
        worker.execute(new Release(this));
    }

    static class Release implements Runnable {
        private final PanelEngine engine;

        Release(PanelEngine engine) {
            this.engine = engine;
        }

        @Override
        public void run() {
            if (engine.session == null) return;
            try {
                engine.session.close();
            } catch (OrtException ignored) {
                // La mémoire sera rendue avec le processus.
            }
            engine.session = null;
        }
    }

    static class Job implements Runnable {
        private final PanelEngine engine;
        private final int request;
        private final String base64;
        private final int size;
        private final double threshold;

        Job(PanelEngine engine, int request, String base64, int size, double threshold) {
            this.engine = engine;
            this.request = request;
            this.base64 = base64;
            this.size = size;
            this.threshold = threshold;
        }

        @Override
        public void run() {
            String script;
            try {
                long start = System.nanoTime();
                JSONArray found = engine.infer(Base64.decode(base64, Base64.DEFAULT), size, threshold);
                if ((engine.context.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
                    Log.i(TAG, "modele " + (System.nanoTime() - start) / 1000000 + " ms, " + found.length() + " cases");
                }
                script = "window.marelleModelDone(" + request + "," + found + ",null)";
            } catch (Exception | Error failure) {
                Log.e(TAG, "modele indisponible", failure);
                script = "window.marelleModelDone(" + request + ",null," + JSONObject.quote(String.valueOf(failure)) + ")";
            }
            engine.web.post(new Reply(engine.web, script));
        }
    }

    static class Reply implements Runnable {
        private final WebView web;
        private final String script;

        Reply(WebView web, String script) {
            this.web = web;
            this.script = script;
        }

        @Override
        public void run() {
            web.evaluateJavascript(script, null);
        }
    }

    private void open() throws IOException, OrtException {
        if (session != null) return;
        File model = new File(context.getFilesDir(), "panels-" + BuildInfo.versionOf(context) + ".onnx");
        if (!model.exists()) {
            // Le modèle d'une version précédente occuperait 60 Mo pour rien.
            File[] old = context.getFilesDir().listFiles();
            if (old != null) {
                for (File file : old) {
                    if (file.getName().startsWith("panels-")) file.delete();
                }
            }
            File partial = new File(model.getPath() + ".tmp");
            try (InputStream in = context.getAssets().open(MODEL_ASSET); FileOutputStream out = new FileOutputStream(partial)) {
                byte[] buffer = new byte[1 << 20];
                int read;
                while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
            }
            if (!partial.renameTo(model)) throw new IOException("copie du modèle impossible");
        }
        environment = OrtEnvironment.getEnvironment();
        OrtSession.SessionOptions options = new OrtSession.SessionOptions();
        options.setIntraOpNumThreads(Math.min(MAX_THREADS, Runtime.getRuntime().availableProcessors()));
        // Par défaut, les threads tournent à vide entre deux calculs : c'est de la batterie perdue.
        options.addConfigEntry("session.intra_op.allow_spinning", "0");
        session = environment.createSession(model.getPath(), options);
    }

    private JSONArray infer(byte[] rgb, int size, double threshold) throws IOException, OrtException, JSONException {
        if (size != MODEL_SIZE || rgb.length != 3 * size * size) throw new IOException("entrée invalide");
        open();
        int pixels = size * size;
        FloatBuffer input = ByteBuffer.allocateDirect(12 * pixels).order(ByteOrder.nativeOrder()).asFloatBuffer();
        for (int channel = 0; channel < 3; channel++) {
            for (int i = 0; i < pixels; i++) input.put(rgb[i * 3 + channel] & 0xFF);
        }
        input.rewind();
        JSONArray found = new JSONArray();
        try (OnnxTensor tensor = OnnxTensor.createTensor(environment, input, new long[] {1, 3, size, size});
             OrtSession.Result result = session.run(Collections.singletonMap("image", tensor))) {
            float[][] first = ((float[][][]) result.get(0).getValue())[0];
            float[][] second = ((float[][][]) result.get(1).getValue())[0];
            float[][] boxes = first[0].length == 4 ? first : second;
            float[][] logits = first[0].length == 4 ? second : first;
            for (int i = 0; i < boxes.length; i++) {
                double confidence = 1 / (1 + Math.exp(-logits[i][1]));
                if (confidence < threshold) continue;
                JSONArray box = new JSONArray();
                for (int k = 0; k < 4; k++) box.put((double) boxes[i][k]);
                box.put(confidence);
                found.put(box);
            }
        }
        return found;
    }
}
