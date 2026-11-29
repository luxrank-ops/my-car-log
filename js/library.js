/* 차량 정보 저장소 — 파일 형식 검증과 차량 내 본문 검색. 원본 파일은 검색/프롬프트에 넣지 않는다. */
(function (global) {
  'use strict';
  const formats = { txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', pdf: 'application/pdf',
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
  const MAX_BYTES = 2 * 1024 * 1024, MAX_TEXT = 50000, MAX_TITLE = 100;
  const accept = Object.keys(formats).map(ext => '.' + ext).join(',');
  const mimeFor = name => {
    const ext = String(name).split('.').pop().toLowerCase();
    return Object.hasOwn(formats, ext) ? formats[ext] : '';
  };

  function validFile(f) {
    const mime = f && mimeFor(f.name);
    if (!mime || typeof f.dataUrl !== 'string') return false;
    const prefix = 'data:' + mime + ';base64,';
    return f.dataUrl.startsWith(prefix) && f.dataUrl.length > prefix.length &&
      f.dataUrl.length <= prefix.length + Math.ceil(MAX_BYTES / 3) * 4 && /^[A-Za-z0-9+/]+={0,2}$/.test(f.dataUrl.slice(prefix.length));
  }

  async function readUpload(file) {
    const mime = mimeFor(file.name);
    if (!mime) throw new Error('TXT, MD, CSV, PDF 또는 JPG·PNG·WebP 파일을 선택해 주세요.');
    if (!file.size || file.size > MAX_BYTES) throw new Error('빈 파일이 아닌 2MB 이하의 파일을 선택해 주세요.');
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve('data:' + mime + ';base64,' + reader.result.split(',')[1]);
      reader.onerror = () => reject(new Error('파일을 읽지 못했습니다.'));
      reader.readAsDataURL(file);
    });
    const text = mime.startsWith('text/') ? (await file.text()).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n') : '';
    return { file: { name: file.name, dataUrl }, text };
  }

  const fold = s => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const isLibraryQuery = q => /저장소|자료실|보관함|업로드|첨부한|올린|올려둔|자료|문서|파일/.test(q);
  function terms(q, vehicle) {
    const s = global.CORE.withoutVehicle(q, vehicle).toLowerCase();
    return [...new Set((s.match(/[가-힣a-z0-9]+/g) || []).map(w => w.replace(/(?:에서는|에서|에는|으로|인가요|이야|이에요|예요|은|는|이|가|을|를|의|에|야)$/, ''))
      .filter(w => w.length >= 2 && !/^(알려|보여|찾아|검색|어디|어떤|얼마|언제|뭐|있어|있나|저장|업로드|올려|올린|첨부|자료|문서|파일|내용|해줘|기준|차량|참고|확인해|궁금|답해|대해)/.test(w)))];
  }
  function search(q, vehicle, reminderId) {
    if (!vehicle) return [];
    const words = terms(q, vehicle);
    if (!words.length && !reminderId) return [];
    const score = s => words.reduce((n, w) => n + (s.includes(w) ? Math.min(6, w.length) : 0), 0);
    return global.DB.documents(vehicle.id).map(d => {
      let best = 0, excerpt = d.text.slice(0, 320);
      // 긴 문서도 앞부분만 자르지 않고 실제 검색어가 있는 구간을 가져온다.
      for (let i = 0; i < d.text.length; i += 260) {
        const part = d.text.slice(i, i + 320), points = score(fold(part));
        if (points > best) { best = points; excerpt = (i ? '…' : '') + part; }
      }
      const linked = reminderId && d.reminderId === reminderId;
      const titleScore = score(fold(d.title + ' ' + (d.file ? d.file.name : '')));
      return { id: d.id, vehicleId: d.vehicleId, title: d.title, excerpt: excerpt.trim(), reminderId: d.reminderId, score: titleScore * 2 + best + (linked ? 5 : 0) };
    }).filter(hit => hit.score > 0).sort((a, b) => b.score - a.score).slice(0, 3);
  }

  global.LIBRARY = { MAX_BYTES, MAX_TEXT, MAX_TITLE, accept, mimeFor, validFile, readUpload, search, isLibraryQuery };
})(typeof window !== 'undefined' ? window : globalThis);
