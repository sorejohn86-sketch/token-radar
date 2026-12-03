// Token Radar — the entry point (Node 22, standard library only).
//
// What this program does, in order:
//   1. Read the sealed snapshot — /input/snapshot.json by default, or the
//      file or directory named by --input.
//   2. Score every pre-token protocol with the radar-2 model in lib/model.ts
//      and write the ranked board to board.json.
//   3. Write data.js, the same board in the compact form the dashboard
//      reads, and copy dashboard/ and screenshots/ alongside it.
//   4. Write dossier.json last, with the vendored make.fun library, so the
//      judge can read the entry from one summary file.
//
// The dashboard is a static page: no framework, no network. It reads
// data.js, which this program writes from the very same board.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

/** The directory this file lives in, for finding dashboard/ and screenshots/. */
const repoRoot = fileURLToPath(new URL('.', import.meta.url));

/** Caps the scorer enforces on its own output: text, then screenshots. */
const TEXT_MAX_BYTES = 65_536;
const SHOT_LIMITS = { max: 4, max_bytes: 524_288 };

/** A screenshot name: letters, digits and . _ -, 1 to 128 characters. */
const SHOT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** Read `--name <value>` (or `--name=<value>`) from the arguments, else the fallback. */
function flagValue(name: string, fallback: string): string {
  const argv = process.argv;
  const at = argv.indexOf('--' + name);
  if (at >= 0 && at + 1 < argv.length) return argv[at + 1]!;
  const joined = argv.find((a) => a.startsWith('--' + name + '='));
  if (joined === undefined) return fallback;
  return joined.slice(name.length + 3);
}

/** Fail with a message on stderr and exit code 2: bad input, not bad data. */
function failUsage(message: string): never {
  process.stderr.write('token radar: ' + message + '\n');
  process.exit(2);
}

/** Resolve the snapshot path: a .json file directly, else snapshot.json inside a directory. */
function snapshotPath(): string {
  const given = flagValue('input', '/input');
  return given.endsWith('.json') ? given : join(given, 'snapshot.json');
}

const inputFile = snapshotPath();
if (!existsSync(inputFile)) {
  failUsage('no snapshot at ' + inputFile + ': pass --input <snapshot.json|directory> or mount the sealed /input');
}
const outDir = flagValue('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const problem = boardIssue(board, snapshot);
if (problem !== null) {
  process.stderr.write('token radar: the model wrote a board the gate refuses: ' + problem + '\n');
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), JSON.stringify({ rows: board }) + '\n');
writeFileSync(join(outDir, 'data.js'), dataScript(radar));

/**
 * Copy one directory's regular files into `to`, skipping dotfiles, and
 * return the names copied. A missing source directory copies nothing.
 */
function copyDirFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyDirFiles(join(repoRoot, 'dashboard'), join(outDir, 'dashboard'));
const shots = copyDirFiles(join(repoRoot, 'screenshots'), join(outDir, 'screenshots'));
if (shots.length < 3) {
  const word = shots.length === 1 ? 'image' : 'images';
  process.stderr.write('token radar: screenshots/ holds ' + shots.length + ' ' + word + ': hand in 3, the board, a detail view and a filtered view\n');
  process.exit(1);
}
for (const name of shots) {
  if (!SHOT_NAME.test(name)) {
    process.stderr.write('token radar: screenshots/' + name + ': a name is letters, digits and . _ -, 1 to 128 characters\n');
    process.exit(1);
  }
}

// The dossier is written last: the scorer rebuilds it from this /output and
// compares the bytes, so it must see the finished dashboard and screenshots.
writeFileSync(
  join(outDir, 'dossier.json'),
  buildDossier(outDir, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SHOT_LIMITS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }),
);

process.stdout.write(
  'token radar: ' + snapshot.protocols.length + ' protocols, ' + snapshot.watchlist.length + ' on the watchlist, ' + board.length + ' rows scored (' + radar.early_size + ' early, ' + radar.live_size + ' live set aside)\n' +
    'token radar: wrote ' + join(outDir, 'board.json') + ', ' + join(outDir, 'data.js') + ', ' + join(outDir, 'dashboard') + ' (3 files), ' + join(outDir, 'screenshots') + ' (' + shots.length + ' images) and ' + join(outDir, 'dossier.json') + '\n',
);
