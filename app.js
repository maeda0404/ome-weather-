'use strict';

/* =========================================================
   設定
   ========================================================= */
const CONFIG = {
  latitude: 35.780108,
  longitude: 139.320295,
  placeName: '青梅市新町',
  timezone: 'Asia/Tokyo',

  // 表示する時間帯（当日・1時間ごと）
  startHour: 6,
  endHour: 20,

  refreshMinutes: 10,   // データ再取得間隔（分）
  iconDir: 'icons/',

  // 真夏日・猛暑日（当日の予想最高気温で判定）
  hotTemp: 30,
  extremeTemp: 35,

  // 強い雨の強調（mm/h）
  heavyRainMm: 10,

  // 風速の強調（m/s）
  windWarn: 7,
  windAlert: 10,

  cacheKey: 'omeWeatherCacheV1'
};

/* =========================================================
   ユーティリティ
   ========================================================= */
const $ = (id) => document.getElementById(id);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const pad = (n) => String(n).padStart(2, '0');

function tokyoParts(date = new Date()) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: CONFIG.timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  });
  const p = {};
  f.formatToParts(date).forEach(x => { p[x.type] = x.value; });
  return {
    ymd: `${p.year}-${p.month}-${p.day}`,
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour) % 24,
    minute: Number(p.minute)
  };
}

/* 16方位（風が吹いてくる方向） */
const DIRS = ['北','北北東','北東','東北東','東','東南東','南東','南南東',
              '南','南南西','南西','西南西','西','西北西','北西','北北西'];
function dirName(deg) {
  if (!isNum(deg)) return '--';
  return DIRS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

/* =========================================================
   データ取得
   ========================================================= */
async function fetchForecast() {
  const params = new URLSearchParams({
    latitude: CONFIG.latitude,
    longitude: CONFIG.longitude,
    hourly: [
      'temperature_2m', 'precipitation', 'rain', 'snowfall',
      'weather_code', 'wind_speed_10m', 'wind_direction_10m', 'is_day'
    ].join(','),
    daily: 'temperature_2m_max,temperature_2m_min',
    timezone: CONFIG.timezone,
    wind_speed_unit: 'ms',
    forecast_days: '2'
  });
  const url = `https://api.open-meteo.com/v1/forecast?${params}`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/* =========================================================
   当日0〜23時の1時間データを取り出す
   Open-Meteoは全モデルを1時間刻みに揃えて返すため、表示も1時間ごと固定。
   万一の欠損（null）だけ近い時刻の値で埋める。
   ========================================================= */
function buildTodayHours(json, ymd) {
  const h = json.hourly;
  const hours = Array.from({ length: 24 }, (_, i) => ({ hour: i }));
  const keys = ['temperature_2m','precipitation','rain','snowfall',
                'weather_code','wind_speed_10m','wind_direction_10m','is_day'];

  h.time.forEach((t, idx) => {
    if (!t.startsWith(ymd)) return;
    const hr = Number(t.slice(11, 13));
    keys.forEach(k => {
      const v = h[k] ? h[k][idx] : null;
      hours[hr][k] = isNum(v) ? v : null;
    });
  });

  ['temperature_2m','wind_speed_10m','wind_direction_10m','weather_code']
    .forEach(k => fillNearest(hours, k));
  ['precipitation','rain','snowfall']
    .forEach(k => hours.forEach(x => { if (!isNum(x[k])) x[k] = 0; }));
  hours.forEach(x => { if (!isNum(x.is_day)) x.is_day = (x.hour >= 6 && x.hour < 17) ? 1 : 0; });

  return hours;
}

function fillNearest(arr, key) {
  const idx = arr.map((x, i) => isNum(x[key]) ? i : -1).filter(i => i >= 0);
  if (!idx.length) return;
  for (let i = 0; i < arr.length; i++) {
    if (isNum(arr[i][key])) continue;
    let best = idx[0];
    idx.forEach(j => { if (Math.abs(j - i) < Math.abs(best - i)) best = j; });
    arr[i][key] = arr[best][key];
  }
}

/* 表示コマ（1時間ごと） */
function buildColumns(hours) {
  const cols = [];
  for (let hr = CONFIG.startHour; hr <= CONFIG.endHour; hr++) {
    const x = hours[hr];
    cols.push({
      hour: hr,
      code: x.weather_code ?? 0,
      rain: x.rain,
      snow: x.snowfall,
      precip: x.precipitation,
      temp: x.temperature_2m,
      windSpeed: x.wind_speed_10m,
      windDir: x.wind_direction_10m,
      isDay: x.is_day === 1
    });
  }
  return cols;
}

/* =========================================================
   天気コード → アイコン
   ========================================================= */
function pickIcon(c, dayMax) {
  const code = c.code;
  const night = !c.isDay;
  let file, name;

  if (code >= 95) {
    file = 'storm'; name = '雷雨';
  } else if (c.rain > 0 && c.snow > 0) {
    file = 'rain-snow'; name = '雨か雪';
  } else if (code === 56 || code === 57 || code === 66 || code === 67) {
    file = 'sleet'; name = 'みぞれ';
  } else if (code === 75 || code === 86) {
    file = 'heavy-snow'; name = '大雪';
  } else if (code === 73 || code === 77) {
    file = 'snow'; name = '雪';
  } else if (code === 71 || code === 85) {
    file = 'cloudy-snow'; name = '曇時々雪';
  } else if (code === 65 || code === 82 || c.precip >= CONFIG.heavyRainMm) {
    file = 'heavy-rain'; name = '強い雨';
  } else if (code === 63 || code === 81) {
    file = 'rain'; name = '雨';
  } else if (code === 61 || code === 80 || (code >= 51 && code <= 55)) {
    file = 'cloudy-rain'; name = '曇時々雨';
  } else if (code === 45 || code === 48) {
    file = night ? 'cloudy-night' : 'cloudy'; name = '霧';
  } else if (code === 3) {
    file = 'cloudy'; name = '曇り';
  } else if (code === 2) {
    file = night ? 'cloudy-night' : 'partly-cloudy'; name = '晴時々曇';
  } else {
    // 0, 1：晴れ
    if (night) {
      file = 'clear-night'; name = '晴れ';
    } else if (isNum(dayMax) && dayMax >= CONFIG.extremeTemp) {
      file = 'extreme-sunny'; name = '猛暑日';
    } else if (isNum(dayMax) && dayMax >= CONFIG.hotTemp) {
      file = 'heavy-sunny'; name = '真夏日';
    } else {
      file = 'sunny'; name = '晴れ';
    }
  }
  return { src: `${CONFIG.iconDir}${file}.png`, name };
}

/* =========================================================
   描画
   ========================================================= */
function render(json) {
  const now = tokyoParts();
  const hours = buildTodayHours(json, now.ymd);
  const cols = buildColumns(hours);

  let dayMax = null;
  const di = json.daily && json.daily.time ? json.daily.time.indexOf(now.ymd) : -1;
  if (di >= 0) dayMax = json.daily.temperature_2m_max[di];

  document.querySelectorAll('.cells').forEach(el => el.style.setProperty('--cols', cols.length));

  const isPast = (c) => now.hour > c.hour;
  const isNow  = (c) => now.hour === c.hour;

  // 時刻
  $('rowTime').innerHTML = cols.map(c => `
    <div class="time-cell ${c.isDay ? 'day' : 'night'} ${isNow(c) ? 'now' : ''} ${isPast(c) ? 'past' : ''}">${c.hour}</div>
  `).join('');

  // 天気
  $('rowWeather').innerHTML = cols.map(c => {
    const ic = pickIcon(c, dayMax);
    return `
      <div class="weather-cell ${isPast(c) ? 'past' : ''}">
        <img src="${ic.src}" alt="${ic.name}">
        <div class="weather-name">${ic.name}</div>
      </div>`;
  }).join('');

  // 降水量
  $('rowPrecip').innerHTML = cols.map(c => {
    const v = c.precip;
    const txt = v < 0.05 ? '0' : (v < 10 ? v.toFixed(1) : Math.round(v));
    const cls = v >= CONFIG.heavyRainMm ? 'heavy' : (v >= 0.05 ? 'wet' : '');
    return `<div class="precip-cell ${cls} ${isPast(c) ? 'past' : ''}">${txt}</div>`;
  }).join('');

  // 風向・風速（矢印は風が吹いていく向き）
  $('rowWind').innerHTML = cols.map(c => {
    const sp = c.windSpeed;
    const cls = sp >= CONFIG.windAlert ? 'alert' : (sp >= CONFIG.windWarn ? 'warn' : '');
    const rot = isNum(c.windDir) ? (c.windDir + 180) % 360 : 0;
    return `
      <div class="wind-cell ${cls} ${isPast(c) ? 'past' : ''}">
        <div class="wind-dir">${dirName(c.windDir)}</div>
        <div class="wind-arrow">
          <svg viewBox="0 0 100 100" style="transform: rotate(${rot}deg)">
            <path d="M50 4 L86 52 L62 52 L62 96 L38 96 L38 52 L14 52 Z"/>
          </svg>
        </div>
        <div class="wind-speed">${isNum(sp) ? Math.round(sp) : '--'}<small>m/s</small></div>
      </div>`;
  }).join('');

  drawTempChart(cols, isPast);

  // ヘッダー
  $('dateLabel').textContent = `${now.month}月${now.day}日`;
  $('placeLabel').textContent = CONFIG.placeName;
  $('issued').textContent = `${now.month}月${now.day}日 ${pad(now.hour)}:${pad(now.minute)} 更新`;
}

function drawTempChart(cols, isPast) {
  const svg = $('tempChart');
  const box = $('rowTemp');
  const W = box.clientWidth;
  const H = box.clientHeight;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

  const temps = cols.map(c => c.temp).filter(isNum);
  if (!temps.length) { svg.innerHTML = ''; return; }

  const realMax = Math.max(...temps);
  const realMin = Math.min(...temps);
  let tMin = realMin, tMax = realMax;
  if (tMax - tMin < 6) {               // 変化が小さい日でも線が暴れないように
    const mid = (tMax + tMin) / 2;
    tMin = mid - 3; tMax = mid + 3;
  }
  const top = 80, bottom = 30;          // 数値ラベル分の余白
  const colW = W / cols.length;
  const pts = cols.map((c, i) => ({
    x: colW * (i + 0.5),
    y: top + (H - top - bottom) * (1 - (c.temp - tMin) / (tMax - tMin)),
    c
  }));

  const maxIdx = cols.findIndex(c => c.temp === realMax);
  const minIdx = cols.findIndex(c => c.temp === realMin);

  let html = `<polyline class="temp-line" points="${pts.map(p => `${p.x},${p.y}`).join(' ')}"/>`;
  pts.forEach((p, i) => {
    const cls = i === maxIdx ? 'max' : (i === minIdx ? 'min' : '');
    html += `
      <g class="${isPast(p.c) ? 'past-g' : ''}">
        <rect class="temp-point" x="${p.x - 12}" y="${p.y - 12}" width="24" height="24" rx="4"/>
        <text class="temp-text ${cls}" x="${p.x}" y="${p.y - 24}">${Math.round(p.c.temp)}</text>
      </g>`;
  });
  svg.innerHTML = html;
}

/* =========================================================
   画面フィット・時計
   ========================================================= */
function fitStage() {
  const s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
  const stage = $('stage');
  stage.style.transform = `scale(${s})`;
  stage.style.left = `${(window.innerWidth - 1920 * s) / 2}px`;
  stage.style.top = `${(window.innerHeight - 1080 * s) / 2}px`;
}

function tickClock() {
  const t = tokyoParts();
  $('clock').textContent = `${pad(t.hour)}:${pad(t.minute)}`;
}

/* =========================================================
   メインループ
   ========================================================= */
let lastJson = null;
let lastRenderKey = '';

function showMessage(text, isError) {
  const m = $('message');
  m.textContent = text || '';
  m.className = 'message' + (isError ? ' error' : '');
}

function renderKey() {
  const t = tokyoParts();
  return `${t.ymd}-${t.hour}`;
}

async function update() {
  try {
    const json = await fetchForecast();
    lastJson = json;
    try { localStorage.setItem(CONFIG.cacheKey, JSON.stringify({ savedAt: Date.now(), json })); } catch (e) {}
    render(json);
    showMessage('');
  } catch (err) {
    console.error(err);
    if (!lastJson) {
      try {
        const cached = JSON.parse(localStorage.getItem(CONFIG.cacheKey) || 'null');
        if (cached && cached.json) lastJson = cached.json;
      } catch (e) {}
    }
    if (lastJson) {
      render(lastJson);
      showMessage('最新データを取得できません（前回のデータを表示中）', true);
    } else {
      showMessage('天気データを取得できません', true);
    }
  }
  lastRenderKey = renderKey();
}

/* 毎正時：過去コマの薄表示・現在枠を更新／日付が変わったら取り直し */
function watchHour() {
  const key = renderKey();
  if (key === lastRenderKey) return;
  if (key.slice(0, 10) !== lastRenderKey.slice(0, 10)) update();
  else if (lastJson) { render(lastJson); lastRenderKey = key; }
}

window.addEventListener('resize', () => {
  fitStage();
  if (lastJson) render(lastJson);
});

fitStage();
tickClock();
update();
setInterval(tickClock, 1000);
setInterval(watchHour, 30 * 1000);
setInterval(update, CONFIG.refreshMinutes * 60 * 1000);
