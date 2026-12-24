// Run by "npm version": copies the new version from package.json into the card.
import { readFileSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const file = 'dist/ha-battery-status-card.js';
writeFileSync(file, readFileSync(file, 'utf8').replace(/^const VERSION = '.*';/m, `const VERSION = '${version}';`));
