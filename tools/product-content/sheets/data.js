// Fixture data only. Fictional clients, owners and orders; no real company or account data.
window.SHEETS_DATA = {
  year: 2025,
  clients: {
    haneul: {ko: '하늘커피', en: 'Haneul Coffee'},
    moa: {ko: '모아문구', en: 'Moa Stationery'},
    cheongsol: {ko: '청솔베이커리', en: 'Cheongsol Bakery'},
    daon: {ko: '다온푸드', en: 'Daon Foods'},
    naru: {ko: '나루상점', en: 'Naru Market'}
  },
  regions: {
    seoul: {ko: '서울', en: 'Seoul'}, busan: {ko: '부산', en: 'Busan'},
    daejeon: {ko: '대전', en: 'Daejeon'}, gwangju: {ko: '광주', en: 'Gwangju'}
  },
  owners: {
    kim: {ko: '김민서', en: 'Minseo Kim'}, lee: {ko: '이도윤', en: 'Doyun Lee'},
    park: {ko: '박서연', en: 'Seoyeon Park'}, choi: {ko: '최준호', en: 'Junho Choi'},
    jung: {ko: '정하은', en: 'Haeun Jung'}
  },
  items: {
    beans: {ko: '원두 1kg', en: 'Coffee beans 1kg'}, notebook: {ko: '노트 세트', en: 'Notebook set'},
    flour: {ko: '밀가루 20kg', en: 'Flour 20kg'}, box: {ko: '포장 박스', en: 'Packing box'},
    tumbler: {ko: '텀블러', en: 'Tumbler'}, filter: {ko: '필터 500매', en: 'Filters 500 pcs'},
    pen: {ko: '볼펜 박스', en: 'Pen box'}, butter: {ko: '버터', en: 'Butter'},
    sauce: {ko: '소스 세트', en: 'Sauce set'}, bag: {ko: '에코백', en: 'Eco bag'},
    sticker: {ko: '스티커', en: 'Stickers'}, drip: {ko: '드립백', en: 'Drip bags'}
  },
  status: {
    paid: {ko: '결제 완료', en: 'Paid'}, pending: {ko: '입금 대기', en: 'Pending'}
  },
  // [month, day, order, client, region, owner, item, qty, unit price, status]
  rows: [
    [10, 1, 'SO-1001', 'haneul', 'seoul', 'kim', 'beans', 12, 28000, 'paid'],
    [10, 2, 'SO-1002', 'moa', 'busan', 'lee', 'notebook', 40, 6500, 'paid'],
    [10, 2, 'SO-1003', 'cheongsol', 'seoul', 'park', 'flour', 15, 32000, 'paid'],
    [10, 3, 'SO-1004', 'daon', 'daejeon', 'choi', 'box', 200, 850, 'paid'],
    [10, 6, 'SO-1005', 'naru', 'gwangju', 'jung', 'tumbler', 30, 14000, 'paid'],
    [10, 7, 'SO-1006', 'haneul', 'seoul', 'kim', 'filter', 25, 4200, 'paid'],
    [10, 8, 'SO-1007', 'moa', 'busan', 'lee', 'pen', 60, 3800, 'paid'],
    [10, 9, 'SO-1008', 'cheongsol', 'seoul', 'park', 'butter', 10, 18500, 'paid'],
    [10, 10, 'SO-1009', 'daon', 'daejeon', 'choi', 'sauce', 24, 9500, 'paid'],
    [10, 13, 'SO-1010', 'naru', 'gwangju', 'jung', 'bag', 80, 5200, 'paid'],
    [10, 14, 'SO-1011', 'haneul', 'seoul', 'kim', 'beans', 18, 28000, 'paid'],
    [10, 15, 'SO-1012', 'moa', 'busan', 'lee', 'sticker', 100, 1200, 'paid'],
    [10, 16, 'SO-1013', 'cheongsol', 'seoul', 'park', 'flour', 12, 32000, 'paid'],
    [10, 17, 'SO-1014', 'daon', 'daejeon', 'choi', 'box', 300, 850, 'paid'],
    [10, 20, 'SO-1015', 'naru', 'gwangju', 'jung', 'tumbler', 22, 14000, 'paid'],
    [10, 21, 'SO-1016', 'haneul', 'seoul', 'kim', 'drip', 50, 9000, 'pending'],
    [10, 22, 'SO-1017', 'moa', 'busan', 'lee', 'notebook', 35, 6500, 'pending'],
    [10, 23, 'SO-1018', 'cheongsol', 'seoul', 'park', 'butter', 14, 18500, 'pending']
  ],
  strings: {
    ko: {
      title: '10월 매출 관리', ledger: '매출 원장', pivotTab: '피벗 테이블 1', clientsTab: '거래처 목록',
      menus: ['파일', '수정', '보기', '삽입', '서식', '데이터', '도구', '확장 프로그램', '도움말'],
      headers: ['날짜', '주문번호', '지역', '담당자', '거래처', '품목', '수량', '단가', '매출액', '결제 상태'],
      insert: [['cells', '셀', 'sub'], ['rows', '행', 'sub'], ['cols', '열', 'sub'], ['sheet', '시트', 'Shift+F11'], '-',
        ['chart', '차트'], ['pivot', '피벗 테이블'], ['image', '이미지', 'sub'], ['drawing', '그림'], '-',
        ['func', '함수', 'sub'], ['link', '링크', '⌘K'], '-',
        ['checkbox', '체크박스'], ['dropdown', '드롭다운'], ['emoji', '이모티콘'], ['chip', '스마트 칩', 'sub'], '-',
        ['comment', '댓글', '⌘Option+M'], ['note', '메모', 'Shift+F2']],
      share: '공유', status: n => `개수: ${n}`, zoom: '100%',
      pivotHeaders: ['거래처', '매출액 합계'], grand: '총계',
      editor: {title: '피벗 테이블 편집기', rows: '행', columns: '열', values: '값', filters: '필터', add: '추가', order: '순서', asc: '오름차순', sortBy: '정렬 기준', client: '거래처', totals: '총계 표시', sales: '매출액', summarize: '요약 기준', showAs: '표시 방식', def: '기본값'},
      date: (m, d, y) => `${y}. ${m}. ${d}`
    },
    en: {
      title: 'October sales', ledger: 'Sales ledger', pivotTab: 'Pivot Table 1', clientsTab: 'Client list',
      menus: ['File', 'Edit', 'View', 'Insert', 'Format', 'Data', 'Tools', 'Extensions', 'Help'],
      headers: ['Date', 'Order ID', 'Region', 'Owner', 'Client', 'Item', 'Qty', 'Unit price', 'Sales', 'Status'],
      insert: [['cells', 'Cells', 'sub'], ['rows', 'Rows', 'sub'], ['cols', 'Columns', 'sub'], ['sheet', 'Sheet', 'Shift+F11'], '-',
        ['chart', 'Chart'], ['pivot', 'Pivot table'], ['image', 'Image', 'sub'], ['drawing', 'Drawing'], '-',
        ['func', 'Function', 'sub'], ['link', 'Link', '⌘K'], '-',
        ['checkbox', 'Checkbox'], ['dropdown', 'Dropdown'], ['emoji', 'Emoji'], ['chip', 'Smart chips', 'sub'], '-',
        ['comment', 'Comment', '⌘Option+M'], ['note', 'Note', 'Shift+F2']],
      share: 'Share', status: n => `Count: ${n}`, zoom: '100%',
      pivotHeaders: ['Client', 'SUM of Sales'], grand: 'Grand total',
      editor: {title: 'Pivot table editor', rows: 'Rows', columns: 'Columns', values: 'Values', filters: 'Filters', add: 'Add', order: 'Order', asc: 'Ascending', sortBy: 'Sort by', client: 'Client', totals: 'Show totals', sales: 'Sales', summarize: 'Summarize by', showAs: 'Show as', def: 'Default'},
      date: (m, d, y) => `${m}/${d}/${y}`
    }
  }
};
