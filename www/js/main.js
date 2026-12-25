// SPDX-License-Identifier: Apache-2.0
import { applyToDocument, onSettingsChange, setSetting, settings } from './settings.js';
import { language, t, translateDom } from './i18n.js';
import { initLibrary, refreshLibrary, render, toast } from './library.js';
import { closeReader, initReader, isReaderOpen, openReader } from './reader.js';

function syncSettingsControls() {
  for (const control of document.querySelectorAll('#settings [data-setting]')) {
    const name = control.dataset.setting;
    if (control.classList.contains('segmented')) {
      for (const button of control.querySelectorAll('button')) {
        const value = name === 'language' ? language() : settings[name];
        button.setAttribute('aria-pressed', String(button.value === value));
      }
    } else {
      control.checked = Boolean(settings[name]);
    }
  }
}

function initSettings() {
  // Effacer le compteur de soutien de la v1.0 sans toucher aux autres réglages.
  try {
    localStorage.removeItem('marelle.support');
  } catch {
    // Le bouton reste disponible si le stockage local est bloqué.
  }
  document.getElementById('settings-support').addEventListener('click', () => {
    window.open('https://ko-fi.com/french_druid', '_blank', 'noopener');
  });
  const dialog = document.getElementById('settings');
  for (const button of document.querySelectorAll('[data-open-settings]')) {
    button.addEventListener('click', () => {
      syncSettingsControls();
      dialog.showModal();
    });
  }
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  for (const control of dialog.querySelectorAll('[data-setting]')) {
    const name = control.dataset.setting;
    if (control.classList.contains('segmented')) {
      control.addEventListener('click', (event) => {
        const button = event.target.closest('button');
        if (button) setSetting(name, button.value);
      });
    } else {
      control.addEventListener('change', () => setSetting(name, control.checked));
    }
  }
  onSettingsChange(syncSettingsControls);

  const textDialog = document.getElementById('text-dialog');
  const showText = (title, text) => {
    document.getElementById('text-title').textContent = title;
    const body = document.getElementById('text-body');
    body.textContent = text;
    body.scrollTop = 0;
    textDialog.showModal();
  };
  document.getElementById('open-privacy').addEventListener('click', () => showText(t('settings.privacy'), t('privacy.text')));
  document.getElementById('open-licenses').addEventListener('click', async () => {
    const index = await fetch('THIRD-PARTY.txt');
    showText(t('settings.licenses'), await index.text());
    const body = document.getElementById('text-body');
    // La notice complète d’ONNX Runtime est volumineuse. Ne lire chaque texte qu’à la demande.
    const files = [
      ['Apache 2.0 · Marelle, PDF.js, RF-DETR', 'models/panels-rfdetr-LICENSE.txt'],
      ['RF-DETR · NOTICE', 'models/NOTICE'],
      ['ONNX Runtime · MIT', 'vendor/ort-licenses/LICENSE.txt'],
      ['ONNX Runtime · Third Party Notices', 'vendor/ort-licenses/ThirdPartyNotices.txt'],
      ['node-unrar-js · MIT', 'vendor/unrar/LICENSE.md'],
      ['unRAR', 'vendor/unrar/UNRAR-LICENSE.txt'],
      ['core-js 3.51.0 · MIT (PDF.js)', 'vendor/pdfjs/LICENSE_CORE_JS'],
      ['Liberation Sans · SIL OFL 1.1', 'vendor/pdfjs/standard_fonts/LICENSE_LIBERATION'],
      ['Foxit', 'vendor/pdfjs/standard_fonts/LICENSE_FOXIT'],
      ['Adobe CMaps', 'vendor/pdfjs/cmaps/LICENSE'],
      ['ICC · CC0', 'vendor/pdfjs/iccs/LICENSE'],
    ];
    for (const codec of ['JBIG2', 'OPENJPEG', 'QCMS', 'QUICKJS']) {
      files.push([codec, 'vendor/pdfjs/wasm/LICENSE_' + codec]);
      files.push(['PDF.js · ' + codec, 'vendor/pdfjs/wasm/LICENSE_PDFJS_' + codec]);
    }
    for (const [label, path] of files) {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = label;
      details.append(summary);
      details.addEventListener('toggle', async () => {
        if (!details.open || details.dataset.loading) return;
        details.dataset.loading = '1';
        try {
          const response = await fetch(path);
          if (!response.ok) throw new Error(path);
          details.append(document.createTextNode(await response.text()));
        } catch {
          delete details.dataset.loading;
          summary.textContent = label + ' (' + path + ')';
        }
      });
      body.append(details);
    }
  });
}

// Bouton retour d'Android : ferme ce qui est ouvert ; renvoie false s'il n'y a plus rien à fermer.
window.marelleBack = () => {
  // Le dernier ouvert est au-dessus des autres, et le dernier dans la page.
  const open = document.querySelectorAll('dialog[open]');
  if (open.length) {
    open[open.length - 1].close();
    return true;
  }
  if (isReaderOpen()) {
    closeReader();
    return true;
  }
  return false;
};

// Une seule fois : choix de la langue et appel à soutenir les auteurs.
function initWelcome() {
  const screen = document.getElementById('welcome');
  if (settings.onboarded) return;
  const buttons = [...screen.querySelectorAll('[data-language]')];
  const sync = () => {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.language === language()));
  };
  for (const button of buttons) {
    button.addEventListener('click', () => {
      setSetting('language', button.dataset.language);
      sync();
    });
  }
  const accept = document.getElementById('welcome-accept');
  const start = document.getElementById('welcome-start');
  accept.addEventListener('change', () => {
    start.disabled = !accept.checked;
  });
  start.addEventListener('click', () => {
    if (!accept.checked) return;
    if (!settings.language) setSetting('language', language());
    setSetting('onboarded', true);
    screen.hidden = true;
  });
  sync();
  screen.hidden = false;
}

applyToDocument();
translateDom();
initSettings();
onSettingsChange((name) => {
  if (name === 'language') {
    translateDom();
    render();
  } else if (name === 'coverBackground') {
    render();
  }
});
initReader({ close: refreshLibrary });
initLibrary({
  open: (id) =>
    openReader(id).catch((error) => toast(t('reader.openFailed', { message: error.message }), true)),
});
refreshLibrary().catch((error) => toast(t('reader.storageFailed', { message: error.message }), true));
initWelcome();
