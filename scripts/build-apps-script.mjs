import { readFile, writeFile } from 'node:fs/promises';

const read = file => readFile(file, 'utf8');
const [template, css, team, sheets] = await Promise.all(
  ['team.html', 'team.css', 'team.mjs', 'sheets-store.mjs'].map(read),
);
const globals = sheets.match(/^export const (statuses|difficulties|sizes) = .*;$/gm)
  .map(line => line.replace('export ', '')).join('\n');
let js = team.replace(/^import .+;\n/gm, '').replace(/const driveScope.*\n/, '').replace(/let tokenClient;\n/, 'let canEdit = false;\n');
const start = js.indexOf('function loadScript(');
const end = js.indexOf('function setBusy(', start);
if (start === -1 || end === -1) throw Error('Team startup layout changed.');
const bridge = `
function server(method, ...args) {
  return new Promise((resolve, reject) => {
    google.script.run.withSuccessHandler(resolve)
      .withFailureHandler(error => reject(Error(error.message || '공용 업무대장 연결에 실패했습니다.')))
      [method](...args);
  });
}

async function initialize() {
  setBusy(true);
  try {
    const payload = await server('readBoard');
    tasks = payload.tasks;
    boardFileId = payload.spreadsheetId;
    canEdit = payload.canEdit;
    board = {
      read: async () => (await server('readBoard')).tasks,
      update: (previous, fields) => server('updateBoardTask', previous, fields),
      create: fields => server('createBoardTask', fields),
    };
    for (const id of ['workspace', 'kpis', 'last-sync', 'refresh']) get(id).hidden = false;
    get('new-task').hidden = !canEdit;
    notice(canEdit ? '' : '이 계정은 업무대장을 열람할 수 있습니다.');
    syncDashboard();
  } catch (error) {
    notice(error.message, true);
  } finally {
    setBusy(false);
  }
}

`;
js = js.slice(0, start) + bridge + js.slice(end);
js = js.replace(/^  get\('connect'\).+\n/m, '').replace("'new-task', 'refresh', 'disconnect',", "'new-task', 'refresh',");
const firstHandler = js.indexOf("get('connect').addEventListener");
const refreshHandler = js.indexOf("get('refresh').addEventListener", firstHandler);
if (firstHandler === -1 || refreshHandler === -1) throw Error('Team toolbar layout changed.');
js = js.slice(0, firstHandler) + js.slice(refreshHandler);
js = js.replace('if (busy) return;\n  draft =', 'if (busy || !canEdit) return;\n  draft =')
  .replace("  status.value=item.status;", "  status.value=item.status;\n  status.disabled=!canEdit;")
  .replace("  edit.append(label,editButton);", "  edit.append(label);\n  if(canEdit)edit.append(editButton);");
const html = template
  .replace(/<link rel="stylesheet" href="team\.css[^"]*">/, () => '<style>\n'+css+'\n</style>')
  .replace(/<script type="module" src="team\.mjs[^"]*"><\/script>/, '<base target="_top">')
  .replace('href="./"', 'href="https://dongwonlee222.github.io/platform-team-workboard-web/"')
  .replace(/\s*<button id="(?:connect|disconnect)"[^>]*>.*?<\/button>/g, '')
  .replace('Google Sheets 연결 설정을 확인하는 중입니다.', '공용 업무대장을 불러오는 중입니다.')
  .replace('</body>', () => '<script>\n'+globals+'\n'+js+'\n</script>\n</body>');
if (/type="module"|accounts\.google\.com|tokenClient|google-config\.mjs/.test(html)) {
  throw Error('Unexpected browser OAuth dependency in the internal shell.');
}
await writeFile('apps-script/workboard.html', html);
