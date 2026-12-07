import { googleConfig } from './google-config.mjs';
import { connectBoard, difficulties, fileFingerprint, findConnectedBoard, sizes, statuses } from './sheets-store.mjs?v=reconnect-1';

const get = id => document.getElementById(id);
const form = get('task-form');
const editor = get('editor');
const statusFilter = get('filter-status');
const driveScope = 'https://www.googleapis.com/auth/drive.file';
let tasks = [];
let board = null;
let boardFileId = '';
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
        connectAccount(response.access_token);
      },
      error_callback() {
        notice('Google 연결이 취소되었거나 완료되지 않았습니다.', true);
      },
    });
    get('connect').disabled = false;
    notice('회사 Google 계정으로 연결하면 공용 업무대장을 자동으로 불러옵니다.');
  } catch (error) {
    notice(error.message, true);
  }
}

async function connectAccount(token) {
  if (busy) return;
  let fileId = null;
  setBusy(true);
  notice('이 계정으로 이미 연결한 공용 업무대장을 확인하는 중입니다.');
  try {
    fileId = await findConnectedBoard(token, googleConfig.sheetFingerprint);
  } catch {
    // The picker can still connect the file if the Drive lookup is unavailable.
  } finally {
    setBusy(false);
  }
  if (fileId) await openBoard(fileId, token);
  else {
    notice('처음 연결하는 경우 플랫폼팀 공용 업무대장을 한 번 선택하세요.');
    chooseFile(token);
  }
}

function chooseFile(token) {
  const picker = window.google.picker;
  const view = new picker.DocsView(picker.ViewId.SPREADSHEETS);
  view.setQuery('플랫폼팀 공용 업무대장');
  new picker.PickerBuilder()
    .addView(view)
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
    if (await fileFingerprint(fileId) !== googleConfig.sheetFingerprint) {
      throw Error('플랫폼팀 공용 업무대장을 선택해 주세요.');
    }
    const connection = connectBoard(fileId, token);
    tasks = await connection.read();
    board = connection;
    boardFileId = fileId;
    get('workspace').hidden = false;
    get('kpis').hidden = false;
    get('last-sync').hidden = false;
    get('refresh').hidden = false;
    get('disconnect').hidden = false;
    get('connect').hidden = true;
    notice('');
    syncDashboard();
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

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

function button(className, label, click) {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}

function editTask(item) {
  if (busy) return;
  draft = {
    original: item,
    id: item?.id ?? 'web-' + crypto.randomUUID(),
  };
  get('editor-title').textContent = item ? '업무 수정' : '신규 업무 등록';
  get('editor-error').textContent = '';
  const ownerInput = form.elements.owner;
  const names = new Set(tasks.flatMap(task => [task.owner, ownerName(task)]).filter(name => !missingOwner(name)));
  ownerInput.replaceChildren(new Option('담당 미정', ''), new Option('미정', '미정'), new Option('재지정 필요', '재지정'));
  dropdown(ownerInput, [...names].sort(collator.compare));
  ownerInput.add(new Option('새 주담당 입력', '@new'));
  const values = item ?? { name: '', project: get('project-filter').value, priority: get('priority-filter').value || 'P1', status: '시작 전', owner: '', action: '' };
  for (const input of form.elements) if (input.name) input.value = values[input.name] ?? '';
  if (!form.elements.status.value) form.elements.status.value = '상태 미정';
  updateNewOwner();
  editor.showModal();
  form.elements.name.focus();
}

function replaceTask(updated) {
  const index = tasks.findIndex(item => item.id === updated.id);
  if (index === -1) tasks.push(updated);
  else tasks[index] = updated;
  syncDashboard();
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
    get('save-feedback').textContent = saved.name + ' · ' + saved.status + ' 상태를 저장했습니다.';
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
const statusStyles = { '상태 미정':'unknown', '시작 전':'todo', '진행 중':'doing', '대기':'waiting', '완료':'done' };
const missingOwner = name => !name || name === '미정' || name === '재지정';
const ownerName = task => task.owner.replace(/\s*\(임시\)$/, '');
const confirmed = task => !missingOwner(task.owner) && task.owner === ownerName(task);
const activeTasks = () => tasks.filter(task => task.status !== '완료');
const activeDependencies = [
  ['task-16', '재고 확정 → 광고 게시'],
  ['task-21', '운영 인증 → 교환 테스트 → 오픈'],
  ['task-20', '실기기 검증 → 광고 운영 전환'],
];

function resetFilters() {
  for (const id of ['search', 'project-filter', 'owner-filter', 'priority-filter', 'filter-status']) get(id).value = '';
  get('sort').value = 'priority';
}

function showTasks(options = {}) {
  resetFilters();
  for (const [id, value] of Object.entries(options.filters ?? {})) get(id).value = value;
  render(options.open);
  get('work').scrollIntoView({ block:'start' });
}

function showTask(item) {
  showTasks({ filters:{ search:item.name, 'filter-status':item.status==='완료'?'완료':'' }, open:item.id });
}

function replaceOptions(select, defaults, values) {
  const selected = select.value;
  select.replaceChildren(...defaults.map(([label,value])=>new Option(label,value)));
  dropdown(select, values);
  select.value = Array.from(select.options).some(option=>option.value===selected)?selected:'';
}

function syncDashboard() {
  const active = activeTasks();
  const urgent = active.filter(item => item.priority === 'P0');
  const unowned = active.filter(item => missingOwner(item.owner)).length;
  const named = active.filter(confirmed).length;
  const tentative = active.length - unowned - named;
  const owners = new Map();

  get('total').textContent = active.length;
  get('urgent-count').textContent = urgent.length;
  get('unowned-count').textContent = unowned;
  get('named-count').textContent = named;
  get('urgent-owner-note').textContent = '담당 확인 필요 ' + urgent.filter(item=>!confirmed(item)).length + '건';
  get('owner-note').textContent = '임시 담당 ' + tentative + '건을 포함합니다. 완료 건은 집계에서 제외합니다.';
  get('priority-note').textContent = ['P0','P1','P2'].map(priority=>priority+' '+active.filter(task=>task.priority===priority).length).join(' · ');
  get('last-sync').textContent = '최근 불러옴 ' + new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date());

  const urgentRows = urgent.map(item=>{
    const line=element('li');
    const link=button('urgent-row','',()=>showTask(item));
    const text=element('span');
    text.append(element('span','urgent-title',item.name),element('span','urgent-meta',item.owner||'담당 미정'));
    link.append(element('span','when','P0'),text,element('span','arrow','›'));
    line.append(link);
    return line;
  });
  get('urgent-list').replaceChildren(...(urgentRows.length?urgentRows:[element('li','small','오늘 우선 확인할 업무가 없습니다.')]));

  for(const task of active) {
    const owner=missingOwner(task.owner)?'@unowned':ownerName(task);
    owners.set(owner,(owners.get(owner)??0)+1);
  }
  const grouped=[...owners].sort((a,b)=>b[1]-a[1]||collator.compare(a[0],b[0]));
  const ownerBars=grouped.map(([owner,count])=>{
    const label=owner==='@unowned'?'미정·재지정':owner;
    const node=button(owner==='@unowned'?'owner-row unowned':'owner-row','',()=>showTasks({filters:{'owner-filter':owner}}));
    node.setAttribute('aria-label',label+' '+count+'건 보기');
    const track=element('span','track');
    track.setAttribute('aria-hidden','true');
    const fill=element('span','fill');
    fill.style.width=count/grouped[0][1]*100+'%';
    track.append(fill);
    node.append(element('span','owner-name',label),track,element('span','owner-count',String(count)));
    return node;
  });
  get('owner-overview').replaceChildren(...ownerBars);
  const dependencies=activeDependencies.flatMap(([id,label])=>{
    const task=active.find(item=>item.id===id);
    if(!task)return [];
    const node=element('div','dep');
    node.append(button('',label,()=>showTask(task)),element('p','dependency-text',task.name));
    return [node];
  });
  get('dependencies').hidden=!dependencies.length;
  get('dependency-list').replaceChildren(...dependencies);
  replaceOptions(get('project-filter'),[['모든 프로젝트','']],[...new Set(tasks.map(task=>task.project).filter(Boolean))].sort(collator.compare));
  replaceOptions(get('owner-filter'),[['모든 담당자',''],['미정·재지정','@unowned'],['주담당 확인','@confirmed']],
    [...new Set(tasks.map(ownerName).filter(name=>!missingOwner(name)))].sort(collator.compare));
  get('projects').replaceChildren(...[...new Set(tasks.map(task=>task.project).filter(Boolean))].sort(collator.compare).map(name=>new Option(name,name)));
  render();
}

function sheetLink(label,gid,row,endColumn) {
  const link=element('a','',label);
  link.href='https://docs.google.com/spreadsheets/d/'+encodeURIComponent(boardFileId)+'/edit#gid='+gid+'&range=A'+row+':'+endColumn+row;
  link.target='_blank';
  link.rel='noopener noreferrer';
  return link;
}

function taskRow(item,open) {
  const box=element('details','task');
  box.dataset.taskId=item.id;
  box.open=open;
  const summary=element('summary');
  const title=element('span','task-label');
  const owner=item.owner||'미정';
  title.append(element('span','task-title',item.name),element('span','task-status '+(statusStyles[item.status]??'unknown'),item.status));
  summary.append(element('span','pri '+(/^[P][012]$/.test(item.priority)?item.priority:''),item.priority||'—'),title,
    element('span','task-project',item.project),element('span','task-owner',owner),element('span','fold'));
  const detail=element('div','detail');
  const metadata=element('div','task-metadata sub');
  metadata.append(element('span','',item.project+' · '+owner),element('span','','난이도 '+(item.difficulty||'미평가')),
    element('span','','업무 크기 '+(item.size||'미평가')));
  detail.append(element('p','detail-label','다음 행동'),element('p','task-action',item.action||'등록된 다음 행동이 없습니다.'),metadata);
  const sources=element('ul','task-sources');
  const row=element('li');
  row.append(sheetLink('공유 상황판 원본 업무 행',12071207,item.row,'I'));
  sources.append(row);
  const references=[...(item.action.matchAll(/업무대장\s*([0-9·, ]+)\s*행/g))].flatMap(match=>match[1].match(/\d+/g)??[]);
  for(const value of new Set(references)){
    const source=element('li');
    source.append(sheetLink('업무대장 '+value+'행',521748375,value,'J'));
    sources.append(source);
  }
  detail.append(element('p','detail-label','출처'),sources);

  const edit=element('div','assignment');
  const label=element('label','','진행 상태');
  const status=element('select');
  status.setAttribute('aria-label',item.name+' 진행 상태');
  dropdown(status,statuses.includes(item.status)?statuses:[item.status,...statuses]);
  status.value=item.status;
  status.addEventListener('change',()=>changeStatus(item,status));
  label.append(status);
  const editButton=button('secondary','내용 수정',()=>editTask(item));
  editButton.setAttribute('aria-label',item.name+' 내용 수정');
  edit.append(label,editButton);
  detail.append(edit);
  box.append(summary,detail);
  return box;
}

function render(openId) {
  const open=new Set([...get('tasks').querySelectorAll('details[open]')].map(item=>item.dataset.taskId));
  if(openId)open.add(openId);
  const query=get('search').value.trim().toLocaleLowerCase('ko');
  const sort=get('sort').value;
  const filter=statusFilter.value;
  const project=get('project-filter').value;
  const owner=get('owner-filter').value;
  const priority=get('priority-filter').value;
  const totals=new Map();
  for(const task of tasks)totals.set(task.status,(totals.get(task.status)??0)+1);
  get('status-overview').replaceChildren(...statuses.map(status=>{
    const node=button('',status+' '+(totals.get(status)??0),()=>{
      statusFilter.value=filter===status?'':status;
      render();
    });
    node.setAttribute('aria-pressed',String(filter===status));
    return node;
  }));
  const matches=tasks.filter(item=>{
    const showOwner=!owner || (owner==='@unowned' ? missingOwner(item.owner) : owner==='@confirmed' ? confirmed(item) : ownerName(item)===owner);
    return showOwner && (!project||item.project===project) && (!priority||item.priority===priority)
      && (filter==='all'||(filter?item.status===filter:item.status!=='완료'))
      && [item.name,item.owner,item.project,item.action].some(value=>value.toLocaleLowerCase('ko').includes(query));
  });
  const order=ratingOrders[sort];
  matches.sort((a,b)=>{
    const diff=order?order.indexOf(b[sort])-order.indexOf(a[sort]):collator.compare(a[sort],b[sort]);
    return diff||collator.compare(a.priority,b.priority)||collator.compare(a.name,b.name);
  });
  get('tasks').replaceChildren(...matches.map(item=>taskRow(item,open.has(item.id))));
  get('count').textContent=matches.length?matches.length+'건 표시':'조건에 해당하는 업무가 없습니다.';
}

function updateNewOwner() {
  const adding=form.elements.owner.value==='@new';
  get('new-owner').hidden=!adding;
  form.elements.newOwner.required=adding;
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
  boardFileId = '';
  tasks = [];
  resetFilters();
  get('save-feedback').textContent = '';
  syncDashboard();
  get('workspace').hidden = true;
  get('kpis').hidden = true;
  get('last-sync').hidden = true;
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
    syncDashboard();
    notice('Google Sheets의 최신 내용을 불러왔습니다.');
  } catch (error) {
    notice(error.message, true);
  } finally {
    setBusy(false);
  }
});
get('search').addEventListener('input',()=>render());
for(const id of ['sort','filter-status','project-filter','owner-filter','priority-filter']) {
  get(id).addEventListener('change',()=>render());
}
get('reset').addEventListener('click',()=>showTasks());
get('all-metric').addEventListener('click',()=>showTasks());
get('urgent-metric').addEventListener('click',()=>showTasks({filters:{'priority-filter':'P0'}}));
get('unowned-metric').addEventListener('click',()=>showTasks({filters:{'owner-filter':'@unowned'}}));
get('named-metric').addEventListener('click',()=>showTasks({filters:{'owner-filter':'@confirmed'}}));
form.elements.owner.addEventListener('change',updateNewOwner);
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
  if(fields.owner==='@new'){
    if(!fields.newOwner){
      get('editor-error').textContent='새 주담당 이름을 입력해 주세요.';
      return;
    }
    fields.owner=fields.newOwner;
  }
  delete fields.newOwner;
  setBusy(true);
  get('editor-error').textContent = '';
  try {
    const saved = draft.original ? await board.update(draft.original, fields) : await board.create({ id: draft.id, ...fields });
    replaceTask(saved);
    editor.close();
    get('save-feedback').textContent = saved.name + ' · Google Sheets 저장을 확인했습니다.';
  } catch (error) {
    get('editor-error').textContent = error.message;
  } finally {
    setBusy(false);
  }
});

initialize();
