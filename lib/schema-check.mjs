// Minimal JSON Schema checker (the subset of draft 2020-12 the repo's schemas use), with readable
// "path: message" errors. Shared by the program and rig validators, in Node and in the browser.
// Supports: $ref (#/...), type (incl. arrays and "integer"), enum, const, minimum, maximum,
// exclusiveMinimum, minLength, maxLength, pattern, minItems, maxItems, items, prefixItems,
// required, properties, additionalProperties, propertyNames, oneOf.

/** Returns the errors of value against schema (empty when valid). */
export function checkSchema(value, schema) {
  const resolve = ref => {
    if (!ref.startsWith('#/')) throw new Error(`unsupported $ref ${ref}`);
    return ref.slice(2).split('/').reduce((o, k) => o[k], schema);
  };
  const typeOf = v =>
    v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v;
  const isType = (v, t) => (t === 'number' ? typeof v === 'number' && Number.isFinite(v) : typeOf(v) === t);

  /** Returns a list of "path: message" errors for value v against schema s. */
  function check(v, s, path, out) {
    if (s.$ref) return check(v, { ...resolve(s.$ref), ...s, $ref: undefined }, path, out);
    if (s.oneOf) return checkOneOf(v, s.oneOf, path, out);
    if (s.type) {
      const types = [].concat(s.type);
      if (!types.some(t => isType(v, t))) return out.push(`${path}: must be ${types.join(' or ')}, got ${typeOf(v)}`);
    }
    if (s.const !== undefined && v !== s.const) out.push(`${path}: must be ${JSON.stringify(s.const)}`);
    if (s.enum && !s.enum.includes(v)) out.push(`${path}: must be one of ${s.enum.map(e => JSON.stringify(e)).join(', ')}`);
    if (typeof v === 'number') {
      if (s.minimum !== undefined && v < s.minimum) out.push(`${path}: must be >= ${s.minimum}`);
      if (s.maximum !== undefined && v > s.maximum) out.push(`${path}: must be <= ${s.maximum}`);
      if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) out.push(`${path}: must be > ${s.exclusiveMinimum}`);
    }
    if (typeof v === 'string') {
      if (s.minLength !== undefined && v.length < s.minLength) out.push(`${path}: must have at least ${s.minLength} characters`);
      if (s.maxLength !== undefined && v.length > s.maxLength) out.push(`${path}: must have at most ${s.maxLength} characters`);
      if (s.pattern && !new RegExp(s.pattern).test(v)) out.push(`${path}: must match ${s.pattern}`);
    }
    if (Array.isArray(v)) {
      if (s.minItems !== undefined && v.length < s.minItems) out.push(`${path}: needs at least ${s.minItems} items`);
      if (s.maxItems !== undefined && v.length > s.maxItems) out.push(`${path}: allows at most ${s.maxItems} items`);
      v.forEach((x, i) => {
        const item = s.prefixItems?.[i] ?? (s.prefixItems ? undefined : s.items);
        if (item) check(x, item, `${path}[${i}]`, out);
      });
    }
    if (typeOf(v) === 'object') {
      for (const r of s.required ?? []) if (!(r in v)) out.push(`${path}: missing "${r}"`);
      for (const [k, x] of Object.entries(v)) {
        if (s.propertyNames) check(k, s.propertyNames, `${path}.${k} (name)`, out);
        if (s.properties?.[k]) check(x, s.properties[k], `${path}.${k}`, out);
        else if (s.additionalProperties === false) out.push(`${path}: unknown property "${k}"`);
        else if (typeof s.additionalProperties === 'object') check(x, s.additionalProperties, `${path}.${k}`, out);
      }
    }
    return out;
  }

  /** oneOf with readable errors: report the branch whose required keys are present. */
  function checkOneOf(v, branches, path, out) {
    const results = branches.map(b => check(v, b, path, []));
    const ok = results.filter(r => r.length === 0).length;
    if (ok === 1) return out;
    const own = branches.map(b => (b.$ref ? resolve(b.$ref) : b));
    const matching = own.map((b, i) => (typeOf(v) === 'object' && (b.required ?? []).every(k => k in v) ? i : -1)).filter(i => i >= 0);
    if (matching.length === 1) return out.push(...results[matching[0]]);
    const kinds = own.map(b => (b.required ?? []).filter(k => k !== 'name').join('/')).join(', ');
    out.push(`${path}: needs exactly one of ${kinds}`);
    return out;
  }

  return check(value, schema, '$', []);
}
