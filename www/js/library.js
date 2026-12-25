// SPDX-License-Identifier: Apache-2.0
// L'étagère : import, couvertures, tri, recherche, collections, menu d'une BD, fond flouté.
import { db } from './db.js';
import { openBookFile } from './formats/index.js';
import { makeDemoAlbum } from './demo/album.js';
import { language, t, tn } from './i18n.js';
import { settings } from './settings.js';

const COVER_LONG_SIDE = 560;
const ACCENTS = ['var(--coral)', 'var(--teal)', 'var(--violet)', 'var(--sun)'];
const LONG_PRESS_MS = 480;
const LONG_PRESS_TOLERANCE = 10;
// Le doigt qui vient d'ouvrir le menu se relève juste après : ce geste ne doit pas le refermer.
const MENU_GUARD_MS = 350;
const BACKDROP_ZOOM = 1.6;
const SEARCH_DELAY_MS = 150;

const $ = (id) => document.getElementById(id);

let books = [];
let collections = [];
let activeCollection = null;
let menuBook = null;
let menuOpenedAt = 0;
let backdropBook = null;
let searchTimer = null;
let onOpen = () => {};
const coverUrls = new Map();

export function toast(message, isError = false) {
  const el = document.createElement('div');
  el.className = `toast${isError ? ' toast-error' : ''}`;
  el.textContent = message;
  $('toasts').append(el);
  setTimeout(() => el.remove(), isError ? 7000 : 3500);
  return el;
}

function coverUrl(book) {
  if (!book.cover) return '';
  if (!coverUrls.has(book.id)) coverUrls.set(book.id, URL.createObjectURL(book.cover));
  return coverUrls.get(book.id);
}

function cleanTitle(filename) {
  return filename
    .replace(/\.[^.]+$/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

async function makeCover(pageBlob) {
  const bitmap = await createImageBitmap(pageBlob);
  // Une couverture en double page : on garde la moitié droite, la première de couverture.
  const isSpread = bitmap.width / bitmap.height > 1.15;
  const sw = isSpread ? bitmap.width / 2 : bitmap.width;
  const sx = isSpread ? bitmap.width / 2 : 0;
  const ratio = Math.min(1, COVER_LONG_SIDE / Math.max(sw, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(sw * ratio);
  canvas.height = Math.round(bitmap.height * ratio);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, sx, 0, sw, bitmap.height, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
}

export async function importFile(file) {
  if (books.some((b) => b.fileName === file.name && b.size === file.size)) {
    toast(t('import.already', { title: cleanTitle(file.name) }));
    return null;
  }
  const source = await openBookFile(file);
  try {
    const cover = await makeCover(await source.getPage(0));
    const book = {
      id: crypto.randomUUID(),
      title: cleanTitle(file.name),
      fileName: file.name,
      size: file.size,
      format: source.format,
      pageCount: source.pageCount,
      cover,
      page: 0,
      addedAt: Date.now(),
      lastReadAt: 0,
      direction: null,
      collections: [],
    };
    // Une copie en mémoire vive du fichier ne suffit pas : le File n'est plus lisible
    // après rechargement, c'est donc lui qu'on place en base.
    await db.addBook(book, new Blob([file], { type: file.type || 'application/octet-stream' }));
    books.push(book);
    return book;
  } finally {
    source.close();
  }
}

async function importFiles(files) {
  const list = [...files];
  if (!list.length) return;
  let added = 0;
  const status = list.length > 1
    ? toast(t('import.many', { count: list.length }))
    : toast(t('import.one', { title: cleanTitle(list[0].name) }));
  for (const file of list) {
    try {
      if (await importFile(file)) added++;
    } catch (error) {
      toast(`${file.name} : ${error.message || t('import.failed')}`, true);
    }
    render();
  }
  status.remove();
  if (added) toast(tn('import.done', added));
  // Évite qu'Android ou le navigateur ne purge la bibliothèque en cas de manque de place.
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

function isFinished(book) {
  return Boolean(book.lastReadAt) && book.page >= book.pageCount - 1;
}

function formatProgress(book) {
  if (!book.lastReadAt) return tn('book.pages', book.pageCount);
  if (isFinished(book)) return t('book.finished');
  return t('book.progress', { page: book.page + 1, total: book.pageCount });
}

// Appui maintenu, ou clic droit sur Mac. Faire défiler l'étagère annule le geste.
function bindLongPress(element, book) {
  let timer = null;
  let start = null;
  let fired = false;
  const cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  element.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    fired = false;
    start = { x: event.clientX, y: event.clientY };
    cancel();
    timer = setTimeout(() => {
      fired = true;
      if (navigator.vibrate) navigator.vibrate(15);
      openBookMenu(book);
    }, LONG_PRESS_MS);
  });
  element.addEventListener('pointermove', (event) => {
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > LONG_PRESS_TOLERANCE) cancel();
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) element.addEventListener(type, cancel);
  element.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    cancel();
    fired = true;
    openBookMenu(book);
  });
  element.addEventListener('click', (event) => {
    // La fin d'un appui long n'ouvre pas la BD.
    if (fired) {
      fired = false;
      event.preventDefault();
      return;
    }
    onOpen(book.id);
  });
}

function cardFor(book, index) {
  const card = document.createElement('article');
  card.className = 'card';
  card.style.setProperty('--accent', ACCENTS[index % ACCENTS.length]);

  const open = document.createElement('button');
  open.className = 'card-open';
  open.type = 'button';
  bindLongPress(open, book);

  const cover = document.createElement('span');
  cover.className = 'cover';
  const img = document.createElement('img');
  img.loading = 'lazy';
  img.alt = '';
  img.draggable = false;
  img.src = coverUrl(book);
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = book.format;
  cover.append(img, badge);
  if (book.lastReadAt && book.pageCount > 1) {
    const progress = document.createElement('span');
    progress.className = 'progress';
    const fill = document.createElement('i');
    fill.style.width = `${Math.round(((book.page + 1) / book.pageCount) * 100)}%`;
    progress.append(fill);
    cover.append(progress);
  }

  const title = document.createElement('span');
  title.className = 'card-title';
  title.textContent = book.title;
  const meta = document.createElement('span');
  meta.className = 'card-meta';
  meta.textContent = formatProgress(book);
  open.append(cover, title, meta);

  card.append(open);
  return card;
}

function confirmDialog(text) {
  const dialog = $('confirm');
  $('confirm-text').textContent = text;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
  });
}

function askName(initial, okKey) {
  const dialog = $('name-dialog');
  $('name-input').value = initial;
  $('name-ok').textContent = t(okKey);
  dialog.returnValue = '';
  dialog.showModal();
  $('name-input').select();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'yes' ? $('name-input').value.trim() : '');
    }, { once: true });
  });
}

async function removeBook(book) {
  const yes = await confirmDialog(t('book.deleteConfirm', { title: book.title }));
  if (!yes) return;
  await db.deleteBook(book.id);
  books = books.filter((b) => b.id !== book.id);
  const url = coverUrls.get(book.id);
  if (url) URL.revokeObjectURL(url);
  coverUrls.delete(book.id);
  render();
}

function collator() {
  return new Intl.Collator(language(), { numeric: true, sensitivity: 'base' });
}

function sorted(list, mode) {
  const copy = list.slice();
  if (mode === 'title') {
    const { compare } = collator();
    copy.sort((a, b) => compare(a.title, b.title));
  } else if (mode === 'added') {
    copy.sort((a, b) => b.addedAt - a.addedAt);
  } else {
    copy.sort((a, b) => b.lastReadAt - a.lastReadAt || b.addedAt - a.addedAt);
  }
  return copy;
}

function membersOf(id) {
  return books.filter((b) => (b.collections || []).includes(id));
}

// --- Collections ---

async function createCollection() {
  const name = await askName('', 'common.create');
  if (!name) return null;
  const same = collections.find((c) => collator().compare(c.name, name) === 0);
  if (same) {
    toast(t('collection.exists', { name: same.name }));
    return same;
  }
  const collection = { id: crypto.randomUUID(), name, createdAt: Date.now() };
  await db.putCollection(collection);
  collections.push(collection);
  render();
  return collection;
}

async function renameCollection() {
  const current = collections.find((c) => c.id === activeCollection);
  if (!current) return;
  const name = await askName(current.name, 'common.save');
  if (!name || name === current.name) return;
  if (collections.some((c) => c !== current && collator().compare(c.name, name) === 0)) {
    toast(t('collection.exists', { name }));
    return;
  }
  current.name = name;
  await db.putCollection(current);
  render();
}

async function deleteCollection() {
  const current = collections.find((c) => c.id === activeCollection);
  if (!current) return;
  const yes = await confirmDialog(t('collection.deleteConfirm', { name: current.name }));
  if (!yes) return;
  const members = membersOf(current.id);
  for (const book of members) book.collections = book.collections.filter((id) => id !== current.id);
  await db.deleteCollection(current.id, members);
  collections = collections.filter((c) => c !== current);
  activeCollection = null;
  render();
}

function renderCollections() {
  const nav = $('collections');
  nav.hidden = !books.length;
  const chip = (label, active, onClick) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip collection-chip';
    button.textContent = label;
    button.setAttribute('aria-pressed', String(active));
    button.addEventListener('click', onClick);
    return button;
  };
  const select = (id) => () => {
    activeCollection = id;
    render();
  };
  const { compare } = collator();
  const ordered = collections.slice().sort((a, b) => compare(a.name, b.name));
  nav.replaceChildren(
    chip(t('collection.all'), activeCollection === null, select(null)),
    ...ordered.map((c) => chip(`${c.name} · ${membersOf(c.id).length}`, activeCollection === c.id, select(c.id))),
    chip(`+ ${t('collection.new')}`, false, async () => {
      const created = await createCollection();
      if (created) select(created.id)();
    }),
  );
}

// --- Menu d'une BD ---

function showMenuPage(collectionsPage) {
  $('book-menu-actions').hidden = collectionsPage;
  $('book-menu-collections').hidden = !collectionsPage;
}

function openBookMenu(book) {
  const dialog = $('book-menu');
  if (dialog.open) return;
  menuBook = book;
  menuOpenedAt = performance.now();
  $('book-menu-title').textContent = book.title;
  dialog.setAttribute('aria-label', t('menu.title', { title: book.title }));
  $('menu-read').textContent = t(isFinished(book) ? 'menu.markUnread' : 'menu.markRead');
  showMenuPage(false);
  dialog.showModal();
}

function closeBookMenu() {
  $('book-menu').close();
}

async function toggleRead() {
  const book = menuBook;
  closeBookMenu();
  if (isFinished(book)) {
    book.page = 0;
    book.lastReadAt = 0;
    toast(t('menu.markedUnread'));
  } else {
    book.page = book.pageCount - 1;
    book.lastReadAt = book.lastReadAt || Date.now();
    toast(t('menu.markedRead'));
  }
  await db.putBook(book);
  render();
}

async function restart() {
  const book = menuBook;
  closeBookMenu();
  book.page = 0;
  await db.putBook(book);
  render();
  onOpen(book.id);
}

function renderMenuCollections() {
  const book = menuBook;
  const list = $('menu-collection-list');
  $('menu-no-collection').hidden = collections.length > 0;
  const { compare } = collator();
  const rows = collections.slice().sort((a, b) => compare(a.name, b.name)).map((collection) => {
    const row = document.createElement('label');
    row.className = 'menu-check';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = (book.collections || []).includes(collection.id);
    box.addEventListener('change', async () => {
      const others = (book.collections || []).filter((id) => id !== collection.id);
      book.collections = box.checked ? [...others, collection.id] : others;
      await db.putBook(book);
      render();
    });
    const name = document.createElement('span');
    name.textContent = collection.name;
    row.append(box, name);
    return row;
  });
  list.replaceChildren(...rows);
}

function bindBookMenu() {
  const dialog = $('book-menu');
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog && performance.now() - menuOpenedAt > MENU_GUARD_MS) dialog.close();
  });
  $('menu-read').addEventListener('click', toggleRead);
  $('menu-restart').addEventListener('click', restart);
  $('menu-delete').addEventListener('click', () => {
    const book = menuBook;
    closeBookMenu();
    removeBook(book);
  });
  $('menu-collection').addEventListener('click', () => {
    renderMenuCollections();
    showMenuPage(true);
  });
  $('menu-new-collection').addEventListener('click', async () => {
    const book = menuBook;
    const created = await createCollection();
    if (!created) return;
    if (!(book.collections || []).includes(created.id)) {
      book.collections = [...(book.collections || []), created.id];
      await db.putBook(book);
    }
    render();
    renderMenuCollections();
  });
  $('menu-collections-done').addEventListener('click', closeBookMenu);
}

// --- Rendu ---

// Le fond : la jaquette de la dernière BD lue, très agrandie et floutée. Elle est dessinée une
// seule fois sur une toute petite toile : aucun filtre à recalculer, presque pas de mémoire.
async function renderBackdrop() {
  const canvas = $('backdrop-cover');
  const last = settings.coverBackground
    ? books.filter((b) => b.lastReadAt && b.cover).sort((a, b) => b.lastReadAt - a.lastReadAt)[0]
    : null;
  if (!last) {
    canvas.hidden = true;
    backdropBook = null;
    return;
  }
  canvas.hidden = false;
  if (backdropBook === last.id) return;
  backdropBook = last.id;
  try {
    const bitmap = await createImageBitmap(last.cover);
    if (backdropBook !== last.id) return bitmap.close();
    const ctx = canvas.getContext('2d');
    const cropW = bitmap.width / BACKDROP_ZOOM;
    const cropH = bitmap.height / BACKDROP_ZOOM;
    ctx.filter = 'blur(5px) saturate(1.3)';
    ctx.drawImage(bitmap, (bitmap.width - cropW) / 2, (bitmap.height - cropH) / 2, cropW, cropH, 0, 0, canvas.width, canvas.height);
    bitmap.close();
  } catch {
    canvas.hidden = true;
  }
}

export function render() {
  const locale = language();
  const query = $('search').value.trim().toLocaleLowerCase(locale);
  if (activeCollection && !collections.some((c) => c.id === activeCollection)) activeCollection = null;
  const scope = activeCollection ? membersOf(activeCollection) : books;
  const matches = scope.filter((b) => b.title.toLocaleLowerCase(locale).includes(query));
  const reading = sorted(books.filter((b) => b.lastReadAt && !isFinished(b)), 'recent').slice(0, 12);
  const current = collections.find((c) => c.id === activeCollection);

  $('empty').hidden = books.length > 0;
  $('continue').hidden = !reading.length || Boolean(query) || Boolean(activeCollection);
  $('all').hidden = !books.length;
  $('search').closest('.search').hidden = !books.length;
  $('sort').hidden = !books.length;
  $('collection-actions').hidden = !current;
  $('collection-empty').hidden = !current || scope.length > 0;
  if (query) $('all-title').textContent = tn('library.results', matches.length);
  else $('all-title').textContent = current ? current.name : t('library.all');

  renderCollections();
  $('continue-row').replaceChildren(...reading.map(cardFor));
  $('grid').replaceChildren(...sorted(matches, $('sort').value).map(cardFor));
  renderBackdrop();
}

export async function refreshLibrary() {
  [books, collections] = await Promise.all([db.listBooks(), db.listCollections()]);
  render();
}

export function initLibrary({ open }) {
  onOpen = open;
  const fileInput = $('file');
  const pick = () => fileInput.click();
  $('import').addEventListener('click', pick);
  $('empty-import').addEventListener('click', pick);
  fileInput.addEventListener('change', () => {
    importFiles(fileInput.files);
    fileInput.value = '';
  });
  $('search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(render, SEARCH_DELAY_MS);
  });
  $('sort').addEventListener('change', render);
  $('collection-rename').addEventListener('click', renameCollection);
  $('collection-delete').addEventListener('click', deleteCollection);
  bindBookMenu();
  // Le menu du système (Copier, Partager...) n'a pas sa place dans l'application, hors champs de saisie.
  document.addEventListener('contextmenu', (event) => {
    if (!event.target.closest('input')) event.preventDefault();
  });
  $('demo').addEventListener('click', async () => {
    const status = toast(t('library.demoBusy'));
    try {
      await importFile(await makeDemoAlbum());
      render();
    } catch (error) {
      toast(error.message, true);
    } finally {
      status.remove();
    }
  });

  let dragDepth = 0;
  const hasFiles = (event) => event.dataTransfer && [...event.dataTransfer.types].includes('Files');
  addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth++;
    $('drop').hidden = document.body.dataset.view !== 'library';
  });
  addEventListener('dragover', (event) => {
    if (hasFiles(event)) event.preventDefault();
  });
  addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) $('drop').hidden = true;
  });
  addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    $('drop').hidden = true;
    if (document.body.dataset.view === 'library') importFiles(event.dataTransfer.files);
  });
}
