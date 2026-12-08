/**
 * Translations on the server (the OAuth consent screen, error sentences): the
 * suite's, the same for every app, over the public/i18n/<lang>.json files the
 * browser gets (suite-core i18n.js, appTexts).
 */
import { appTexts } from './suite/i18n.js';

export const {
  translator, userLanguage, languageFor, textsFor, errorSentence,
} = appTexts(new URL('../public/i18n/', import.meta.url));
