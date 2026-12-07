import { copyFile, mkdir, writeFile } from 'node:fs/promises';

const clientId = process.env.WORKBOARD_GOOGLE_CLIENT_ID;
const projectNumber = process.env.WORKBOARD_GOOGLE_PROJECT_NUMBER;
const pickerApiKey = process.env.WORKBOARD_PICKER_BROWSER_KEY;
const sheetFingerprint = process.env.WORKBOARD_SHEET_FINGERPRINT;

if (!/^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(clientId ?? '') ||
    !/^\d+$/.test(projectNumber ?? '') ||
    !clientId.startsWith(projectNumber + '-') ||
    !/^AIza[0-9A-Za-z_-]{35}$/.test(pickerApiKey ?? '') ||
    !/^[a-f0-9]{64}$/.test(sheetFingerprint ?? '')) {
  throw Error('GitHub Pages Google browser configuration is missing or invalid.');
}

const output = '.pages';
const files = ['index.html', 'team.html', 'team.css', 'team.mjs', 'sheets-store.mjs'];
await mkdir(output, { recursive: true });
await Promise.all(files.map(file => copyFile(file, output + '/' + file)));
await writeFile(output + '/google-config.mjs',
  'export const googleConfig = ' + JSON.stringify({ clientId, projectNumber, pickerApiKey, sheetFingerprint }) + ';\n');
