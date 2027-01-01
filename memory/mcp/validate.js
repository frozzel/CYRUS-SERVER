// Checks tool input against its schema before it reaches the database. Types
// matter: an object where text is expected could otherwise act as a query.
const { MemoryError } = require('../services/errors');

const isType = {
  string: (v) => typeof v === 'string',
  boolean: (v) => typeof v === 'boolean',
  integer: (v) => Number.isInteger(v),
  number: (v) => Number.isFinite(v),
  array: (v) => Array.isArray(v),
  object: (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
};

function validate(schema, value, name = 'input') {
  if (!isType[schema.type](value)) throw new MemoryError(`${name} must be ${schema.type === 'string' ? 'text' : `a valid ${schema.type}`}.`);
  if (schema.enum && !schema.enum.includes(value)) throw new MemoryError(`${name} must be one of: ${schema.enum.join(', ')}.`);
  if (schema.type === 'array') value.forEach((item, i) => validate(schema.items, item, `${name}[${i}]`));
  if (schema.type === 'object') {
    for (const field of schema.required || []) if (value[field] === undefined) throw new MemoryError(`${name} needs "${field}".`);
    for (const [field, item] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties, field)) throw new MemoryError(`${name} has an unknown field "${field}".`);
      validate(schema.properties[field], item, field);
    }
  }
  return value;
}

module.exports = { validate };
