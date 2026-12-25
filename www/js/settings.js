// SPDX-License-Identifier: Apache-2.0
const KEY = 'marelle.settings';

const DEFAULTS = {
  theme: 'auto', // auto | light | dark
  direction: 'ltr', // ltr | rtl (mode manga)
  readerMode: 'panels', // panels (case par case) | page
  language: null, // en | fr | de ; null : langue de l'appareil
  onboarded: false, // écran de première utilisation déjà vu
  coverBackground: true,
  overview: false,
  textSize: 'normal', // small | normal | large
  inspector: false,
};

function load() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export const settings = load();
const listeners = new Set();

export function setSetting(name, value) {
  settings[name] = value;
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Réglages conservés pour la session seulement.
  }
  applyToDocument();
  for (const fn of listeners) fn(name, value);
}

export function onSettingsChange(fn) {
  listeners.add(fn);
}

export function applyToDocument() {
  const root = document.documentElement;
  if (settings.theme === 'auto') root.removeAttribute('data-theme');
  else root.dataset.theme = settings.theme;
}
