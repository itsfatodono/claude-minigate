'use strict';

// A JSON object in the narrow sense: not null and not an array.
function isJsonObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

module.exports = { isJsonObject };
