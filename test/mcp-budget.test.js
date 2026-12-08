/**
 * What Notes's tools cost every conversation: `tools/list` goes whole into the assistant's
 * context on most clients (claude.ai, ChatGPT), each time. Each long parameter description is said
 * in full once and by its first sentence after (suite-core mcp-kit.js, trimRepeats), and this
 * fails when the list grows past its budget: a new tool or a longer description is then a
 * decision, with the budget raised in the same change, not an accident.
 *
 * And the list is the same wherever it is served: on its own (/mcp, createApp) and in Cronum
 * Work's host (suite-core host.js hostMcp, which takes the module's tools as they are and puts
 * `notes_` before their names).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Importing the module opens its database: a temporary one, never the project's data/.
process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'notes-budget-'));
const { createModule } = await import('../server/module.js');
const { hostMcp } = await import('../server/suite/host.js');
const { toolsListSize, trimRepeats } = await import('../server/suite/mcp-kit.js');

// The characters of tools/list in 0.60.0 (19 541), and 18 403 in 0.89.4, with shorter texts so that Cronum
// Work's whole list fits in 45 500; with a little room for a fix. 18 950: measured 18 861 with
// suite-core 0.294.0, whose shared MCP texts grew; raised, not trimmed.
const BUDGET = 18_950;

const { mcp } = createModule();

test('tools/list stays within its budget', () => {
  const size = toolsListSize(mcp.tools);
  assert.ok(size <= BUDGET, `tools/list takes ${size} characters, over the budget of ${BUDGET}: shorten what was added, or raise BUDGET on purpose`);
});

test('each long parameter description is said in full only once', () => {
  assert.equal(toolsListSize(trimRepeats(mcp.tools)), toolsListSize(mcp.tools));
});

test("Cronum Work's host announces the same tools, with the module's prefix", () => {
  const host = hostMcp({ modules: [{ mount: 'notes', parts: { mcp } }] });
  const announced = (t) => ({ description: t.description, inputSchema: t.inputSchema, annotations: t.annotations });
  const own = host.tools.filter((t) => t.module === 'notes');
  assert.deepEqual(own.map((t) => t.name), mcp.tools.map((t) => `notes_${t.name}`));
  assert.deepEqual(own.map(announced), mcp.tools.map(announced));
});

// What reaches outside Cronum Work is said by openWorldHint, which the connector directories (Claude,
// ChatGPT) check: a download from a link, and an invitation emailed to the address the tool is given,
// as Projects' and Next's share_project. Cronum Work's docs/directory-listing.md names them too.
// tag_note takes tags off or replaces them all (mode remove, set): the directories (ChatGPT's) flag it
// if it is not destructive. Idempotent all the same: the same tags twice leave the note as it was.
test('tag_note is destructive, so clients ask before they run it', () => {
  const t = mcp.tools.find((x) => x.name === 'tag_note');
  assert.deepEqual({ ...t.annotations },
    { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
});

test('the tools that reach outside Cronum Work say so, and only they', () => {
  const outside = mcp.tools.filter((t) => t.annotations?.openWorldHint === true).map((t) => t.name).sort();
  assert.deepEqual(outside, ['attach_to_note', 'share_group', 'share_note', 'share_notebook']);
  for (const t of mcp.tools) assert.equal(typeof t.annotations?.openWorldHint, 'boolean', t.name);
});
