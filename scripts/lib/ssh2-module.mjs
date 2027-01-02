/**
 * `ssh2` made fit for main's bundle, which is one ES module.
 *
 * Three of its files name `__dirname`, for a Windows agent's helper and a
 * WebAssembly file it carries inline; nothing here uses either, and Node
 * refuses to start an ES module that names it beside a top-level await
 * (2027-01-02: types, tests and the build all passed, and the client did not
 * start). Two more ask for native parts it does without, which a machine that
 * built them would otherwise put in the bundle.
 */
const SSH2 = /[\\/]node_modules[\\/]ssh2[\\/]lib[\\/]/;
const NATIVE = /require\('(?:cpu-features|[^']+\.node)'\)(?:\(\))?/g;

/** The Vite plugin: run before the CommonJS one, which would read the requires first. */
export function ssh2Plugin() {
  return {
    name: 'mudengine-ssh2-module',
    enforce: 'pre',
    transform(code, id) {
      if (!SSH2.test(id)) return null;
      return { code: code.replace(NATIVE, 'undefined').replaceAll('__dirname', "'.'"), map: null };
    },
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === 'chunk' && /\b__dirname\b/.test(chunk.code))
          this.error(
            `${chunk.fileName} names __dirname, so Node would not start it as an ES module.`
          );
      }
    }
  };
}
