/**
 * Notes' MCP prompts, which Claude Code shows as slash commands and Claude
 * Desktop and claude.ai offer from the connector menu, and the standing
 * instruction they carry.
 *
 * Connecting Notes is not enough: an assistant only reaches for it when the
 * person names a note or a notebook. What makes it keep what is worth keeping,
 * look in the notes before answering and use the note of the day, on its own,
 * is an instruction saved in its own memory or instructions. setup_notes asks
 * it to save that one, as Tasks' setup_tasks and Next's setup_next do.
 *
 * It names Notes, not its tools: each tool's description already says when it
 * is used, and Cronum Work's four modules' instructions together have to fit in
 * the 1,500 characters ChatGPT keeps.
 *
 * One line per point, unwrapped: Settings shows it to be pasted by hand
 * (`settings.mcp.standingText` in public/i18n, which the smoke test keeps equal
 * to this in en.json), and a hard-wrapped line breaks badly on a phone. The
 * prompt of Cronum Work (its /api/ai-instruction, which cronumstudio.com/work/
 * shows) is made of these lines, read from the catalogs.
 */
export const STANDING_INSTRUCTION = [
  '- When I ask you to write down something that is more than a task (minutes, ideas, decisions), keep '
    + 'it in Notes, in the notebook that fits.',
  '- When I ask about something I may have noted, look in Notes first and tell me which note it comes '
    + "from. For the day's log, use today's note.",
  '- If a tool returns options because a name is ambiguous, ask me which one.',
].join('\n');

const PROMPTS = [
  {
    name: 'setup_notes',
    title: 'Always use Notes',
    description: 'Asks the AI to save, with your permission, a standing instruction to use your '
      + 'notes in Notes on its own in every future session.',
    arguments: [],
    text: () => [
      'I want you to use Notes, my notebook, on your own from now on, also in future sessions.',
      '',
      'If you can keep persistent memory or instructions (a memory, a CLAUDE.md, custom',
      'instructions…), save this instruction there, translated into my language. Show it to me',
      'first and save it only when I confirm. If an instruction about Notes is already saved,',
      'update it instead of adding a second one.',
      '',
      STANDING_INSTRUCTION,
      '',
      'If you cannot keep anything between sessions, say so and tell me where I can paste it',
      'myself (for example, the project or personal instructions of my AI client).',
    ].join('\n'),
  },
];

/** What the suite's MCP transport asks for: the list, and one with its arguments filled in. */
export const prompts = {
  list: () => PROMPTS.map(({ name, title, description, arguments: args }) => ({
    name, title, description, arguments: args,
  })),
  get(name, args = {}) {
    const prompt = PROMPTS.find((p) => p.name === name);
    if (!prompt) return null;
    const clean = Object.fromEntries(Object.entries(args || {})
      .map(([k, v]) => [k, String(v ?? '').trim().slice(0, 120)]).filter(([, v]) => v));
    return {
      description: prompt.description,
      messages: [{ role: 'user', content: { type: 'text', text: prompt.text(clean) } }],
    };
  },
};
