// SPDX-License-Identifier: Apache-2.0
// pdf.js suppose ces fonctions présentes, même dans sa version « legacy » : les WebView
// d'Android pas tout à fait à jour ne les ont pas encore.
if (!Promise.withResolvers) {
  Promise.withResolvers = function withResolvers() {
    let resolve;
    let reject;
    const promise = new this((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
}
