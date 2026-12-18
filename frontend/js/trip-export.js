const clock = new Intl.DateTimeFormat('en-GB', {timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const STATUS_LABELS = {PLANNED:'计划中',IN_PROGRESS:'进行中',COMPLETED:'已完成',DONE:'已完成',SKIPPED:'已跳过'};

function parseInstant(value){
  if(!value)return null;
  const date=new Date(value);
  return Number.isFinite(date.getTime())?date:null;
}

function stopTiming(stop){
  const start=parseInstant(stop?.plannedStartAt);
  let end=parseInstant(stop?.forecastEndAt || stop?.plannedEndAt);
  if(!end && start && Number.isFinite(stop?.durationMinutes) && stop.durationMinutes>0){
    end=new Date(start.getTime()+stop.durationMinutes*60000);
  }
  const startText=start?clock.format(start):'时间待定';
  const hasEnd=Boolean(start && end && end.getTime()>start.getTime());
  const endText=hasEnd?clock.format(end):'';
  return {
    start,end:hasEnd?end:null,startText,endText,
    label:hasEnd?`${startText}–${endText}`:startText,
  };
}

function dayTimeSpan(day){
  const stops=day?.stops || [];
  const active=stops.filter(s=>s.status!=='SKIPPED');
  const pool=active.length?active:stops;
  let earliest=null,latest=null;
  for(const stop of pool){
    const timing=stopTiming(stop);
    if(timing.start && (!earliest || timing.start.getTime()<earliest.getTime()))earliest=timing.start;
    const finish=timing.end || timing.start;
    if(finish && (!latest || finish.getTime()>latest.getTime()))latest=finish;
  }
  if(earliest && latest && latest.getTime()>earliest.getTime()){
    return `${clock.format(earliest)}–${clock.format(latest)}`;
  }
  if(earliest)return clock.format(earliest);
  if(day?.startTime && day?.endTime)return `${day.startTime}–${day.endTime}`;
  return '';
}

export function tripExportText(trip, selectedDate = null) {
  const lines = [trip.title, [trip.city,trip.timezone,trip.displayLabel].filter(Boolean).join(' · ')];
  const days = (trip.days || []).filter(day=>selectedDate===null || day.date===selectedDate);
  if(selectedDate!==null && days.length===1){
    const span=dayTimeSpan(days[0]);
    const count=(days[0].stops || []).length;
    lines.push(`时间范围：${days[0].date}${span?` · ${span}`:''}${count?`（共 ${count} 站）`:''}`);
  }else if(selectedDate===null && days.length){
    const first=days[0].date,last=days[days.length-1].date;
    lines.push(`日期范围：${first===last?first:`${first} 至 ${last}`}（共 ${days.length} 天）`);
  }
  if(trip.dataMode==='DEMO')lines.push('【虚构演示数据，不用于真实导航或票务】');
  if(!days.length)lines.push('',selectedDate || '', '暂无行程安排。');
  for(const day of days){
    const span=dayTimeSpan(day);
    lines.push('',span?`${day.date}（${span}）`:day.date);
    if(!day.stops?.length)lines.push('当天暂无行程安排。');
    for(const stop of day.stops || []){
      const timing=stopTiming(stop);
      const status=STATUS_LABELS[stop.status] || stop.status || '计划中';
      lines.push(`${timing.label} ${stop.title} [${status}]${stop.timeLocked?' · 时间锁定':''}`);
    }
  }
  return lines.join('\n');
}

const shanghaiParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function formatICSShanghai(date) {
  const map = Object.fromEntries(shanghaiParts.formatToParts(date).map(part => [part.type, part.value]));
  return `${map.year}${map.month}${map.day}T${map.hour}${map.minute}${map.second}`;
}

function formatICSUTC(date) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

function escapeICS(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

export function tripExportICS(trip, selectedDate = null, {now = new Date()} = {}) {
  const days = (trip?.days || []).filter(day => selectedDate === null || day.date === selectedDate);
  const dtstamp = formatICSUTC(now);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Suixing Travel//Itinerary Export//CN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeICS(trip?.title || '随行智旅')}`,
    'X-WR-TIMEZONE:Asia/Shanghai',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Shanghai',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:+0800',
    'TZOFFSETTO:+0800',
    'TZNAME:CST',
    'DTSTART:19700101T000000',
    'END:STANDARD',
    'END:VTIMEZONE',
  ];

  let index = 0;
  for (const day of days) {
    for (const stop of day.stops || []) {
      const timing = stopTiming(stop);
      if (!timing.start) continue;
      const end = timing.end || new Date(timing.start.getTime() + 60 * 60000);
      const status = STATUS_LABELS[stop.status] || stop.status || '计划中';
      const location = [stop.place?.name, stop.place?.address].filter(Boolean).join(' ') || trip?.city || '';
      const descParts = [`状态：${status}`];
      if (stop.timeLocked) descParts.push('时间锁定');
      if (stop.notes) descParts.push(stop.notes);
      const uid = `${stop.id || `${day.date}-${++index}`}@suixing-travel`;

      lines.push(
        'BEGIN:VEVENT',
        `UID:${escapeICS(uid)}`,
        `DTSTAMP:${dtstamp}`,
        `DTSTART;TZID=Asia/Shanghai:${formatICSShanghai(timing.start)}`,
        `DTEND;TZID=Asia/Shanghai:${formatICSShanghai(end)}`,
        `SUMMARY:${escapeICS(stop.title || '行程节点')}`,
      );
      if (location) lines.push(`LOCATION:${escapeICS(location)}`);
      lines.push(`DESCRIPTION:${escapeICS(descParts.join('\n'))}`);
      lines.push('END:VEVENT');
    }
  }

  lines.push('END:VCALENDAR', '');
  return lines.join('\r\n');
}

function triggerICSDownload(filename, content) {
  const blob = new Blob([content], {type: 'text/calendar;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeRoadbook(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}

export function tripExportRoadbookHTML(trip, selectedDate = null) {
  const days = selectedDate ? (trip?.days || []).filter(d => d.date === selectedDate) : (trip?.days || []);
  const dateRange = selectedDate || `${trip?.startDate || ''} 至 ${trip?.endDate || ''}`;
  const daysHTML = days.map((day, idx) => {
    const stops = day.stops || [];
    const stopsHTML = stops.length ? stops.map((stop, sIdx) => {
      const start = formatClock(stop.plannedStartAt, trip?.timezone);
      const end = formatClock(stop.plannedEndAt, trip?.timezone);
      const addr = stop.place?.address || stop.place?.name || '';
      const status = STATUS_LABELS[stop.status] || stop.status || '';
      return `<div class="rb-stop"><div class="rb-time"><b>${escapeRoadbook(start)}</b><span>– ${escapeRoadbook(end)}</span><small>${escapeRoadbook(status)}</small></div><div class="rb-body"><h4><span class="rb-idx">${sIdx + 1}</span>${escapeRoadbook(stop.title || '未命名节点')}</h4>${addr ? `<div class="rb-addr">📍 ${escapeRoadbook(addr)}</div>` : ''}${stop.notes ? `<p class="rb-note">${escapeRoadbook(stop.notes)}</p>` : ''}</div></div>`;
    }).join('') : '<p class="rb-empty">当天暂无安排。</p>';
    return `<section class="rb-day"><header class="rb-day-head"><h3>Day ${idx + 1} · ${escapeRoadbook(day.date)}</h3><span>${stops.length} 个地点</span></header>${stopsHTML}</section>`;
  }).join('');
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeRoadbook(trip?.title || '随行智旅路书')} · PDF 路书</title><style>
    @page{size:A4;margin:16mm 14mm}
    *{box-sizing:border-box}
    body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;color:#14213d;margin:0;padding:24px;background:#f8fafc;line-height:1.6}
    .rb-wrap{max-width:780px;margin:0 auto;background:#fff;border-radius:18px;padding:32px 36px;box-shadow:0 12px 36px rgba(15,23,42,.08)}
    .rb-cover{border-bottom:2px solid #e2e8f0;padding-bottom:18px;margin-bottom:24px;display:flex;justify-content:space-between;align-items:flex-end;gap:16px}
    .rb-cover h1{margin:0 0 6px;font-size:26px;letter-spacing:.02em}
    .rb-meta{color:#475569;font-size:13.5px}
    .rb-print-btn{padding:8px 18px;border-radius:999px;border:none;background:#007aff;color:#fff;font-size:13px;font-weight:600;cursor:pointer}
    .rb-day{margin-bottom:26px;break-inside:avoid}
    .rb-day-head{display:flex;justify-content:space-between;align-items:center;padding:8px 14px;border-radius:10px;background:#eff6ff;color:#1d4ed8;margin-bottom:12px}
    .rb-day-head h3{margin:0;font-size:16px}
    .rb-day-head span{font-size:12.5px;font-weight:600}
    .rb-stop{display:grid;grid-template-columns:96px 1fr;gap:14px;padding:12px 0;border-bottom:1px dashed #e2e8f0;break-inside:avoid}
    .rb-stop:last-child{border-bottom:none}
    .rb-time{display:flex;flex-direction:column;gap:2px;font-size:12.5px;color:#475569}
    .rb-time b{font-size:15px;color:#0f172a}
    .rb-time small{color:#0284c7;font-weight:600}
    .rb-body h4{margin:0 0 4px;font-size:15.5px;display:flex;align-items:center;gap:8px}
    .rb-idx{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:#007aff;color:#fff;font-size:11.5px}
    .rb-addr{font-size:12.5px;color:#334155;margin-bottom:4px}
    .rb-note{margin:0;font-size:13px;color:#475569}
    .rb-empty{color:#94a3b8;font-size:13px;padding:8px 4px}
    .rb-foot{margin-top:24px;padding-top:12px;border-top:1px solid #e2e8f0;font-size:12px;color:#94a3b8;text-align:center}
    @media print{body{background:#fff;padding:0}.rb-wrap{box-shadow:none;padding:0;border-radius:0}.rb-print-btn{display:none}}
  </style></head><body><div class="rb-wrap"><header class="rb-cover"><div><h1>${escapeRoadbook(trip?.title || '随行智旅行程')}</h1><div class="rb-meta">${escapeRoadbook(trip?.city || '')} · ${escapeRoadbook(dateRange)} · 共 ${days.length} 天</div></div><button class="rb-print-btn" onclick="window.print()">打印 / 存为 PDF</button></header>${daysHTML}<footer class="rb-foot">由 随行智旅 生成 · 景点开放时间与交通请以当日官方信息为准</footer></div></body></html>`;
}

function triggerRoadbookPrint(html) {
  const win = globalThis.open?.('', '_blank', 'width=900,height=960');
  if (!win) return false;
  win.document.open();
  win.document.write(html);
  win.document.close();
  win.focus?.();
  setTimeout(() => win.print?.(), 300);
  return true;
}

export function mountTripExport(element, trip, date, {clipboard = globalThis.navigator?.clipboard, download = triggerICSDownload, printRoadbook = triggerRoadbookPrint} = {}) {
  const scope = element.querySelector('[data-export-scope]');
  const preview = element.querySelector('[data-export-preview]');
  const copy = element.querySelector('[data-export-copy]');
  const ics = element.querySelector('[data-export-ics]');
  const pdf = element.querySelector('[data-export-pdf]');
  const status = element.querySelector('[data-export-status]');
  let active = true, revision = 0;
  const render = () => {
    revision++;
    scope.value = scope.value === 'all' || !date ? 'all' : 'day';
    preview.value = tripExportText(trip, scope.value === 'day' ? date : null);
    preview.scrollTop = 0;
    status.textContent = '';
  };
  const copyText = async () => {
    const attempt = ++revision;
    try {
      await clipboard.writeText(preview.value);
      if (active && attempt === revision) status.textContent = '行程文字已复制。';
    } catch {
      if (!active || attempt !== revision) return;
      preview.focus();
      preview.select();
      status.textContent = '无法直接复制，已选中文本，可手动复制。';
    }
  };
  const downloadICS = () => {
    if (!active) return;
    const selected = scope.value === 'day' ? date : null;
    const content = tripExportICS(trip, selected);
    const safeTitle = String(trip?.title || 'suixing-trip').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'suixing-trip';
    const filename = `${safeTitle}-${selected || 'all'}.ics`;
    download(filename, content);
    status.textContent = '日历文件 (.ics) 已导出。';
  };
  const exportPDF = () => {
    if (!active) return;
    const selected = scope.value === 'day' ? date : null;
    const html = tripExportRoadbookHTML(trip, selected);
    const ok = printRoadbook(html);
    status.textContent = ok ? '已打开 PDF 路书打印预览，可在打印窗口选择「另存为 PDF」。' : '请允许浏览器弹出窗口以打开 PDF 路书。';
  };
  scope.value = date ? 'day' : 'all';
  render();
  scope.addEventListener('change', render);
  copy.addEventListener('click', copyText);
  ics?.addEventListener('click', downloadICS);
  pdf?.addEventListener('click', exportPDF);
  return () => {
    active = false;
    scope.removeEventListener('change', render);
    copy.removeEventListener('click', copyText);
    ics?.removeEventListener('click', downloadICS);
    pdf?.removeEventListener('click', exportPDF);
  };
}
