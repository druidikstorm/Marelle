// SPDX-License-Identifier: Apache-2.0
/* unRAR — Alexander Roshal
   2. UnRAR source code may be used in any software to handle
      RAR archives without limitations free of charge, but cannot be
      used to develop RAR (WinRAR) compatible archiver and to
      re-create RAR compression algorithm, which is proprietary.
      Distribution of modified UnRAR source code in separate form
      or as a part of other software is permitted, provided that
      full text of this paragraph, starting from "UnRAR source code"
      words, is included in license, or in documentation if license
      is not available, and in source code comments of resulting package.
*/
// Le décodage RAR occupe le processeur : il tourne à part pour ne jamais figer le lecteur.
import unrarFactory from '../../vendor/unrar/unrar.js';
import { ExtractorData } from '../../vendor/unrar/ExtractorData.js';

let unrar = null;
let extractor = null;

async function setup(buffer) {
  if (!unrar) {
    const wasm = await fetch(new URL('../../vendor/unrar/unrar.wasm', import.meta.url));
    unrar = await unrarFactory({ wasmBinary: await wasm.arrayBuffer() });
  }
  extractor = new ExtractorData(unrar, buffer, '');
  unrar.extractor = extractor;
}

self.onmessage = async ({ data }) => {
  const { id, op } = data;
  try {
    if (op === 'open') {
      await setup(data.buffer);
      const { fileHeaders } = extractor.getFileList();
      const names = [];
      for (const header of fileHeaders) {
        if (header.flags.encrypted) throw new Error('err.password');
        if (!header.flags.directory) names.push(header.name);
      }
      self.postMessage({ id, names });
    } else if (op === 'read') {
      const { files } = extractor.extract({ files: [data.name] });
      let bytes = null;
      for (const file of files) {
        if (file.extraction) bytes = file.extraction;
      }
      if (!bytes) throw Object.assign(new Error('err.pageMissing'), { params: { name: data.name } });
      const copy = bytes.slice();
      self.postMessage({ id, bytes: copy }, [copy.buffer]);
    }
  } catch (error) {
    const message = typeof error === 'string' ? error : error && (error.message || error.reason);
    self.postMessage({ id, error: String(message || 'err.rar'), params: error && error.params });
  }
};
