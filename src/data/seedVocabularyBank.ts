import type { VocabularyEntry } from '../types/kamus';
import { SEED_VOCAB_SYNONYMS } from './seedVocabSynonyms';
import { SEED_VOCAB_ANTONYMS } from './seedVocabAntonyms';
import { SEED_VOCAB_PROVERBS } from './seedVocabProverbs';
import { SEED_VOCAB_IDIOMS } from './seedVocabIdioms';

export {
  SEED_VOCAB_SYNONYMS,
  SEED_VOCAB_ANTONYMS,
  SEED_VOCAB_PROVERBS,
  SEED_VOCAB_IDIOMS,
};

export const SEED_VOCABULARY_BANK: VocabularyEntry[] = [
  ...SEED_VOCAB_SYNONYMS,
  ...SEED_VOCAB_ANTONYMS,
  ...SEED_VOCAB_PROVERBS,
  ...SEED_VOCAB_IDIOMS,
];
