/* MUSIC TEACHER — Piano e Metrônomo (Etapa 3)
   Sons: Salamander Grand Piano, de Alexander Holm, licença CC BY 3.0
   (https://creativecommons.org/licenses/by/3.0/). As gravações não foram alteradas. */
"use strict";
(function () {
  const el = (id) => document.getElementById(id);

  /* ---------- Notas ---------- */
  const NOMES_SOL = ["Dó", "Dó♯", "Ré", "Ré♯", "Mi", "Fá", "Fá♯", "Sol", "Sol♯", "Lá", "Lá♯", "Si"];
  const NOMES_CIF = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const PRETAS = [1, 3, 6, 8, 10];
  const MIDI_MIN = 36;  /* C2 */
  const MIDI_MAX = 96;  /* C7 → 61 teclas */

  /* Amostras gravadas de terça menor em terça menor (C, D#, F#, A) */
  const AMOSTRAS = [];
  [["C", 0], ["Ds", 3], ["Fs", 6], ["A", 9]].forEach(function (par) {
    for (let oit = 2; oit <= 6; oit++) AMOSTRAS.push({ nome: par[0] + oit, midi: 12 * (oit + 1) + par[1] });
  });
  AMOSTRAS.push({ nome: "C7", midi: 96 });

  const TIPOS_ACORDE = [
    { nome: "Maior", iv: [0, 4, 7] },
    { nome: "Menor", iv: [0, 3, 7] },
    { nome: "Diminuto", iv: [0, 3, 6] },
    { nome: "Aumentado", iv: [0, 4, 8] },
    { nome: "Sétima (7)", iv: [0, 4, 7, 10] },
    { nome: "Sétima maior (7M)", iv: [0, 4, 7, 11] },
    { nome: "Menor com sétima (m7)", iv: [0, 3, 7, 10] },
    { nome: "Meio-diminuto (m7♭5)", iv: [0, 3, 6, 10] },
    { nome: "Suspenso (sus4)", iv: [0, 5, 7] },
    { nome: "Com nona (9)", iv: [0, 4, 7, 10, 14] }
  ];

  /* ---------- Estado e configurações salvas ---------- */
  const cfg = {
    larg: 34,            /* largura da tecla branca em pontos */
    pos: 7,              /* primeira tecla branca visível (0 = Dó2) */
    nomes: "solfejo",
    modoVel: "dinamica",
    sens: 50,
    velUnif: 75,
    vol: 80,
    reverb: 35,
    bpm: 100, fRaw: "4/4", subdiv: 1, som: "clique", metVol: 70,
    acentos: null
  };
  let salvarTimer = 0;
  function salvarCfg() {
    clearTimeout(salvarTimer);
    salvarTimer = setTimeout(function () {
      try { if (typeof kv !== "undefined") kv.set("piano:cfg", cfg); } catch (e) {}
    }, 400);
  }

  /* ---------- Motor de áudio ---------- */
  let ctx = null, mestre = null, barramento = null, convolver = null, ganhoReverb = null, ganhoMet = null;
  const buffers = {};
  let carregado = false, carregando = false;
  const vozes = {};                 /* midi → { src, g } */
  const pressionadas = new Set();   /* teclas seguradas pelo dedo */
  const sustentadas = new Set();    /* teclas soltas, mantidas pelo pedal */
  let sustain = false;

  function gerarIR(contexto, segundos) {
    const sr = contexto.sampleRate, n = Math.floor(sr * segundos);
    const ir = contexto.createBuffer(2, n, sr);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      let y = 0;
      for (let i = 0; i < n; i++) {
        const x = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3.2);
        y = y * 0.55 + x * 0.45;
        d[i] = y;
      }
    }
    return ir;
  }

  function criarAudio() {
    if (ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error("Web Audio indisponível");
    ctx = new AC({ latencyHint: "interactive" });
    try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch (e) {}
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 18; comp.ratio.value = 3;
    comp.attack.value = 0.004; comp.release.value = 0.25;
    mestre = ctx.createGain(); mestre.gain.value = cfg.vol / 100;
    mestre.connect(comp); comp.connect(ctx.destination);
    barramento = ctx.createGain();
    barramento.connect(mestre);
    convolver = ctx.createConvolver(); convolver.buffer = gerarIR(ctx, 1.9);
    ganhoReverb = ctx.createGain(); ganhoReverb.gain.value = cfg.reverb / 100 * 0.5;
    barramento.connect(convolver); convolver.connect(ganhoReverb); ganhoReverb.connect(mestre);
    ganhoMet = ctx.createGain(); ganhoMet.gain.value = cfg.metVol / 100;
    ganhoMet.connect(ctx.destination);
  }
  function destravar() {
    criarAudio();
    if (ctx.state !== "running") { try { ctx.resume(); } catch (e) {} }
  }

  function decodificar(ab) {
    return new Promise(function (ok, erro) { ctx.decodeAudioData(ab, ok, erro); });
  }

  function mostrarEstado(texto, erro) {
    const e = el("piano-estado");
    if (!e) return;
    e.textContent = texto;
    e.className = "piano-estado" + (erro ? " erro" : "");
  }

  const VERSAO_PIANO = "3.2";

  /* Pacote único (piano-sons.bin): [4 bytes = tamanho do cabeçalho][cabeçalho JSON][arquivos MP3 em sequência] */
  async function lerPacote(prog) {
    const r = await fetch("piano-sons.bin");
    if (!r.ok) return { ok: false, status: r.status };
    try { if (window.caches) { const c = await caches.open("mt-samples-v1"); await c.put(r.url, r.clone()); } } catch (e) {}
    const ab = await r.arrayBuffer();
    const dv = new DataView(ab);
    const tamCab = dv.getUint32(0);
    const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 4, tamCab)));
    let pos = 4 + tamCab, feitos = 0, falhas = 0;
    const fatias = meta.map(function (n) { const f = ab.slice(pos, pos + n.l); pos += n.l; return { m: n.m, f: f }; });
    await Promise.all(fatias.map(async function (x) {
      try { buffers[x.m] = await decodificar(x.f); } catch (e) { falhas++; }
      feitos++; prog.style.width = Math.round(feitos / fatias.length * 100) + "%";
    }));
    return { ok: true, total: fatias.length, falhas: falhas };
  }

  /* Arquivos separados (modo antigo): aceita samples/, Samples/ ou a raiz do site. */
  async function lerArquivos(prog, locais) {
    const PASTAS = ["samples/", "Samples/", ""];
    let pastaOk = null, feitos = 0, falhas = 0;
    await Promise.all(AMOSTRAS.map(async function (a) {
      let r = null;
      const ordem = pastaOk !== null ? [pastaOk].concat(PASTAS.filter(function (x) { return x !== pastaOk; })) : PASTAS;
      for (let i = 0; i < ordem.length; i++) {
        const nomeLocal = ordem[i] === "" ? "raiz" : ordem[i];
        try {
          const resp = await fetch(ordem[i] + a.nome + ".mp3");
          if (resp.ok) { r = resp; pastaOk = ordem[i]; break; }
          if (!(nomeLocal in locais)) locais[nomeLocal] = "erro " + resp.status;
        } catch (e) { if (!(nomeLocal in locais)) locais[nomeLocal] = "falha de rede"; }
      }
      if (r) {
        try { if (window.caches) { const c = await caches.open("mt-samples-v1"); await c.put(r.url, r.clone()); } } catch (e) {}
        try { buffers[a.midi] = await decodificar(await r.arrayBuffer()); } catch (e) { falhas++; }
      } else { falhas++; }
      feitos++; prog.style.width = Math.round(feitos / AMOSTRAS.length * 100) + "%";
    }));
    return falhas;
  }

  async function carregarAmostras() {
    if (carregado || carregando) return;
    carregando = true;
    try { criarAudio(); } catch (e) { mostrarEstado("Este navegador não suporta áudio avançado.", true); carregando = false; return; }
    const barra = el("piano-barra"), prog = el("piano-barra-i");
    barra.hidden = false; prog.style.width = "0%";
    mostrarEstado("Carregando o piano de cauda…");
    const locais = {};
    let falhas = AMOSTRAS.length;
    try {
      const pac = await lerPacote(prog);
      if (pac.ok) falhas = pac.falhas + Math.max(0, AMOSTRAS.length - pac.total);
      else locais["pacote piano-sons.bin"] = "erro " + pac.status;
    } catch (e) { locais["pacote piano-sons.bin"] = "falha: " + (e && e.message ? e.message : "desconhecida"); }
    if (Object.keys(buffers).length < AMOSTRAS.length) {
      falhas = await lerArquivos(prog, locais);
    }
    barra.hidden = true;
    carregando = false;
    const encontrados = Object.keys(buffers).length;
    if (encontrados === AMOSTRAS.length) {
      carregado = true;
      mostrarEstado("Piano de cauda pronto. Toque nas teclas.");
    } else {
      const lista = Object.keys(locais).map(function (k) { return k + ": " + locais[k]; }).join(" · ");
      if (encontrados === 0) {
        mostrarEstado(navigator.onLine
          ? "Não encontrei os sons do piano. Locais tentados — " + lista + ". [piano.js " + VERSAO_PIANO + "]"
          : "Sem conexão e o piano ainda não foi guardado. Abra esta aba uma vez com internet. [piano.js " + VERSAO_PIANO + "]", true);
      } else {
        mostrarEstado("Carreguei " + encontrados + " de " + AMOSTRAS.length + " sons. " + lista + ". [piano.js " + VERSAO_PIANO + "]", true);
      }
    }
  }

  function baseMaisProxima(m) {
    let melhor = null, dist = 1e9;
    for (const k in buffers) {
      const d = Math.abs(Number(k) - m);
      if (d < dist) { dist = d; melhor = Number(k); }
    }
    return melhor;
  }

  function ligar(m, vel127) {
    if (!ctx || !Object.keys(buffers).length) return false;
    destravar();
    const base = baseMaisProxima(m);
    if (base === null) return false;
    if (vozes[m]) soltarRapido(m);
    const t = ctx.currentTime;
    const v = Math.max(0.05, Math.min(1, vel127 / 127));
    const src = ctx.createBufferSource();
    src.buffer = buffers[base];
    src.playbackRate.value = Math.pow(2, (m - base) / 12);
    const filtro = ctx.createBiquadFilter();
    filtro.type = "lowpass"; filtro.Q.value = 0.6;
    filtro.frequency.value = 1800 + v * 16000;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.06 + 0.9 * Math.pow(v, 1.4), t + 0.003);
    src.connect(filtro); filtro.connect(g); g.connect(barramento);
    src.start(t);
    const voz = { src: src, g: g };
    vozes[m] = voz;
    src.onended = function () { if (vozes[m] === voz) delete vozes[m]; try { g.disconnect(); filtro.disconnect(); } catch (e) {} };
    return true;
  }
  function soltarRapido(m) {
    const voz = vozes[m]; if (!voz) return;
    const t = ctx.currentTime;
    try { voz.g.gain.cancelScheduledValues(t); voz.g.gain.setTargetAtTime(0, t, 0.012); voz.src.stop(t + 0.1); } catch (e) {}
    delete vozes[m];
  }
  function desligar(m) {
    const voz = vozes[m]; if (!voz) return;
    const t = ctx.currentTime;
    const tau = 0.16 - Math.max(0, Math.min(1, (m - MIDI_MIN) / 60)) * 0.09;
    try { voz.g.gain.cancelScheduledValues(t); voz.g.gain.setTargetAtTime(0, t, tau); voz.src.stop(t + tau * 7 + 0.05); } catch (e) {}
    delete vozes[m];
  }
  function soltarNota(m) {
    pressionadas.delete(m);
    if (sustain) { sustentadas.add(m); return; }
    desligar(m);
  }
  function soltarTudo() {
    Object.keys(vozes).forEach(function (k) { desligar(Number(k)); });
    pressionadas.clear(); sustentadas.clear();
    document.querySelectorAll(".tecla.ativa").forEach(function (t) { t.classList.remove("ativa"); });
  }
  function definirSustain(ligado) {
    sustain = ligado;
    const b = el("btn-sustain");
    b.setAttribute("aria-pressed", ligado ? "true" : "false");
    el("sustain-estado").textContent = ligado ? "Ligado" : "Desligado";
    if (!ligado) {
      sustentadas.forEach(function (m) { if (!pressionadas.has(m)) desligar(m); });
      sustentadas.clear();
    }
  }

  /* ---------- Teclado visual ---------- */
  const teclas = {};            /* midi → elemento */
  const brancaIdx = {};         /* midi (branca) → índice da branca */
  let totalBrancas = 0;

  function ehPreta(m) { return PRETAS.indexOf(m % 12) >= 0; }
  function rotulo(m) {
    if (cfg.nomes === "nenhum") return "";
    const pc = m % 12;
    const nome = cfg.nomes === "cifra" ? NOMES_CIF[pc] : NOMES_SOL[pc];
    const oit = Math.floor(m / 12) - 1;
    return pc === 0 ? nome + oit : nome;
  }
  function construirTeclado() {
    const inner = el("teclado");
    inner.textContent = "";
    let idx = 0;
    for (let m = MIDI_MIN; m <= MIDI_MAX; m++) {
      const preta = ehPreta(m);
      const t = document.createElement("div");
      t.className = "tecla " + (preta ? "preta" : "branca");
      t.dataset.midi = String(m);
      if (!preta) { brancaIdx[m] = idx++; }
      const s = document.createElement("span");
      s.className = "rot"; s.textContent = rotulo(m);
      t.appendChild(s);
      teclas[m] = t;
      inner.appendChild(t);
    }
    totalBrancas = idx;
    posicionar();
  }
  function posicionar() {
    const w = cfg.larg;
    for (let m = MIDI_MIN; m <= MIDI_MAX; m++) {
      const t = teclas[m]; if (!t) continue;
      if (ehPreta(m)) {
        const bw = Math.round(w * 0.62);
        t.style.width = bw + "px";
        t.style.left = Math.round((brancaIdx[m - 1] + 1) * w - bw / 2) + "px";
      } else {
        t.style.width = w + "px";
        t.style.left = (brancaIdx[m] * w) + "px";
      }
    }
    el("teclado").style.width = (totalBrancas * w) + "px";
    aplicarPos();
  }
  function maxPos() {
    const area = el("teclado-area").clientWidth || 360;
    return Math.max(0, totalBrancas - Math.floor(area / cfg.larg));
  }
  function aplicarPos() {
    if (!totalBrancas) return;  /* o teclado ainda não foi construído */
    const mp = maxPos();
    cfg.pos = Math.max(0, Math.min(mp, cfg.pos));
    el("teclado").style.transform = "translateX(" + (-cfg.pos * cfg.larg) + "px)";
    const s = el("pos-slider");
    s.max = String(mp); s.value = String(cfg.pos);
    const primeira = Object.keys(brancaIdx).find(function (m) { return brancaIdx[m] === cfg.pos; });
    el("pos-rotulo").textContent = primeira ? "A partir de " + NOMES_SOL[Number(primeira) % 12] + (Math.floor(Number(primeira) / 12) - 1) : "";
  }
  function atualizarRotulos() {
    for (let m = MIDI_MIN; m <= MIDI_MAX; m++) teclas[m].firstChild.textContent = rotulo(m);
  }
  function mostrarFaixa(minM, maxM) {
    const area = el("teclado-area").clientWidth || 360;
    const visiveis = Math.floor(area / cfg.larg);
    const ib = function (m) { while (ehPreta(m)) m--; return brancaIdx[m]; };
    const a = ib(minM), b = ib(maxM);
    if (a < cfg.pos || b >= cfg.pos + visiveis) cfg.pos = Math.max(0, a - 1);
    aplicarPos();
  }

  /* ---------- Toque ---------- */
  const ponteiros = new Map();  /* pointerId → midi */
  function velocidade(e, tecla) {
    if (cfg.modoVel === "uniforme") return Math.round(cfg.velUnif / 100 * 127);
    const r = tecla.getBoundingClientRect();
    const rel = Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)));
    const base = 0.25 + 0.75 * rel;
    const v = 0.62 + (base - 0.62) * (cfg.sens / 50);
    return Math.round(Math.max(0.08, Math.min(1, v)) * 127);
  }
  function teclaSob(e) {
    const alvo = document.elementFromPoint(e.clientX, e.clientY);
    return alvo && alvo.closest ? alvo.closest(".tecla") : null;
  }
  function tocarTecla(e, t) {
    const m = Number(t.dataset.midi);
    destravar();
    if (!carregado && !carregando) carregarAmostras();
    pressionadas.add(m);
    sustentadas.delete(m);
    t.classList.add("ativa");
    ligar(m, velocidade(e, t));
    return m;
  }
  function liberarTecla(m) {
    if (teclas[m]) teclas[m].classList.remove("ativa");
    soltarNota(m);
  }
  function iniciarToque() {
    const area = el("teclado-area");
    area.addEventListener("pointerdown", function (e) {
      const t = teclaSob(e); if (!t) return;
      e.preventDefault();
      try { area.setPointerCapture(e.pointerId); } catch (x) {}
      ponteiros.set(e.pointerId, tocarTecla(e, t));
    });
    area.addEventListener("pointermove", function (e) {
      if (!ponteiros.has(e.pointerId)) return;
      const t = teclaSob(e); if (!t) return;
      const m = Number(t.dataset.midi);
      const atual = ponteiros.get(e.pointerId);
      if (m !== atual) {
        liberarTecla(atual);
        ponteiros.set(e.pointerId, tocarTecla(e, t));
      }
    });
    const fim = function (e) {
      if (!ponteiros.has(e.pointerId)) return;
      liberarTecla(ponteiros.get(e.pointerId));
      ponteiros.delete(e.pointerId);
    };
    area.addEventListener("pointerup", fim);
    area.addEventListener("pointercancel", fim);
    area.addEventListener("contextmenu", function (e) { e.preventDefault(); });
  }

  /* ---------- Notas, acordes e sequências ---------- */
  let timersSeq = [];
  function cancelarSequencia() {
    timersSeq.forEach(clearTimeout); timersSeq = [];
    document.querySelectorAll(".tecla.destaque").forEach(function (t) { t.classList.remove("destaque"); });
  }
  /* opcoes: modo "junto" | "sequencia", intervalo (s), duracao (s), vel (0-127) */
  async function tocarNotas(midis, opcoes) {
    const o = Object.assign({ modo: "junto", intervalo: 0.25, duracao: 1.4, vel: 90 }, opcoes || {});
    destravar();
    if (!carregado) {
      await carregarAmostras();
      const t0 = Date.now();
      while (!carregado && carregando && Date.now() - t0 < 15000) await new Promise(function (r) { setTimeout(r, 100); });
      if (!Object.keys(buffers).length) return false;
    }
    cancelarSequencia();
    const lista = midis.filter(function (m) { return m >= MIDI_MIN && m <= MIDI_MAX; });
    if (!lista.length) return false;
    mostrarFaixa(Math.min.apply(null, lista), Math.max.apply(null, lista));
    lista.forEach(function (m, i) {
      const quando = o.modo === "junto" ? 0 : i * o.intervalo * 1000;
      timersSeq.push(setTimeout(function () {
        teclas[m].classList.add("destaque");
        ligar(m, o.vel);
        timersSeq.push(setTimeout(function () {
          teclas[m].classList.remove("destaque");
          if (!pressionadas.has(m)) soltarNota(m);
        }, o.duracao * 1000));
      }, quando));
    });
    return true;
  }
  function notasDoAcorde() {
    const raiz = Number(el("acorde-raiz").value);
    const tipo = TIPOS_ACORDE[Number(el("acorde-tipo").value)];
    return tipo.iv.map(function (i) { return 60 + raiz + i; });
  }

  /* ---------- Metrônomo ---------- */
  const FORMULAS = ["2/4", "3/4", "4/4", "5/4", "6/4", "3/8", "6/8", "7/8", "9/8", "12/8"];
  function acentosPadrao(f) {
    const n = Number(f.split("/")[0]);
    const a = new Array(n).fill(1); a[0] = 3;
    if (f === "6/8") a[3] = 2;
    else if (f === "9/8") { a[3] = 2; a[6] = 2; }
    else if (f === "12/8") { a[3] = 2; a[6] = 2; a[9] = 2; }
    else if (f === "5/4") a[3] = 2;
    else if (f === "7/8") { a[3] = 2; a[5] = 2; }
    else if (f === "6/4") a[3] = 2;
    return a;
  }
  const met = { rodando: false, beat: 0, sub: 0, proximo: 0, timer: 0, fila: [], raf: 0, taps: [] };
  const NOMES_NIVEL = ["Mudo", "Normal", "Médio", "Forte"];
  let logAgendamentos = null; /* usado só em testes */

  function clique(t, nivel, ehSub) {
    const ouv = ctx;
    const tipo = cfg.som;
    const forca = ehSub ? 0.28 : [0, 0.55, 0.8, 1][nivel];
    if (forca === 0) return;
    const freqBase = ehSub ? 760 : [0, 1000, 1250, 1600][nivel];
    const out = ouv.createGain();
    out.connect(ganhoMet);
    if (tipo === "madeira") {
      const o = ouv.createOscillator(); o.type = "triangle"; o.frequency.value = freqBase * 0.55;
      const n = ouv.createBufferSource();
      const nb = ouv.createBuffer(1, Math.floor(ouv.sampleRate * 0.03), ouv.sampleRate);
      const d = nb.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      n.buffer = nb;
      const bp = ouv.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = freqBase * 1.4; bp.Q.value = 3;
      n.connect(bp); bp.connect(out); o.connect(out);
      out.gain.setValueAtTime(forca * 0.9, t); out.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
      o.start(t); o.stop(t + 0.06); n.start(t); n.stop(t + 0.04);
    } else {
      const o = ouv.createOscillator();
      o.type = tipo === "bip" ? "square" : "sine";
      o.frequency.value = tipo === "agudo" ? freqBase * 1.6 : freqBase;
      const nivelGanho = tipo === "bip" ? 0.35 : 0.9;
      const dur = tipo === "bip" ? 0.045 : (tipo === "agudo" ? 0.035 : 0.05);
      o.connect(out);
      out.gain.setValueAtTime(0, t);
      out.gain.linearRampToValueAtTime(forca * nivelGanho, t + 0.001);
      out.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.start(t); o.stop(t + dur + 0.01);
    }
  }
  function agendar() {
    const n = cfg.acentos.length;
    while (met.proximo < ctx.currentTime + 0.12) {
      const ehSub = met.sub > 0;
      clique(met.proximo, cfg.acentos[met.beat], ehSub);
      met.fila.push({ t: met.proximo, beat: met.beat, sub: met.sub });
      if (logAgendamentos) logAgendamentos.push(met.proximo);
      met.proximo += 60 / cfg.bpm / cfg.subdiv;
      met.sub++;
      if (met.sub >= cfg.subdiv) { met.sub = 0; met.beat = (met.beat + 1) % n; }
    }
  }
  function pintarBatida() {
    if (!met.rodando) return;
    const agora = ctx.currentTime;
    let atual = null;
    while (met.fila.length && met.fila[0].t <= agora) atual = met.fila.shift();
    if (atual && atual.sub === 0) {
      document.querySelectorAll("#met-batidas .batida").forEach(function (b, i) { b.classList.toggle("tocando", i === atual.beat); });
    }
    met.raf = requestAnimationFrame(pintarBatida);
  }
  async function iniciarMetronomo() {
    if (met.rodando) return;
    destravar();
    if (ctx.state !== "running") { try { await ctx.resume(); } catch (e) {} }
    met.rodando = true; met.beat = 0; met.sub = 0; met.fila = [];
    met.proximo = ctx.currentTime + 0.06;
    agendar();
    met.timer = setInterval(agendar, 25);
    met.raf = requestAnimationFrame(pintarBatida);
    el("met-iniciar").textContent = "Parar";
    el("met-iniciar").setAttribute("aria-pressed", "true");
  }
  function pararMetronomo() {
    if (!met.rodando) return;
    met.rodando = false;
    clearInterval(met.timer); cancelAnimationFrame(met.raf);
    document.querySelectorAll("#met-batidas .batida").forEach(function (b) { b.classList.remove("tocando"); });
    el("met-iniciar").textContent = "Iniciar";
    el("met-iniciar").setAttribute("aria-pressed", "false");
  }
  function mostrarBpm() {
    el("met-bpm").textContent = String(cfg.bpm);
    el("met-bpm-slider").value = String(cfg.bpm);
  }
  function definirBpm(v) {
    cfg.bpm = Math.max(30, Math.min(260, Math.round(v)));
    mostrarBpm(); salvarCfg();
  }
  function desenharBatidas() {
    const c = el("met-batidas"); c.textContent = "";
    cfg.acentos.forEach(function (nivel, i) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "batida nivel" + nivel;
      b.setAttribute("aria-label", "Batida " + (i + 1) + ": " + NOMES_NIVEL[nivel] + ". Toque para mudar.");
      b.textContent = String(i + 1);
      b.addEventListener("click", function () {
        cfg.acentos[i] = (cfg.acentos[i] + 3) % 4;  /* Forte → Médio → Normal → Mudo */
        desenharBatidas(); salvarCfg();
      });
      c.appendChild(b);
    });
  }
  function definirFormula(f, redefinirAcentos) {
    cfg.fRaw = f;
    if (redefinirAcentos || !cfg.acentos || cfg.acentos.length !== Number(f.split("/")[0])) cfg.acentos = acentosPadrao(f);
    el("met-formula").value = f;
    if (met.rodando) { met.beat = 0; met.sub = 0; }
    desenharBatidas(); salvarCfg();
  }
  function tapTempo() {
    const agora = performance.now();
    if (met.taps.length && agora - met.taps[met.taps.length - 1] > 2000) met.taps = [];
    met.taps.push(agora);
    if (met.taps.length > 6) met.taps.shift();
    if (met.taps.length >= 2) {
      let soma = 0;
      for (let i = 1; i < met.taps.length; i++) soma += met.taps[i] - met.taps[i - 1];
      definirBpm(60000 / (soma / (met.taps.length - 1)));
    }
  }

  /* ---------- Ligação com a interface ---------- */
  function ligarControles() {
    /* Posição, oitavas e tamanho */
    el("pos-slider").addEventListener("input", function (e) { cfg.pos = Number(e.target.value); aplicarPos(); });
    el("oit-menos").addEventListener("click", function () { cfg.pos -= 7; aplicarPos(); });
    el("oit-mais").addEventListener("click", function () { cfg.pos += 7; aplicarPos(); });
    el("tam-teclas").addEventListener("input", function (e) { cfg.larg = Number(e.target.value); posicionar(); salvarCfg(); });
    el("nomes-notas").addEventListener("change", function (e) { cfg.nomes = e.target.value; atualizarRotulos(); salvarCfg(); });

    /* Sustain */
    el("btn-sustain").addEventListener("click", function () { destravar(); definirSustain(!sustain); });

    /* Som */
    el("vol-piano").addEventListener("input", function (e) { cfg.vol = Number(e.target.value); if (mestre) mestre.gain.value = cfg.vol / 100; salvarCfg(); });
    el("reverb").addEventListener("input", function (e) { cfg.reverb = Number(e.target.value); if (ganhoReverb) ganhoReverb.gain.value = cfg.reverb / 100 * 0.5; salvarCfg(); });

    /* Sensibilidade */
    el("modo-vel").addEventListener("change", function (e) { cfg.modoVel = e.target.value; mostrarModoVel(); salvarCfg(); });
    el("sens").addEventListener("input", function (e) { cfg.sens = Number(e.target.value); salvarCfg(); });
    el("vel-unif").addEventListener("input", function (e) { cfg.velUnif = Number(e.target.value); salvarCfg(); });

    /* Acordes */
    const raiz = el("acorde-raiz");
    NOMES_SOL.forEach(function (n, i) { const o = document.createElement("option"); o.value = String(i); o.textContent = n + " (" + NOMES_CIF[i] + ")"; raiz.appendChild(o); });
    const tipo = el("acorde-tipo");
    TIPOS_ACORDE.forEach(function (t, i) { const o = document.createElement("option"); o.value = String(i); o.textContent = t.nome; tipo.appendChild(o); });
    el("acorde-junto").addEventListener("click", function () { tocarNotas(notasDoAcorde(), { modo: "junto", duracao: 1.8 }); });
    el("acorde-arpejo").addEventListener("click", function () { tocarNotas(notasDoAcorde(), { modo: "sequencia", intervalo: 0.3, duracao: 1.6 }); });

    /* Metrônomo */
    FORMULAS.forEach(function (f) { const o = document.createElement("option"); o.value = f; o.textContent = f; el("met-formula").appendChild(o); });
    el("met-iniciar").addEventListener("click", function () { if (met.rodando) pararMetronomo(); else iniciarMetronomo(); });
    el("met-menos").addEventListener("click", function () { definirBpm(cfg.bpm - 1); });
    el("met-mais").addEventListener("click", function () { definirBpm(cfg.bpm + 1); });
    el("met-bpm-slider").addEventListener("input", function (e) { definirBpm(Number(e.target.value)); });
    el("met-tap").addEventListener("click", tapTempo);
    el("met-formula").addEventListener("change", function (e) { definirFormula(e.target.value, true); });
    el("met-subdiv").addEventListener("change", function (e) { cfg.subdiv = Number(e.target.value); if (met.rodando) { met.sub = 0; } salvarCfg(); });
    el("met-som").addEventListener("change", function (e) { cfg.som = e.target.value; salvarCfg(); });
    el("met-vol").addEventListener("input", function (e) { cfg.metVol = Number(e.target.value); if (ganhoMet) ganhoMet.gain.value = cfg.metVol / 100; salvarCfg(); });
  }
  function mostrarModoVel() {
    el("bloco-sens").hidden = cfg.modoVel !== "dinamica";
    el("bloco-unif").hidden = cfg.modoVel !== "uniforme";
  }
  function refletirCfg() {
    el("tam-teclas").value = String(cfg.larg);
    el("nomes-notas").value = cfg.nomes;
    el("vol-piano").value = String(cfg.vol);
    el("reverb").value = String(cfg.reverb);
    el("modo-vel").value = cfg.modoVel;
    el("sens").value = String(cfg.sens);
    el("vel-unif").value = String(cfg.velUnif);
    el("met-subdiv").value = String(cfg.subdiv);
    el("met-som").value = cfg.som;
    el("met-vol").value = String(cfg.metVol);
    mostrarModoVel(); mostrarBpm();
    definirFormula(FORMULAS.indexOf(cfg.fRaw) >= 0 ? cfg.fRaw : "4/4", false);
  }

  /* ---------- Entrada e saída da aba ---------- */
  function aoMudarTela(nome) {
    if (nome === "piano") {
      requestAnimationFrame(function () { aplicarPos(); });
      if (!carregado && !carregando) carregarAmostras();
    } else {
      pararMetronomo();
      cancelarSequencia();
      soltarTudo();
      if (sustain) definirSustain(false);
    }
  }
  document.addEventListener("mt:tela", function (e) { aoMudarTela(e.detail); });
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) { pararMetronomo(); cancelarSequencia(); soltarTudo(); }
  });
  window.addEventListener("resize", function () { aplicarPos(); });

  async function iniciar() {
    try {
      if (typeof kv !== "undefined") {
        const salvo = await kv.get("piano:cfg");
        if (salvo && typeof salvo === "object") Object.assign(cfg, salvo);
      }
    } catch (e) {}
    if (!Array.isArray(cfg.acentos)) cfg.acentos = null;
    construirTeclado();
    ligarControles();
    refletirCfg();
    iniciarToque();
  }
  iniciar();

  /* Interface para as próximas etapas (teoria, Professor Visual e IA) */
  window.MTPiano = {
    tocarNotas: tocarNotas,
    /* Nota avulsa (usada pelo Professor Visual): liga ao tocar e solta ao levantar o dedo. */
    nota: function (m, vel) { destravar(); if (!carregado && !carregando) carregarAmostras(); pressionadas.add(m); sustentadas.delete(m); return ligar(m, vel || 90); },
    soltar: function (m) { soltarNota(m); },
    parar: function () { cancelarSequencia(); soltarTudo(); },
    faixa: { min: MIDI_MIN, max: MIDI_MAX },
    nomeSolfejo: function (m) { return NOMES_SOL[m % 12] + (Math.floor(m / 12) - 1); },
    _teste: {
      estado: function () { return { carregado: carregado, vozes: Object.keys(vozes).length, sustain: sustain, bpm: cfg.bpm, buffers: Object.keys(buffers).length, ctx: ctx ? ctx.state : "nenhum", acentos: cfg.acentos.slice() }; },
      ativarLog: function () { logAgendamentos = []; return logAgendamentos; }
    }
  };
})();
