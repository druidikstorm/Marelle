// SPDX-License-Identifier: Apache-2.0
import { makePage } from '../js/demo/pages.js';
import { runModelWasm } from '../js/detector/model.js';
import { analysePage } from '../js/detector/pipeline.js';

const button = document.getElementById('run');
const result = document.getElementById('result');
button.onclick = async () => {
  button.disabled = true;
  result.textContent = 'Chargement du modèle…';
  result.dataset.state = 'running';
  try {
    for (const kind of ['grille-blanche', 'manga-colonne-droite', 'double-avec-cases']) {
      const { canvas, truth } = makePage(kind, 10);
      const bitmap = await createImageBitmap(canvas);
      try {
        const { source, panels, rtlOrder, ms } = await analysePage(bitmap, runModelWasm);
        const order = new Set(rtlOrder);
        if (source !== 'model') throw new Error('Détecteur de secours actif');
        if (panels.length < 2 || rtlOrder.length !== panels.length || panels.some((_, i) => !order.has(i))) {
          throw new Error('Résultat incohérent pour ' + kind);
        }
        result.textContent += '\n' + kind + ' · ' + panels.length + ' cases détectées sur ' + truth.length + ' · ' + ms + ' ms';
      } finally {
        bitmap.close();
      }
    }
    result.dataset.state = 'ok';
    result.textContent += '\nModèle opérationnel.';
  } catch (error) {
    result.dataset.state = 'error';
    result.textContent += '\nÉchec · ' + error.message;
  } finally {
    button.disabled = false;
  }
};
