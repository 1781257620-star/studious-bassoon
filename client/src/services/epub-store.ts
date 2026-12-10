import type { Book, Chapter } from '@client/src/types/book';

interface ImportedBook {
  book: Book;
  chapters: Chapter[];
}

function openLibrary(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('ai-reader-epub', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('books', { keyPath: 'book.id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction<T>(
  mode: IDBTransactionMode,
  issue: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const library = await openLibrary();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = library.transaction('books', mode);
      const request = issue(tx.objectStore('books'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(request.error || tx.error || new Error('EPUB 存储失败'));
    });
  } finally {
    library.close();
  }
}

export const epubStore = {
  list: (): Promise<ImportedBook[]> => transaction('readonly', (store) => store.getAll()),
  get: (id: string): Promise<ImportedBook | undefined> => transaction('readonly', (store) => store.get(id)),
  add: (record: ImportedBook) => transaction('readwrite', (store) => store.add(record)),
  remove: (id: string) => transaction('readwrite', (store) => store.delete(id)),
  clear: () => transaction('readwrite', (store) => store.clear()),
  async update(id: string, patch: Partial<Book>): Promise<Book | undefined> {
    let book: Book | undefined;
    await transaction('readwrite', (store) => {
      const request: IDBRequest<ImportedBook | undefined> = store.get(id);
      request.onsuccess = () => {
        if (!request.result) return;
        book = { ...request.result.book, ...patch, id };
        store.put({ ...request.result, book });
      };
      return request;
    });
    return book;
  },
};
