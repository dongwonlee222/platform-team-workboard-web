import { googleConfig } from './google-config.mjs';
import { connectBoard, difficulties, sizes, statuses } from './sheets-store.mjs';

const get = id => document.getElementById(id);
const form = get('task-form');
const editor = get('editor');
const statusFilter = get('filter-status');
const driveScope = 'https://www.googleapis.com/auth/drive.file';
let tasks = [];
let board = null;
let draft = null;
let busy = false;
let tokenClient;

function notice(message, error = false) {
  get('notice').textContent = message;
  get('notice').classList.toggle('error', error);
}

function dropdown(target, values) {
  for (const value of values) target.add(new Option(value, value));
}

function loadScript(url) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url;
    script.onload = resolve;
    script.onerror = () => reject(Error('Google 연결 모듈을 불러오지 못했습니다.'));
    document.head.append(script);
  });
}

async function initialize() {
  if (!googleConfig.clientId || !googleConfig.projectNumber || !googleConfig.pickerApiKey || !googleConfig.sheetFingerprint) {
    notice('Google Sheets 연동 설정이 완료되면 이 페이지에서 공용 업무대장을 연결할 수 있습니다.');
    return;
  }
  try {
    await Promise.all([
      loadScript('https://accounts.google.com/gsi/client'),
      loadScript('https://apis.google.com/js/api.js').then(() => new Promise((resolve, reject) => {
        window.gapi.load('picker', {
          callback: resolve,
          onerror: () => reject(Error('Google 파일 선택창을 불러오지 못했습니다.')),
          timeout: 12000,
          ontimeout: () => reject(Error('Google 파일 선택창을 불러오는 시간이 초과되었습니다.')),
        });
      })),
    ]);
    tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: googleConfig.clientId,
      scope: driveScope,
      include_granted_scopes: false,
      callback(response) {
        if (response.error || !window.google.accounts.oauth2.hasGrantedAllScopes(response, driveScope)) {
          notice('공용 업무대장 파일의 접근 권한을 승인해야 연결할 수 있습니다.', true);
          return;
        }
        chooseFile(response.access_token);
      },
      error_callback() {
        notice('Google 연결이 취소되었거나 완료되지 않았습니다.', true);
      },
    });
    get('connect').disabled = false;
    notice('회사 Google 계정으로 로그인한 뒤 플랫폼팀 공용 업무대장을 선택하세요.');
  } catch (error) {
    notice(error.message, true);
  }
}

function chooseFile(token) {
  const picker = window.google.picker;
  new picker.PickerBuilder()
    .addView(new picker.DocsView(picker.ViewId.SPREADSHEETS))
    .setOAuthToken(token)
    .setDeveloperKey(googleConfig.pickerApiKey)
    .setAppId(googleConfig.projectNumber)
    .setOrigin(location.origin)
    .setCallback(async response => {
      if (response.action === picker.Action.CANCEL) {
        notice('파일 선택이 취소되었습니다.');
      } else if (response.action === picker.Action.PICKED) {
        await openBoard(response.docs[0].id, token);
      }
    })
    .build()
    .setVisible(true);
}

async function openBoard(fileId, token) {
  if (busy) return;
  setBusy(true);
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fileId));
    const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    if (fingerprint !== googleConfig.sheetFingerprint) {
      throw Error('플랫폼팀 공용 업무대장을 선택해 주세요.');
    }
    const connection = connectBoard(fileId, token);
    tasks = await connection.read();
    board = connection;
    get('workspace').hidden = false;
    get('refresh').hidden = false;
    get('disconnect').hidden = false;
    get('connect').hidden = true;
    notice('공용 업무대장에 연결했습니다. 저장한 변경은 Google Sheets에 반영됩니다.');
    render();
  } catch (error) {
    notice(error.message, true);
  } finally {
    setBusy(false);
  }
}

function setBusy(value) {
  busy = value;
  get('connect').disabled = value || !tokenClient;
  for (const id of ['new-task', 'refresh', 'disconnect', 'save', 'cancel']) get(id).disabled = value;
  get('tasks').setAttribute('aria-busy', String(value));
}

function cell(text = '') {
  const element = document.createElement('td');
  element.textContent = text;
  return element;
}

function editTask(item) {
  if (busy) return;
  draft = {
    original: item,
    id: item?.id ?? 'web-' + crypto.randomUUID(),
  };
  get('editor-title').textContent = item ? '업무 수정' : '신규 업무 등록';
  get('editor-error').textContent = '';
  const values = item ?? { name: '', project: '', priority: 'P1', status: '시작 전', owner: '', action: '' };
  for (const input of form.elements) if (input.name) input.value = values[input.name] ?? '';
  if (!form.elements.status.value) form.elements.status.value = '상태 미정';
  editor.showModal();
  form.elements.name.focus();
}

function replaceTask(updated) {
  const index = tasks.findIndex(item => item.id === updated.id);
  if (index === -1) tasks.push(updated);
  else tasks[index] = updated;
  render();
}

async function changeStatus(item, select) {
  if (busy) {
    select.value = item.status;
    return;
  }
  setBusy(true);
  select.disabled = true;
  try {
    const saved = await board.update(item, { status: select.value });
    replaceTask(saved);
    notice(saved.name + ' · Google Sheets에 ' + saved.status + ' 상태를 저장했습니다.');
  } catch (error) {
    select.value = item.status;
    notice(error.message, true);
  } finally {
    select.disabled = false;
    setBusy(false);
  }
}

const collator = new Intl.Collator('ko-KR', { numeric: true });
const ratingOrders = { difficulty: difficulties, size: sizes };

function render() {
  const sort = get('sort').value;
  const filter = statusFilter.value;
  const query = get('search').value.trim().toLocaleLowerCase('ko');
  const matches = tasks.filter(item =>
    (filter === 'all' || (filter ? item.status === filter : item.status !== '완료')) &&
    [item.name, item.owner, item.project, item.action].some(value => value.toLocaleLowerCase('ko').includes(query)),
  );
  const order = ratingOrders[sort];
  matches.sort((a, b) => {
    const difference = order ? order.indexOf(b[sort]) - order.indexOf(a[sort]) : collator.compare(a[sort], b[sort]);
    return difference || collator.compare(a.priority, b.priority) || collator.compare(a.name, b.name);
  });
  const rows = matches.map(item => {
    const row = document.createElement('tr');
    const detail = cell();
    const title = document.createElement('span');
    title.className = 'task-name';
    title.textContent = item.name;
    const next = document.createElement('span');
    next.className = 'task-action';
    next.textContent = item.action;
    detail.append(title, next);
    const status = document.createElement('select');
    status.setAttribute('aria-label', item.name + ' 진행 상태');
    dropdown(status, statuses.includes(item.status) ? statuses : [item.status, ...statuses]);
    status.value = item.status;
    status.addEventListener('change', () => changeStatus(item, status));
    const statusCell = cell();
    statusCell.append(status);
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = '내용 수정';
    edit.setAttribute('aria-label', item.name + ' 내용 수정');
    edit.addEventListener('click', () => editTask(item));
    const editCell = cell();
    editCell.append(edit);
    row.append(cell(item.priority), detail, statusCell, cell(item.owner || '미정'), cell(item.project), cell(item.difficulty || '—'), cell(item.size || '—'), editCell);
    return row;
  });
  get('tasks').replaceChildren(...rows);
  get('count').textContent = matches.length + '건 표시';
  for (const [id, field] of [['owners', 'owner'], ['projects', 'project']]) {
    const choices = [...new Set(tasks.map(task => task[field]).filter(Boolean))].sort(collator.compare);
    get(id).replaceChildren(...choices.map(choice => new Option(choice, choice)));
  }
}

dropdown(statusFilter, statuses);
dropdown(form.elements.status, statuses);
dropdown(form.elements.difficulty, difficulties);
for (const [index, hours] of ['2시간 이하', '2시간 초과~8시간', '8시간 초과~24시간', '24시간 초과'].entries()) {
  form.elements.size.add(new Option(sizes[index] + ' · ' + hours, sizes[index]));
}
get('connect').addEventListener('click', () => tokenClient.requestAccessToken({ prompt: 'select_account' }));
get('disconnect').addEventListener('click', () => {
  board = null;
  tasks = [];
  get('search').value = '';
  render();
  get('workspace').hidden = true;
  get('refresh').hidden = true;
  get('disconnect').hidden = true;
  get('connect').hidden = false;
  notice('Google Sheets 연결을 해제했습니다.');
});
get('refresh').addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  try {
    tasks = await board.read();
    render();
    notice('Google Sheets의 최신 내용을 불러왔습니다.');
  } catch (error) {
    notice(error.message, true);
  } finally {
    setBusy(false);
  }
});
get('search').addEventListener('input', render);
get('sort').addEventListener('change', render);
statusFilter.addEventListener('change', render);
get('new-task').addEventListener('click', () => editTask(null));
get('cancel').addEventListener('click', () => editor.close());
editor.addEventListener('cancel', event => {
  if (busy) event.preventDefault();
});
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  const fields = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, value.trim()]));
  if (!fields.name || !fields.project) {
    get('editor-error').textContent = '업무명과 프로젝트를 입력해 주세요.';
    return;
  }
  setBusy(true);
  get('editor-error').textContent = '';
  try {
    const saved = draft.original ? await board.update(draft.original, fields) : await board.create({ id: draft.id, ...fields });
    replaceTask(saved);
    editor.close();
    notice(saved.name + ' · Google Sheets 저장을 확인했습니다.');
  } catch (error) {
    get('editor-error').textContent = error.message;
  } finally {
    setBusy(false);
  }
});

initialize();
