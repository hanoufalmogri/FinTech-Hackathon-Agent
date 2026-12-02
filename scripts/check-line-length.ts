/**
 * Fails when a tracked source, test, script, workflow or Markdown file has a line longer
 * than 100 characters. JSON data (official challenge text, rubric anchors), the lockfile
 * and CSV fixtures are excluded because their long lines are data, not code.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const LIMIT = 100;
const CHECKED = /\.(?:ts|js|md|ya?ml)$/u;

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
  encoding: 'utf8',
})
  .split('\n')
  .filter((file) => CHECKED.test(file));

const failures: string[] = [];
for (const file of files) {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; // deleted, not committed
    throw error;
  }
  text.split('\n').forEach((line, i) => {
    if (line.length > LIMIT) failures.push(`${file}:${String(i + 1)} (${String(line.length)})`);
  });
}

if (failures.length) {
  console.error(`Lines over ${String(LIMIT)} characters:\n${failures.join('\n')}`);
  process.exit(1);
}
console.log(`Line length OK (${String(files.length)} files, limit ${String(LIMIT)}).`);
