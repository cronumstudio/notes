/**
 * What Settings shows of Notes under Your AI, and where its website is: the same on its own and in
 * Cronum Work, where every module's are listed together. The page passes these to the kit
 * (settings.js) and server/module.js declares them to the host. Keys of the catalogs.
 *
 * The instruction to paste into the assistant's own instructions: connecting Notes is not enough,
 * an assistant only reaches for it when a note is named. Its English text is STANDING_INSTRUCTION
 * in server/mcp-prompts.js; the smoke test keeps them equal.
 *
 * Under it, what to say to the assistant (STANDING_MORE). The prompt that saves the instruction is
 * Cronum Work's, one for every module.
 */
const EXAMPLES = ['meeting', 'idea', 'search', 'journal', 'template', 'agent'];

export const STANDING = 'settings.mcp.standingText';

export const STANDING_MORE = Object.freeze([
  'settings.mcp.examplesTitle',
  ...EXAMPLES.map((k) => [`settings.mcp.examples.${k}`, `settings.mcp.examples.${k}Ask`]),
]);

export const SITE = 'https://cronumstudio.com/work/notes/';
