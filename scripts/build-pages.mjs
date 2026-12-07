import { copyFile, mkdir, writeFile } from 'node:fs/promises';

const output = '.pages';
const internalUrl = process.env.WORKBOARD_INTERNAL_WEBAPP_URL;

if (internalUrl) {
  if (!/^https:\/\/script\.google\.com\/a\/macros\/evmodu\.kr\/s\/[A-Za-z0-9_-]+\/exec$/.test(internalUrl)) {
    throw Error('The company workboard URL must be an evmodu.kr Apps Script web app deployment.');
  }

  await mkdir(output, { recursive: true });
  await copyFile('index.html', output + '/index.html');
  await writeFile(output + '/team.html', `<!doctype html>
<html lang="ko">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>팀 업무 상황판</title>
<meta http-equiv="refresh" content="0; url=${internalUrl}">
<body><p><a href="${internalUrl}">팀 업무 상황판 열기</a></p></body>
</html>\n`);
  process.exit(0);
}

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

const files = ['index.html', 'team.html', 'team.css', 'team.mjs', 'sheets-store.mjs'];
await mkdir(output, { recursive: true });
await Promise.all(files.map(file => copyFile(file, output + '/' + file)));
await writeFile(output + '/google-config.mjs',
  'export const googleConfig = ' + JSON.stringify({ clientId, projectNumber, pickerApiKey, sheetFingerprint }) + ';\n');
