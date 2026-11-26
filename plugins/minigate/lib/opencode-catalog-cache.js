'use strict';

// The Router's view of OpenCode Go's Catalog: a model's entry without asking
// OpenCode Go on every request.
const MAX_AGE_MS = 60 * 60 * 1000;
// After a failed read, OpenCode Go is not asked again before this.
const RETRY_MS = 60 * 1000;

function createOpenCodeCatalogCache(catalog) {
  let reading = null;
  let retryAt = 0;

  async function models() {
    const copy = catalog.readCopy();
    if (copy && Date.now() - copy.readAt < MAX_AGE_MS) return copy.models;
    if (Date.now() < retryAt) return copy?.models ?? null;
    const failed = (message) => {
      console.error(`minigate: ${message}`);
      retryAt = Date.now() + RETRY_MS;
    };
    reading ??= catalog.read()
      .then(({ models: read, copyReason }) => {
        if (copyReason) failed(copyReason);
        return read;
      }, (error) => {
        failed(error.message);
        return null;
      })
      .finally(() => { reading = null; });
    return reading;
  }

  return {
    async find(model) {
      return (await models())?.get(model.nativeModel) ?? null;
    },
  };
}

module.exports = { createOpenCodeCatalogCache };
