(function (root) {
'use strict';

let databasePromise = null;
function openDatabase() {
  if (!root.indexedDB) return Promise.reject(new Error('IndexedDB tidak tersedia di browser ini'));
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = root.indexedDB.open('vpsacc-copilot-file-cache', 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('images')) {
          database.createObjectStore('images', { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('gagal membuka cache gambar'));
    }).catch(error => {
      databasePromise = null;
      throw error;
    });
  }
  return databasePromise;
}

function request(operation) {
  return openDatabase().then(database => new Promise((resolve, reject) => {
    const transaction = database.transaction('images', operation.mode);
    const result = operation.run(transaction.objectStore('images'));
    transaction.oncomplete = () => resolve(result && result.result);
    transaction.onerror = () => reject(transaction.error || new Error('gagal mengakses cache gambar'));
    transaction.onabort = () => reject(transaction.error || new Error('akses cache gambar dibatalkan'));
  }));
}

root.CopilotFileCache = {
  get(id) {
    return request({ mode: 'readonly', run: store => store.get(id) });
  },
  put(file) {
    return request({ mode: 'readwrite', run: store => store.put(file) });
  },
  remove(id) {
    return request({ mode: 'readwrite', run: store => store.delete(id) });
  }
};
})(window);
