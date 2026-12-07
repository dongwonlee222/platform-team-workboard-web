const TAB_NAME = '팀 업무 상황판';
const COLUMN_HEADERS = ['업무 ID', '우선순위', '업무명', '진행 상태', '주담당', '프로젝트', '다음 행동', '난이도', '업무 크기'];
const EDIT_FIELDS = ['priority', 'name', 'status', 'owner', 'project', 'action', 'difficulty', 'size'];
const CHOICES = {
  priority: ['P0', 'P1', 'P2'],
  status: ['상태 미정', '시작 전', '진행 중', '대기', '완료'],
  difficulty: ['', '낮음', '보통', '높음'],
  size: ['', 'S', 'M', 'L', 'XL'],
};

function doGet() {
  activeCompanyUser_();
  const properties = PropertiesService.getScriptProperties();
  const revision = properties.getProperty('WORKBOARD_UI_COMMIT') || '';
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('공용 상황판 배포 설정을 확인해 주세요.');
  const cache = CacheService.getScriptCache();
  let html = cache.get(revision);
  if (!html) {
    const path = 'https://raw.githubusercontent.com/dongwonlee222/platform-team-workboard-web/' + revision + '/apps-script/workboard.html';
    html = UrlFetchApp.fetch(path).getContentText();
    cache.put(revision, html, 21600);
  }
  return HtmlService.createHtmlOutput(html).setTitle('팀 업무 상황판');
}

function readBoard() {
  const access = boardAccess_(false);
  return { tasks: readTasks_(access.sheet), spreadsheetId: access.book.getId(), canEdit: access.canEdit };
}

function updateBoardTask(previous, fields) {
  return lockedWrite_(sheet => {
    const current = readTasks_(sheet).find(task => task.id === previous.id);
    if (!current) throw new Error('이 업무를 찾을 수 없습니다. 목록을 새로고침해 주세요.');
    const pending = EDIT_FIELDS.flatMap((field, index) => {
      if (!Object.prototype.hasOwnProperty.call(fields, field) || fields[field] === previous[field]) return [];
      const value = cleanField_(field, fields[field]);
      if (current[field] !== previous[field] && current[field] !== value) {
        throw new Error('다른 변경이 먼저 저장되었습니다. 목록을 새로고침한 뒤 다시 수정해 주세요.');
      }
      return current[field] === value ? [] : [[field, index + 2, value]];
    });
    for (const [, column, value] of pending) {
      sheet.getRange(current.row, column).setRichTextValue(literal_(value));
    }
    SpreadsheetApp.flush();
    const saved = readTasks_(sheet).find(task => task.id === current.id);
    if (!saved || pending.some(([field,, value]) => saved[field] !== value)) {
      throw new Error('공유 시트에 저장된 값을 확인하지 못했습니다.');
    }
    return saved;
  });
}

function createBoardTask(fields) {
  return lockedWrite_(sheet => {
    const id = fields.id;
    if (typeof id !== 'string' || !/^web-[a-f0-9-]{36}$/.test(id)) throw new Error('유효한 업무 ID가 필요합니다.');
    const values = EDIT_FIELDS.map(field => cleanField_(field, fields[field]));
    const current = readTasks_(sheet).find(task => task.id === id);
    if (current) {
      if (EDIT_FIELDS.every((field, index) => current[field] === values[index])) return current;
      throw new Error('같은 업무 ID가 이미 사용 중입니다.');
    }
    const row = sheet.getLastRow() + 1;
    if (row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 1);
    sheet.getRange(row, 1, 1, COLUMN_HEADERS.length).setRichTextValues([[id, ...values].map(literal_)]);
    SpreadsheetApp.flush();
    const saved = readTasks_(sheet).find(task => task.id === id);
    if (!saved) throw new Error('신규 업무의 저장 결과를 확인하지 못했습니다.');
    return saved;
  });
}

function activeCompanyUser_() {
  const email = Session.getActiveUser().getEmail().trim().toLowerCase();
  if (!/^[^@\s]+@evmodu\.kr$/.test(email)) throw new Error('회사 Google 계정으로 로그인해 주세요.');
  return email;
}

function boardAccess_(editing) {
  const email = activeCompanyUser_();
  const id = PropertiesService.getScriptProperties().getProperty('WORKBOARD_SHEET_ID');
  if (!id) throw new Error('공용 업무대장 연결 설정을 확인해 주세요.');
  const book = SpreadsheetApp.openById(id);
  const sheet = book.getSheetByName(TAB_NAME);
  if (!sheet || sheet.getSheetId() !== 12071207) throw new Error('지정된 팀 업무 상황판 탭을 찾을 수 없습니다.');
  const owner = book.getOwner();
  const canEdit = Boolean(owner && owner.getEmail().toLowerCase() === email) ||
    book.getEditors().some(editor => editor.getEmail().toLowerCase() === email);
  if (editing && !canEdit) throw new Error('공용 업무대장 편집 권한이 필요합니다.');
  return { book, sheet, canEdit };
}

function readTasks_(sheet) {
  const [header, ...rows] = sheet.getRange(1, 1, Math.max(sheet.getLastRow(), 1), COLUMN_HEADERS.length).getDisplayValues();
  if (!COLUMN_HEADERS.every((value, index) => header[index] === value)) throw new Error('공유 시트의 열 구성을 확인해 주세요.');
  const ids = new Set();
  return rows.flatMap(([id, priority, name, status, owner, project, action, difficulty, size], index) => {
    if (![id, priority, name, status, owner, project, action, difficulty, size].some(Boolean)) return [];
    if (!id || !name || ids.has(id)) throw new Error('업무 ID 또는 업무명이 비어 있거나 중복된 행이 있습니다.');
    ids.add(id);
    return [{ id, row: index + 2, priority, name, status: status || '상태 미정', owner, project, action, difficulty, size }];
  });
}

function cleanField_(field, input) {
  if (typeof input !== 'string') throw new Error('업무 항목 값이 올바르지 않습니다.');
  const limits = { name: 120, owner: 40, project: 80, action: 1200 };
  const value = input.trim();
  if ((CHOICES[field] && !CHOICES[field].includes(value)) ||
      (limits[field] && value.length > limits[field]) ||
      (['name', 'project'].includes(field) && !value)) throw new Error('업무 항목 값이 올바르지 않습니다.');
  return value;
}

function lockedWrite_(write) {
  const { sheet } = boardAccess_(true);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    return write(sheet);
  } finally {
    lock.releaseLock();
  }
}

function literal_(value) {
  return SpreadsheetApp.newRichTextValue().setText(value).build();
}
