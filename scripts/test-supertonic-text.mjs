import test from 'node:test';
import assert from 'node:assert/strict';

const t = await import('../src/lib/voice/supertonic-text.ts');

test('text is normalised, ends with punctuation and is wrapped in the language tag', () => {
  assert.equal(t.preprocessSupertonicText('  Olá   mundo ', 'pt'), '<pt>Ola\u0301 mundo.</pt>'.normalize('NFKD'));
  assert.equal(t.preprocessSupertonicText('Pronto! \u{1F600}', 'pt'), '<pt>Pronto!</pt>');
  assert.equal(t.preprocessSupertonicText('a \u2014 b , c', 'en'), '<en>a - b, c.</en>');
});

test('ids come from the indexer and unknown characters are dropped', () => {
  const indexer = []; indexer[97] = 5; indexer[98] = -1; indexer[99] = 7;
  assert.deepEqual(t.supertonicTextIds('abc', indexer), [5, 7]);
});

test('chunks respect sentence boundaries, the length limit and abbreviations', () => {
  assert.deepEqual(t.chunkSupertonicText('Um. Dois. Tres.', 300), ['Um. Dois. Tres.']);
  assert.deepEqual(t.chunkSupertonicText('Aaaa bbb. Cccc ddd.', 12), ['Aaaa bbb.', 'Cccc ddd.']);
  assert.deepEqual(t.chunkSupertonicText('Fale com o Dr. Silva hoje. Obrigado.', 25), ['Fale com o Dr. Silva hoje.', 'Obrigado.']);
  assert.deepEqual(t.chunkSupertonicText('Linha um.\n\nLinha dois.', 300), ['Linha um.', 'Linha dois.']);
});
