import { isDeepStrictEqual } from 'node:util';

export function short(value, max = 400) {
  let text;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (text === undefined) text = String(value);
  return text.length > max ? `${text.slice(0, max)}… (${text.length} chars)` : text;
}

export function eq(actual, expected, label) {
  if (!Object.is(actual, expected)) {
    throw new Error(`${label}: expected ${short(expected)}, actual ${short(actual)}`);
  }
}

export function deepEq(actual, expected, label) {
  if (!isDeepStrictEqual(actual, expected)) {
    throw new Error(`${label}: expected ${short(expected, 1200)}, actual ${short(actual, 1200)}`);
  }
}

export function ok(condition, message) {
  if (!condition) throw new Error(message);
}

export function includes(haystack, needle, label) {
  if (!String(haystack).includes(needle)) {
    throw new Error(`${label}: expected to include ${short(needle)}; actual ${short(haystack, 900)}`);
  }
}

export function matches(value, pattern, label) {
  const re = new RegExp(pattern.source, pattern.flags.replace('g', ''));
  if (!re.test(String(value))) {
    throw new Error(`${label}: expected match ${re}; actual ${short(value, 900)}`);
  }
}

export function createReporter() {
  const results = [];
  const notes = [];

  function record(status, name, detail) {
    results.push({ status, name, detail: detail ? short(detail, 1500) : undefined });
    if (status === 'pass') {
      console.log(`PASS  ${name}${detail ? ` (${short(detail, 220)})` : ''}`);
    } else {
      console.log(`FAIL  ${name}`);
      if (detail) console.log(`      ↳ ${String(detail).split('\n').join('\n        ')}`);
    }
  }

  return {
    results,
    notes,
    pass(name, detail) { record('pass', name, detail); },
    fail(name, detail) { record('fail', name, detail); },
    note(message) { notes.push(message); console.log(`NOTE  ${message}`); },
    async check(name, fn) {
      try {
        const detail = await fn();
        record('pass', name, typeof detail === 'string' ? detail : undefined);
        return true;
      } catch (err) {
        record('fail', name, err?.message ?? String(err));
        return false;
      }
    },
    counts() {
      const passed = results.filter((r) => r.status === 'pass').length;
      const failed = results.filter((r) => r.status === 'fail').length;
      return { passed, failed, total: results.length };
    },
    summary() {
      const { passed, failed, total } = this.counts();
      console.log('');
      if (failed > 0) {
        console.log('Failed checks:');
        for (const r of results.filter((x) => x.status === 'fail')) console.log(`  - ${r.name}`);
      }
      if (notes.length > 0) {
        console.log('Notes:');
        for (const n of notes) console.log(`  - ${n}`);
      }
      console.log(`=== SUMMARY: ${passed} passed, ${failed} failed, ${total} total ===`);
      return { passed, failed, total };
    },
  };
}
