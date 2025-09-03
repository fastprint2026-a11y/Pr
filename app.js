/* Fixed frontend scanner with proxy option, chunked fetching and retry logic */
const BASE = 'https://fapi.binance.com';
const PROXY = 'https://corsproxy.io/?'; // proxy used to avoid CORS issues when necessary
const startBtn = document.getElementById('start');
const stopBtn = document.getElementById('stop');
const statusEl = document.getElementById('status');
const logs = document.getElementById('logs');
const tbody = document.querySelector('#tbl tbody');
const explainEl = document.getElementById('explain');
const modal = document.getElementById('modal');
const modalBody = document.getElementById('modalBody');
const modalTitle = document.getElementById('modalTitle');
const modalClose = document.getElementById('modalClose');
const mmModal = document.getElementById('mmModal');
const mmBody = document.getElementById('mmBody');
const mmTitle = document.getElementById('mmTitle');
const mmClose = document.getElementById('mmClose');

let abortFlag = false;
let lastResults = [];

// helpers
function log(msg){ logs.textContent += new Date().toLocaleTimeString() + ' - ' + msg + '\n'; logs.scrollTop = logs.scrollHeight; }
function setStatus(s){ statusEl.textContent = 'Status: ' + s; }
function sleep(ms){ return new Promise(res=>setTimeout(res, ms)); }

// fetch with optional proxy and retries
async function fetchJson(url, useProxy=true, retries=3){
  const final = useProxy ? (PROXY + encodeURIComponent(url)) : url;
  let attempt = 0;
  let delay = 300;
  while(attempt <= retries){
    try{
      const r = await fetch(final);
      if(!r.ok) throw new Error('HTTP '+r.status);
      const json = await r.json();
      return json;
    }catch(err){
      attempt++;
      if(attempt>retries) throw err;
      log('Fetch failed, retry '+attempt+' for '+url+' ('+err.message+')');
      await sleep(delay);
      delay *= 2;
    }
  }
}

// indicators (sma/ema/rsi/macd/bb/atr) - minimal implementations
function avg(arr){ return arr.reduce((s,v)=>s+v,0)/arr.length; }
function sma(arr,period){ const out=[]; for(let i=0;i<arr.length;i++){ if(i+1<period) { out.push(null); continue; } out.push(avg(arr.slice(i+1-period,i+1))); } return out; }
function ema(arr,period){ const out=[]; const k = 2/(period+1); let prev=null; for(let i=0;i<arr.length;i++){ const v=arr[i]; if(i===period-1){ prev = avg(arr.slice(0,period)); out.push(prev); continue; } if(i<period-1){ out.push(null); continue; } prev = v*k + prev*(1-k); out.push(prev); } return out; }
function rsi(arr,period=14){ const out=[]; for(let i=0;i<arr.length;i++){ if(i<period){ out.push(null); continue; } const slice = arr.slice(i+1-period,i+1); let up=0,down=0; for(let j=1;j<slice.length;j++){ const d = slice[j]-slice[j-1]; if(d>0) up+=d; else down+=-d; } const avgUp = up/period; const avgDown = down/period; const rs = avgUp/(avgDown||1e-9); out.push(100 - (100/(1+rs))); } return out; }
function macd(arr,fast=12,slow=26,signal=9){ const ef=ema(arr,fast); const es=ema(arr,slow); const macdLine = arr.map((v,i)=> (ef[i]!==null && es[i]!==null) ? ef[i]-es[i] : null); const sig = ema(macdLine.map(v=>v||0), signal); const hist = macdLine.map((v,i)=> (v!==null && sig[i]!==null) ? v - sig[i] : 0); return {macdLine, sig, hist}; }
function bollinger(arr,period=20,mult=2){ const m = sma(arr,period); const upper = [], lower = []; for(let i=0;i<arr.length;i++){ if(i+1<period){ upper.push(null); lower.push(null); continue; } const slice = arr.slice(i+1-period,i+1); const mean = avg(slice); const sd = Math.sqrt(avg(slice.map(x=>Math.pow(x-mean,2)))); upper.push(mean + mult*sd); lower.push(mean - mult*sd); } return {upper, middle: m, lower}; }
function atr(high,low,close,period=14){ const trs = []; for(let i=1;i<close.length;i++){ trs.push(Math.max(high[i]-low[i], Math.abs(high[i]-close[i-1]), Math.abs(low[i]-close[i-1]))); } return sma(trs, period); }

function swingLevels(candles){ const highs=[], lows=[]; for(let i=2;i<candles.length-2;i++){ if(candles[i].h>candles[i-1].h && candles[i].h>candles[i-2].h && candles[i].h>candles[i+1].h && candles[i].h>candles[i+2].h) highs.push(candles[i].h); if(candles[i].l<candles[i-1].l && candles[i].l<candles[i-2].l && candles[i].l<candles[i+1].l && candles[i].l<candles[i+2].l) lows.push(candles[i].l); } highs.sort((a,b)=>a-b); lows.sort((a,b)=>a-b); return {highs,lows}; }

// scoring & money mgmt + explanation >=100 words
function scoreSignal(candles){
  const closes = candles.map(c=>c.c);
  const highs = candles.map(c=>c.h);
  const lows = candles.map(c=>c.l);
  const ema50 = ema(closes,50).filter(x=>x!==null);
  const ema200 = ema(closes,200).filter(x=>x!==null);
  const rsi14 = rsi(closes,14).filter(x=>x!==null);
  const macdRes = macd(closes);
  const bb = bollinger(closes,20,2);
  const atr14 = atr(highs,lows,closes,14);
  const last = closes[closes.length-1];
  let s=0; const reasons=[];
  if(ema50.length && ema200.length){ const e50 = ema50[ema50.length-1], e200 = ema200[ema200.length-1]; if(e50>e200){ s+=2; reasons.push('EMA50>EMA200'); } else { s-=2; reasons.push('EMA50<EMA200'); } }
  if(rsi14.length){ const r = rsi14[rsi14.length-1]; if(r<30){ s+=1; reasons.push('RSI oversold'); } else if(r>70){ s-=1; reasons.push('RSI overbought'); } else reasons.push('RSI netral'); }
  if(macdRes.hist.length){ const h = macdRes.hist[macdRes.hist.length-1]; if(h>0){ s+=1; reasons.push('MACD bullish'); } else { s-=1; reasons.push('MACD bearish'); } }
  if(bb.upper.length){
    const up = bb.upper[bb.upper.length-1], low = bb.lower[bb.lower.length-1];
    if(last>up){ s-=1; reasons.push('Close>BB upper'); }
    if(last<low){ s+=1; reasons.push('Close<BB lower'); }
  }
  const swings = swingLevels(candles);
  const a = atr14.length ? atr14[atr14.length-1] : last*0.01;
  let entry = last, sl=null, tp1=null, tp2=null, tp3=null;
  const rr = 3;
  let signal = 'WAIT';
  if(s>=3) signal='LONG'; else if(s<=-3) signal='SHORT';

  if(signal==='LONG'){
    sl = Math.max(entry - 1.5*a, swings.lows.filter(x=>x<entry).pop() || entry - 2*a);
    const step = (entry - sl) * rr;
    tp1 = entry + step*0.5;
    tp2 = swings.highs.find(x=>x>entry) || (entry + step);
    tp3 = swings.highs.filter(x=>x>entry)[1] || (entry + step*1.5);
  } else if(signal==='SHORT'){
    sl = Math.min(entry + 1.5*a, swings.highs.find(x=>x>entry) || entry + 2*a);
    const step = (sl - entry) * rr;
    tp1 = entry - step*0.5;
    tp2 = swings.lows.filter(x=>x<entry).reverse()[0] || (entry - step);
    tp3 = swings.lows.filter(x=>x<entry).reverse()[1] || (entry - step*1.5);
  }

  // qty & fund sample using default balance=1000 & risk 1%
  const balance = 1000;
  const riskPct = 0.01;
  let qty = null, fund = null;
  if(sl && entry){
    const riskPerUnit = Math.abs(entry - sl);
    const riskAmount = balance * riskPct;
    qty = (riskAmount / riskPerUnit) || null;
    fund = qty ? (qty * entry) : null;
  }

  // generate explanation >=100 words
  let explanation = generateExplanation({signal,reasons,entry,sl,tp1,tp2,tp3,swings});
  return {score:s,signal,reasons,entry,sl,tp1,tp2,tp3,qty: qty? qty.toFixed(6):null, fund: fund? fund.toFixed(8):null, explanation};
}

function generateExplanation({signal,reasons,entry,sl,tp1,tp2,tp3,swings}){
  const parts = [];
  parts.push(`Sinyal ${signal} dihasilkan dari kombinasi indikator teknikal utama serta analisa struktur harga. `);
  parts.push(`Indikator yang diperiksa meliputi EMA (untuk tren), RSI dan MACD (untuk momentum), Bollinger Bands dan ATR (untuk volatilitas). `);
  parts.push(`Ringkasan temuan indikator: ${reasons.join('; ')}. `);
  if(swings.highs.length || swings.lows.length) parts.push(`Level support dan resistance diperkirakan dari swing high/low terbaru sehingga SL dan TP ditempatkan pada zona yang memiliki probabilitas reaksi harga. `);
  parts.push(`Manajemen risiko mengarahkan SL pada area invalidasi struktur harga. Entry disarankan pada konfirmasi atau retest area support/resistance. `);
  parts.push(`Take profit dibagi bertahap: TP1 untuk pengamanan profit cepat, TP2 mengikuti resistance utama, TP3 untuk potensi kelanjutan tren. `);
  parts.push(`Contoh angka: Entry ${entry.toFixed(6)}, SL ${ (sl||0).toFixed(6) }, TP1 ${ (tp1||0).toFixed(6) }, TP2 ${ (tp2||0).toFixed(6) }. `);
  parts.push(`Penting untuk memverifikasi sinyal ini dengan volume, likuiditas dan berita pasar. Gunakan manajemen ukuran posisi yang disiplin dan catat setiap trade untuk evaluasi. `);
  let text = parts.join('');
  const words = text.split(/\s+/).filter(Boolean).length;
  if(words < 100){ text += ' ' + 'Untuk konteks tambahan, periksa timeframe yang lebih tinggi untuk konfirmasi tren dan bandingkan dengan funding rate bila tersedia. Selalu gunakan ukuran posisi konservatif pada saat volatilitas tinggi.'; }
  return text;
}

// UI modal functions
modalClose.addEventListener('click', ()=> modal.setAttribute('aria-hidden','true'));
mmClose.addEventListener('click', ()=> mmModal.setAttribute('aria-hidden','true'));
modal.addEventListener('click', (e)=>{ if(e.target===modal) modal.setAttribute('aria-hidden','true'); });
mmModal.addEventListener('click', (e)=>{ if(e.target===mmModal) mmModal.setAttribute('aria-hidden','true'); });

// main scan logic: fetch tickers, then in chunks fetch klines and score
async function startScan(){
  abortFlag = false;
  tbody.innerHTML = '';
  setStatus('Ambil daftar ticker 24h...');
  log('Fetching ticker list');
  const useProxy = document.getElementById('useProxy').checked;
  const interval = document.getElementById('interval').value;
  const topN = Math.min(1000, Math.max(50, parseInt(document.getElementById('topN').value||500)));
  const take = Math.min(200, Math.max(1, parseInt(document.getElementById('take').value||40)));
  const limit = Math.min(1000, Math.max(50, parseInt(document.getElementById('limit').value||300)));
  const concurrency = Math.min(50, Math.max(1, parseInt(document.getElementById('concurrency').value||15)));
  try{
    const all = await fetchJson(BASE + '/fapi/v1/ticker/24hr', useProxy, 2);
    const usdt = all.filter(x=> x.symbol && x.symbol.endsWith('USDT'));
    usdt.forEach(u=> u._q = parseFloat(u.quoteVolume||0));
    usdt.sort((a,b)=> b._q - a._q);
    const targets = usdt.slice(0, topN).map(x=> x.symbol);
    setStatus('Memulai scan '+targets.length+' simbol (chunk '+concurrency+')');
    log('Targets count: '+targets.length);
    const results = [];
    // chunk processing to avoid burst; small delay between chunks
    const chunkDelay = 250; // ms between chunks
    for(let i=0;i<targets.length;i+=concurrency){
      if(abortFlag) { setStatus('Stopped'); log('Scan aborted by user'); break; }
      const chunk = targets.slice(i, i+concurrency);
      // fetch all klines for chunk in parallel
      const promises = chunk.map(async sym=>{
        try{
          const k = await fetchJson(BASE + `/fapi/v1/klines?symbol=${sym}&interval=${interval}&limit=${limit}`, useProxy, 2);
          const candles = k.map(c=> ({t:c[0], o:parseFloat(c[1]), h:parseFloat(c[2]), l:parseFloat(c[3]), c:parseFloat(c[4]), v:parseFloat(c[5])}));
          if(candles.length < 80) return null;
          const scored = scoreSignal(candles);
          const info = usdt.find(u=>u.symbol===sym) || {};
          return Object.assign({symbol: sym, lastPrice: candles[candles.length-1].c, change24h: parseFloat(info.priceChangePercent||0), volumeQuote: info._q||0}, scored);
        }catch(err){
          log('Err klines '+sym+': '+err.message);
          return null;
        }
      });
      const done = await Promise.all(promises);
      done.filter(x=>x).forEach(r=> results.push(r));
      // small delay between chunks to reduce burst traffic
      await sleep(chunkDelay);
    }
    if(!abortFlag){
      results.sort((a,b)=> (b.score - a.score) || (b.volumeQuote - a.volumeQuote));
      const top = results.slice(0, take);
      lastResults = top;
      renderTable(top);
      setStatus('Selesai — '+top.length+' hasil');
      log('Scan complete');
    }
  }catch(err){
    setStatus('Error: '+err.message);
    log('Error: '+err.message);
    console.error(err);
  }
}

function renderTable(rows){
  tbody.innerHTML = '';
  rows.forEach((r,i)=>{
    const tr = document.createElement('tr');
    const badge = r.signal==='LONG' ? 'badge long' : r.signal==='SHORT' ? 'badge short' : 'badge wait';
    tr.innerHTML = `
      <td>${i+1}</td>
      <td>${r.symbol}</td>
      <td>${(r.lastPrice||0).toFixed(6)}</td>
      <td style="color:${(r.change24h||0)>=0?'#16a34a':'#ef4444'}">${(r.change24h||0).toFixed(2)}%</td>
      <td><span class="${badge}">${r.signal}</span></td>
      <td>${(r.score||0).toFixed(2)}</td>
      <td>${(r.entry||0).toFixed(6)}</td>
      <td>${(r.sl||0).toFixed(6)}</td>
      <td>${(r.tp1||0).toFixed(6)}</td>
      <td>${(r.tp2||0).toFixed(6)}</td>
      <td>${(r.tp3||0).toFixed(6)}</td>
      <td>
        <button class="act" data-i="${i}" data-act="chart">Chart</button>
        <button class="act" data-i="${i}" data-act="keterangan">Keterangan</button>
        <button class="act" data-i="${i}" data-act="money">Money</button>
      </td>
    `;
    tbody.appendChild(tr);
  });
  // attach actions
  document.querySelectorAll('.act').forEach(btn=> btn.addEventListener('click', onAction));
}

function onAction(e){
  const i = parseInt(e.currentTarget.dataset.i,10);
  const act = e.currentTarget.dataset.act;
  const item = lastResults[i];
  if(!item) return;
  if(act==='chart'){
    window.open('https://www.tradingview.com/chart/?symbol=BINANCE:' + item.symbol, '_blank');
  } else if(act==='keterangan'){
    modalTitle.textContent = item.symbol + ' — Keterangan';
    modalBody.textContent = item.explanation;
    modal.setAttribute('aria-hidden','false');
    window.scrollTo({top:0,behavior:'smooth'});
  } else if(act==='money'){
    mmTitle.textContent = item.symbol + ' — Money Management';
    const mm = `Entry: ${item.entry}\nSL: ${item.sl}\nTP1: ${item.tp1}\nTP2: ${item.tp2}\nTP3: ${item.tp3}\nQty(risk%): ${item.qty}\nFund: ${item.fund}`;
    mmBody.textContent = mm;
    mmModal.setAttribute('aria-hidden','false');
    window.scrollTo({top:0,behavior:'smooth'});
  }
}

startBtn.addEventListener('click', ()=> { logs.textContent=''; setStatus('Starting scan...'); startScan(); });
stopBtn.addEventListener('click', ()=> { abortFlag = true; setStatus('Stopped by user'); log('User stopped scan'); });
document.getElementById('exportCsv').addEventListener('click', ()=>{
  if(!lastResults.length) return alert('Belum ada hasil');
  const header = ['rank','symbol','lastPrice','change24h','signal','score','entry','sl','tp1','tp2','tp3'];
  const rows = [header.join(',')];
  lastResults.forEach((r,i)=> rows.push([i+1,r.symbol,r.lastPrice,r.change24h,r.signal,r.score,r.entry,r.sl,r.tp1,r.tp2,r.tp3].join(',')));
  const blob = new Blob([rows.join('\n')], {type:'text/csv'});
  const url = URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download='scan_results.csv'; a.click(); URL.revokeObjectURL(url);
});
