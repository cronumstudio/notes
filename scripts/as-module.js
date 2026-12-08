/**
 * Notes as a module of a host (suite-core host.js), the way the app that brings
 * the suite's apps together runs it: Notes at /notes/, and the host's database,
 * sign-in and /admin at the root. For test/host.test.js, and to try it by hand:
 *
 *   PORT=3472 DATA_DIR=./data-host ADMIN_PASSWORD=… node scripts/as-module.js
 *
 * The host here is a bare one, only for this: it has no pages of its own, so /
 * opens Notes.
 */
import { createHost } from '../server/suite/host.js';

const host = await createHost({
  config: {
    app: { id: 'host', name: 'Host', port: 3472, languages: ['en', 'es', 'fr', 'de', 'it'] },
    // What Notes uses that is one for the whole host: notices on people's devices (push), as in
    // Cronum Work. Its live channel is its own, at /notes/api/events.
    modules: { live: true, push: true },
  },
  modules: [{ mount: 'notes', entry: new URL('../server/module.js', import.meta.url) }],
});
await host.listen();
