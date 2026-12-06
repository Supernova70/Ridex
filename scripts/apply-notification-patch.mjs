/** Apply the maintained patch on npm installs; pnpm applies it itself. */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
import { relative, sep } from 'node:path';
const cwd = fileURLToPath(new URL('../', import.meta.url));
const target = relative(cwd, realpathSync(new URL('../node_modules/expo-android-notification-listener-service', import.meta.url))).split(sep).join('/');
if (target.startsWith('../') || target.startsWith('/')) throw new Error('Notification dependency must resolve inside the project');
const args = ['--ignore-whitespace',`--directory=${target}`,'patches/expo-android-notification-listener-service@1.1.0.patch'];
const run = extra => spawnSync('git',['apply',...extra,...args],{cwd,encoding:'utf8',windowsHide:true});
if (run(['--reverse','--check']).status === 0) {
  console.log('Notification bridge patch already applied');
} else {
  const check = run(['--check']);
  if (check.status !== 0) {
    console.error('Notification patch does not match installed dependency:',check.error ?? check.stderr);
    process.exit(1);
  }
  const apply = run([]);
  if (apply.status !== 0) { console.error(apply.error ?? apply.stderr); process.exit(1); }
  console.log('Notification bridge patch applied');
}
