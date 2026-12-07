const tab = "'팀 업무 상황판'";
const headers = ['업무 ID', '우선순위', '업무명', '진행 상태', '주담당', '프로젝트', '다음 행동', '난이도', '업무 크기'];
const columns = { priority: 'B', name: 'C', status: 'D', owner: 'E', project: 'F', action: 'G', difficulty: 'H', size: 'I' };

export const statuses = ['상태 미정', '시작 전', '진행 중', '대기', '완료'];
export const difficulties = ['낮음', '보통', '높음'];
export const sizes = ['S', 'M', 'L', 'XL'];

export async function fileFingerprint(fileId) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fileId));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function findConnectedBoard(token, fingerprint, fetcher = fetch) {
  const url = new URL('https://www.googleapis.com/drive/v3/files');
  url.search = new URLSearchParams({
    q: "trashed = false and mimeType = 'application/vnd.google-apps.spreadsheet'",
    fields: 'nextPageToken,files(id)',
    pageSize: '100',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  do {
    const response = await fetcher(url.href, {
      cache: 'no-store',
      headers: { Authorization: 'Bearer ' + token },
    });
    if (!response.ok) throw Error('Google Drive 연결 확인에 실패했습니다.');
    const { files = [], nextPageToken } = await response.json();
    for (const { id } of files) {
      if (id && await fileFingerprint(id) === fingerprint) return id;
    }
    if (!nextPageToken) return null;
    url.searchParams.set('pageToken', nextPageToken);
  } while (true);
}

export function connectBoard(fileId, token, fetcher = fetch) {
  const base = 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(fileId) + '/values';
  const table = encodeURIComponent(tab + '!A1:I');

  async function request(path, method = 'GET', body) {
    const response = await fetcher(base + (path.startsWith(':') ? path : '/' + path), {
      method,
      cache: 'no-store',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.status === 401) throw Error('Google 연결이 만료되었습니다. 다시 연결해 주세요.');
    if (response.status === 403) throw Error('공용 업무대장의 Google 편집 권한 또는 앱 접근 권한을 확인해 주세요.');
    if (response.status === 400 || response.status === 404) throw Error('공용 업무대장의 ‘팀 업무 상황판’ 탭을 찾을 수 없습니다.');
    if (!response.ok) throw Error('Google Sheets 요청에 실패했습니다. 저장 결과를 새로고침해 확인해 주세요.');
    return response.json();
  }

  async function read() {
    const { values: rows = [] } = await request(table + '?valueRenderOption=UNFORMATTED_VALUE');
    if (!headers.every((column, index) => rows[0]?.[index] === column)) {
      throw Error('공용 업무대장의 열 구성이 달라 연결할 수 없습니다.');
    }
    const tasks = [];
    const ids = new Set();
    for (const [index, row] of rows.entries()) {
      if (index === 0 || !row.some(value => value !== '')) continue;
      const [id = '', priority = '', name = '', status = '', owner = '', project = '', action = '', difficulty = '', size = ''] = row.map(String);
      if (!id || !name || ids.has(id)) {
        throw Error('업무 ID 또는 업무명이 비어 있거나 중복된 행이 있습니다. 공용 업무대장을 확인해 주세요.');
      }
      ids.add(id);
      tasks.push({ id, row: index + 1, priority, name, status: status || '상태 미정', owner, project, action, difficulty, size });
    }
    return tasks;
  }

  async function update(previous, fields) {
    const changed = Object.entries(columns).filter(([field]) => previous[field] !== fields[field] && fields[field] !== undefined);
    const current = (await read()).find(item => item.id === previous.id);
    if (!current) throw Error('공용 업무대장에서 이 업무를 찾을 수 없습니다. 목록을 새로고침해 주세요.');
    const conflicting = changed.some(([field]) => current[field] !== previous[field] && current[field] !== fields[field]);
    if (conflicting) throw Error('다른 변경이 먼저 저장되었습니다. 목록을 새로고침한 뒤 다시 수정해 주세요.');
    const pending = changed.filter(([field]) => current[field] !== fields[field]);
    if (!pending.length) return current;
    const data = pending.map(([field, column]) => ({ range: tab + '!' + column + current.row, values: [[fields[field]]] }));
    await request(':batchUpdate', 'POST', { valueInputOption: 'RAW', data });
    const saved = (await read()).find(item => item.id === previous.id);
    if (!saved || pending.some(([field]) => saved[field] !== fields[field])) {
      throw Error('Google Sheets에 저장된 값을 확인하지 못했습니다. 목록을 새로고침해 주세요.');
    }
    return saved;
  }

  async function create(fields) {
    const previous = (await read()).find(item => item.id === fields.id);
    const ordered = Object.keys(columns);
    if (previous) {
      if (ordered.every(field => fields[field] === previous[field])) return previous;
      throw Error('같은 업무 ID가 이미 사용 중입니다. 목록을 새로고침해 주세요.');
    }
    const row = [fields.id, ...ordered.map(field => fields[field])];
    await request(table + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', 'POST', { values: [row] });
    const saved = (await read()).find(item => item.id === fields.id);
    if (!saved || !ordered.every(field => fields[field] === saved[field])) {
      throw Error('등록 결과를 확인하지 못했습니다. 같은 양식에서 다시 저장하면 업무 ID로 중복을 확인합니다.');
    }
    return saved;
  }

  return { read, update, create };
}
