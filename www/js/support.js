// SPDX-License-Identifier: Apache-2.0
// Soutien au développeur : une fenêtre après un certain temps passé dans l'application, au premier
// plan seulement, et un lien permanent dans les réglages. Un seul minuteur, sans réveil inutile.
import { settings, onSettingsChange } from './settings.js';

const SUPPORT_URL = 'https://ko-fi.com/french_druid';
const KEY = 'marelle.support';
const FIRST_MS = 60 * 60 * 1000;
const LATER_MS = 150 * 60 * 1000;
// Le temps est enregistré de loin en loin : un arrêt brutal n'en perd que quelques minutes.
const SAVE_EVERY_MS = 5 * 60 * 1000;
const BUSY_RETRY_MS = 5000;

const $ = (id) => document.getElementById(id);

function load() {
  try {
    return { usedMs: 0, nextAtMs: FIRST_MS, done: false, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { usedMs: 0, nextAtMs: FIRST_MS, done: false };
  }
}

const state = load();
let timer = null;
let countingSince = null;

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Sans stockage, le décompte repart simplement de zéro au prochain lancement.
  }
}

function openLink() {
  window.open(SUPPORT_URL, '_blank', 'noopener');
}

function stopCounting() {
  clearTimeout(timer);
  timer = null;
  if (countingSince === null) return;
  state.usedMs += performance.now() - countingSince;
  countingSince = null;
  save();
}

function startCounting() {
  stopCounting();
  if (state.done || !settings.onboarded || document.hidden || $('support').open) return;
  countingSince = performance.now();
  const remaining = state.nextAtMs - state.usedMs;
  timer = setTimeout(onTimer, Math.max(0, Math.min(remaining, SAVE_EVERY_MS)));
}

function onTimer() {
  stopCounting();
  if (state.usedMs < state.nextAtMs) {
    startCounting();
    return;
  }
  // Ne recouvre pas une action en cours : confirmation, saisie, réglages, écran d'accueil.
  if (document.querySelector('dialog[open]') || !$('welcome').hidden) {
    timer = setTimeout(onTimer, BUSY_RETRY_MS);
    return;
  }
  $('support').showModal();
}

export function initSupport() {
  const dialog = $('support');
  $('settings-support').addEventListener('click', openLink);
  // Fermer sans choisir (bouton retour, Échap) revient à « Plus tard ».
  dialog.addEventListener('close', () => {
    const choice = dialog.returnValue;
    dialog.returnValue = '';
    if (choice === 'support') {
      state.done = true;
      openLink();
    } else if (choice === 'never') {
      state.done = true;
    } else {
      state.nextAtMs = state.usedMs + LATER_MS;
    }
    save();
    startCounting();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopCounting();
    else if (!dialog.open) startCounting();
  });
  addEventListener('pagehide', stopCounting);
  onSettingsChange((name) => {
    if (name === 'onboarded') startCounting();
  });
  startCounting();
}
