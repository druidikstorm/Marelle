// SPDX-License-Identifier: Apache-2.0
// Stockage local : fiches des albums, fichiers d'origine, analyses des pages.
const DB_NAME = 'marelle';
const DB_VERSION = 2;

let opening = null;

function open() {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const database = req.result;
      const missing = (name) => !database.objectStoreNames.contains(name);
      if (missing('books')) database.createObjectStore('books', { keyPath: 'id' });
      if (missing('files')) database.createObjectStore('files');
      if (missing('analysis')) database.createObjectStore('analysis');
      if (missing('collections')) database.createObjectStore('collections', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      // Une mise à jour de la base dans un autre onglet ne doit pas rester bloquée par celui-ci.
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
  return opening;
}

async function run(stores, mode, work) {
  const database = await open();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(stores, mode);
    let value;
    tx.oncomplete = () => resolve(value);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
    const req = work(tx);
    if (req) req.onsuccess = () => { value = req.result; };
  });
}

export const db = {
  listBooks: () => run('books', 'readonly', (tx) => tx.objectStore('books').getAll()),
  getBook: (id) => run('books', 'readonly', (tx) => tx.objectStore('books').get(id)),
  putBook: (book) => run('books', 'readwrite', (tx) => tx.objectStore('books').put(book)),
  getFile: (id) => run('files', 'readonly', (tx) => tx.objectStore('files').get(id)),
  addBook: (book, file) =>
    run(['books', 'files'], 'readwrite', (tx) => {
      tx.objectStore('books').put(book);
      tx.objectStore('files').put(file, book.id);
    }),
  deleteBook: (id) =>
    run(['books', 'files', 'analysis'], 'readwrite', (tx) => {
      tx.objectStore('books').delete(id);
      tx.objectStore('files').delete(id);
      tx.objectStore('analysis').delete(IDBKeyRange.bound(`${id}:`, `${id}:￿`));
    }),
  listCollections: () => run('collections', 'readonly', (tx) => tx.objectStore('collections').getAll()),
  putCollection: (collection) => run('collections', 'readwrite', (tx) => tx.objectStore('collections').put(collection)),
  deleteCollection: (id, updatedBooks) =>
    run(['collections', 'books'], 'readwrite', (tx) => {
      tx.objectStore('collections').delete(id);
      for (const book of updatedBooks) tx.objectStore('books').put(book);
    }),
  getAnalysis: (key) => run('analysis', 'readonly', (tx) => tx.objectStore('analysis').get(key)),
  putAnalysis: (key, value) => run('analysis', 'readwrite', (tx) => tx.objectStore('analysis').put(value, key)),
};
