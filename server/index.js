/**
 * Notes' server: the suite's (suite/app.js) with Notes' routes, MCP tools and
 * pages. createApp dispatches in the suite's order — security headers, the
 * check against cross-site writes, /health and /version, /mcp, the suite's API
 * and Notes', sign-in with WorkOS or the built-in OAuth, then the PWA's files —
 * and takes care of the first administrator, the periodic clean-ups, hot
 * reload (HOT_RELOAD=true) and an orderly shutdown.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { suite } from './platform.js';
import { createApp } from './suite/app.js';
import { createModule } from './module.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const parts = createModule();

createApp({
  suite,
  // Its pages, routes, MCP, how the browser sees an account and its data (module.js),
  // the same a host takes when Notes is one of its modules.
  ...parts,
  // Hot reload watches server/, suite-core included.
  watchRoot: HERE,
}).listen();
