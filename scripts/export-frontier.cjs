'use strict';
// Keep one implementation in lib/. Materialize a self-contained CLI only on request.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const command = 'bin/frontier-autopilot.cjs';
const test = 'tests/frontier-autopilot.test.cjs';
const files = [
  command, test,
  'lib/adk-export.cjs', 'lib/blast-radar.cjs', 'lib/claim-provenance.cjs',
  'lib/frontier-audit.cjs', 'lib/gepa-reflect.cjs', 'lib/holdout-generator.cjs',
  'lib/midtask-pivot.cjs', 'lib/quota-telemetry.cjs', 'lib/redteam-fuzzer.cjs',
  'lib/resume-checkpoint.cjs', 'lib/scar-ledger.cjs', 'lib/tool-discovery.cjs',
  'templates/agents/builder.md', 'templates/agents/coordinator.md',
  'templates/agents/researcher.md', 'templates/agents/verifier.md',
  'examples/frontier/schedule.txt', 'examples/frontier/accepted.md',
  'examples/frontier/outdated.md', 'examples/frontier/receipt.txt'
];

function read(relative) {
  let source = root;
  for (const part of relative.split('/')) {
    source = path.join(source, part);
    if (fs.lstatSync(source).isSymbolicLink()) throw Error('Cannot export a linked source: ' + relative);
  }
  if (!fs.statSync(source).isFile()) throw Error('Expected a regular file: ' + relative);
  return fs.readFileSync(source);
}

function exportKit(destination) {
  if (!destination || !destination.trim()) throw Error('Specify one new destination directory.');
  const target = path.resolve(destination);
  const pkg = {
    name: 'frontier-prompting-autopilot-kit',
    version: '1.0.0',
    description: 'Check a prompt, a source citation or a saved handoff locally.',
    license: 'MIT',
    main: './lib/frontier-audit.cjs',
    bin: { 'frontier-autopilot': './' + command },
    scripts: {
      test: 'node --test ' + test,
      demo: 'node ' + command + ' demo',
      verify: 'node ' + command + ' verify'
    },
    engines: { node: '>=20.0.0' }
  };

  // Validate every input before creating a directory. No directory walk, network or local project state.
  const contents = new Map(files.map(file => [file, read(file)]));
  contents.set('LICENSE', read('LICENSE.frontier'));
  contents.set('LICENSE.genesis', read('LICENSE'));
  contents.set('README.md', read('frontier.md'));
  contents.set('package.json', JSON.stringify(pkg, null, 2) + '\n');
  fs.mkdirSync(target); // EEXIST is deliberate, including for empty directories.
  for (const [name, bytes] of contents) {
    const output = path.join(target, name);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, bytes, { flag: 'wx', mode: name === command ? 0o755 : 0o644 });
  }
  return { package: pkg.name, version: pkg.version, files: contents.size };
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw Error('Usage: node scripts/export-frontier.cjs <new-directory>');
    console.log(JSON.stringify(exportKit(process.argv[2])));
  } catch (error) {
    console.error(error.code === 'EEXIST' ? 'Destination already exists. Choose a new directory.' : error.message);
    process.exitCode = 1;
  }
}

module.exports = { exportKit };
