/* Cubirds v1 — tela inicial, salas com código de 3 letras e hall.
   Mesmo esquema dos outros jogos: quem cria a sala é o anfitrião,
   os outros entram pelo código, ficam no hall e o anfitrião inicia.
   A parte interna do jogo ainda é provisória: nenhuma regra aqui. */
(function () {
  'use strict';
  var VERSAO = 1;
  var MAX_JOGADORES = 6;
  var CODIGO_TESTE = 'XXX';
  var BROKERS = [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt',
    'wss://test.mosquitto.org:8081/mqtt'
  ];

  /* ---------- lógica pura (testável) ---------- */
  function normalizarCodigo(v) {
    return String(v || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
  }
  function codigoValido(v) { return /^[A-Z]{3}$/.test(normalizarCodigo(v)); }
  function gerarCodigo(rand) {
    var letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ', c = '';
    rand = rand || Math.random;
    do {
      c = '';
      for (var i = 0; i < 3; i++) c += letras[Math.floor(rand() * letras.length)];
    } while (c === CODIGO_TESTE);
    return c;
  }
  function novoEstado(codigo, anfitriao) {
    return {
      fase: 'hall', codigo: codigo, seq: 1, anfitriaoId: anfitriao.id,
      jogadores: [{ id: anfitriao.id, nome: anfitriao.nome }]
    };
  }
  function adicionarJogador(estado, jogador) {
    if (!estado || estado.fase !== 'hall') return { ok: false, erro: 'A partida já começou.' };
    var existe = estado.jogadores.some(function (j) { return j.id === jogador.id; });
    if (existe) {
      estado.jogadores = estado.jogadores.map(function (j) {
        return j.id === jogador.id ? { id: j.id, nome: jogador.nome } : j;
      });
      return { ok: true, estado: estado };
    }
    if (estado.jogadores.length >= MAX_JOGADORES) return { ok: false, erro: 'A sala está cheia.' };
    estado.jogadores.push({ id: jogador.id, nome: jogador.nome });
    return { ok: true, estado: estado };
  }
  function removerJogador(estado, id) {
    estado.jogadores = estado.jogadores.filter(function (j) { return j.id !== id; });
    if (estado.anfitriaoId === id && estado.jogadores.length) {
      estado.anfitriaoId = estado.jogadores[0].id;
    }
    return estado;
  }
  function podeComecar(estado) {
    return !!estado && estado.fase === 'hall' && estado.jogadores.length >= 2;
  }
  function comecar(estado, porId) {
    if (!estado || estado.fase !== 'hall') return { ok: false, erro: 'A partida já começou.' };
    if (porId !== estado.anfitriaoId) return { ok: false, erro: 'Só o anfitrião inicia o jogo.' };
    if (!podeComecar(estado)) return { ok: false, erro: 'Precisa de pelo menos 2 pessoas na sala.' };
    estado.fase = 'jogo';
    return { ok: true, estado: estado };
  }
  function sanitizarEstado(e) {
    if (!e || !codigoValido(e.codigo) || !Array.isArray(e.jogadores)) return null;
    var jogadores = e.jogadores.filter(function (j) {
      return j && typeof j.id === 'string' && typeof j.nome === 'string';
    }).slice(0, MAX_JOGADORES).map(function (j) {
      return { id: j.id.slice(0, 40), nome: j.nome.slice(0, 16) };
    });
    if (!jogadores.length) return null;
    return {
      fase: e.fase === 'jogo' ? 'jogo' : 'hall',
      codigo: normalizarCodigo(e.codigo),
      seq: typeof e.seq === 'number' ? e.seq : 0,
      anfitriaoId: jogadores.some(function (j) { return j.id === e.anfitriaoId; })
        ? e.anfitriaoId : jogadores[0].id,
      jogadores: jogadores
    };
  }

  if (typeof document === 'undefined') {
    module.exports = {
      VERSAO: VERSAO, MAX_JOGADORES: MAX_JOGADORES, CODIGO_TESTE: CODIGO_TESTE,
      normalizarCodigo: normalizarCodigo, codigoValido: codigoValido,
      gerarCodigo: gerarCodigo, novoEstado: novoEstado,
      adicionarJogador: adicionarJogador, removerJogador: removerJogador,
      podeComecar: podeComecar, comecar: comecar, sanitizarEstado: sanitizarEstado
    };
    return;
  }

  /* ---------- tela ---------- */
  var $app = document.getElementById('app');
  var $toast = document.getElementById('toast');
  var PREVIA = !!window.CUBIRDS_PREVIA ||
    /(?:\?|&)previa=1(?:&|$)/.test(location.search);
  var ui = {
    tela: 'inicio', apelido: '', codigoDigitado: '',
    estado: null, meuId: null, conexao: 'fechada',
    cliente: null, topico: null, chave: null, timers: [],
    ultimoEstadoEm: 0, entrouEm: 0, teste: false, toastTimer: null
  };
  try { ui.apelido = localStorage.getItem('cubirds-apelido') || ''; } catch (e) {}
  var salaUrl = normalizarCodigo(
    (new URLSearchParams(location.search)).get('sala') || '');
  if (codigoValido(salaUrl)) ui.codigoDigitado = salaUrl;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function toast(msg) {
    $toast.textContent = msg;
    $toast.classList.add('mostrar');
    clearTimeout(ui.toastTimer);
    ui.toastTimer = setTimeout(function () { $toast.classList.remove('mostrar'); }, 3200);
  }
  function novoId() {
    var a = new Uint8Array(8);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(a);
    else for (var i = 0; i < 8; i++) a[i] = Math.floor(Math.random() * 256);
    return 'j' + Array.prototype.map.call(a, function (b) {
      return ('0' + b.toString(16)).slice(-2);
    }).join('');
  }
  function limparTimers() {
    ui.timers.forEach(clearInterval); ui.timers = [];
  }
  function aCada(ms, fn) { ui.timers.push(setInterval(fn, ms)); }

  function logoHtml() {
    var src = window.CUBIRDS_LOGO || 'logo-cubirds.png?v=2';
    return '<div class="logo-topo"><img src="' + src + '" alt="CuBirds"></div>';
  }

  function renderInicio() {
    ui.tela = 'inicio';
    $app.innerHTML =
      (PREVIA ? '<p class="previaselo">PRÉVIA PARA APROVAÇÃO</p>' : '') +
      logoHtml() +
      '<p class="sub">Crie uma sala ou entre com o código de 3 letras.</p>' +
      '<div class="cartao">' +
        '<label for="apelido">Digite seu apelido</label>' +
        '<input id="apelido" maxlength="16" autocomplete="nickname" ' +
          'placeholder="Seu apelido" value="' + esc(ui.apelido) + '">' +
      '</div>' +
      '<div class="cartao">' +
        '<button class="btn-criar" id="criar">Criar uma sala</button>' +
      '</div>' +
      '<p class="ou">ou</p>' +
      '<div class="cartao">' +
        '<label for="codigo">Entrar numa sala</label>' +
        '<div class="linha-codigo">' +
          '<input id="codigo" maxlength="3" autocomplete="off" autocapitalize="characters" ' +
            'placeholder="ABC" value="' + esc(ui.codigoDigitado) + '">' +
          '<button class="btn-entrar" id="entrar">Entrar</button>' +
        '</div>' +
      '</div>' +
      '<p class="rodape">versão ' + VERSAO + '</p>';
    var apelido = document.getElementById('apelido');
    var codigo = document.getElementById('codigo');
    apelido.addEventListener('input', function () { ui.apelido = apelido.value; });
    codigo.addEventListener('input', function () {
      codigo.value = normalizarCodigo(codigo.value);
      ui.codigoDigitado = codigo.value;
    });
    codigo.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') entrarNaSala();
    });
    apelido.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') document.getElementById('criar').focus();
    });
    document.getElementById('criar').addEventListener('click', criarSala);
    document.getElementById('entrar').addEventListener('click', entrarNaSala);
  }

  function jogadoresHtml() {
    return '<ul class="jogadores">' + ui.estado.jogadores.map(function (j) {
      var selos = '';
      if (j.id === ui.estado.anfitriaoId) selos += '<span class="selo">anfitrião</span>';
      if (j.id === ui.meuId) selos += '<span class="selo voce">você</span>';
      return '<li class="jogador"><span class="avatar">' +
        esc((j.nome || '?').trim().charAt(0).toUpperCase() || '?') + '</span>' +
        '<span class="nome">' + esc(j.nome) + '</span>' + selos + '</li>';
    }).join('') + '</ul>';
  }
  function statusHtml() {
    if (ui.teste) return '<p class="status"><span class="ponto ok"></span>Sala teste neste aparelho</p>';
    if (PREVIA) return '<p class="status"><span class="ponto ok"></span>Prévia: entrada simulada</p>';
    if (ui.conexao === 'conectado') return '<p class="status"><span class="ponto ok"></span>Conectado</p>';
    if (ui.conexao === 'erro') return '<p class="status"><span class="ponto erro"></span>Sem conexão. Tentando de novo…</p>';
    return '<p class="status"><span class="ponto"></span>Conectando…</p>';
  }

  function renderHall() {
    ui.tela = 'hall';
    var souAnfitriao = ui.estado.anfitriaoId === ui.meuId;
    var pode = podeComecar(ui.estado);
    $app.innerHTML =
      (PREVIA ? '<p class="previaselo">PRÉVIA PARA APROVAÇÃO</p>' : '') +
      logoHtml() +
      '<h1>' + (souAnfitriao ? 'Sala criada' : 'Sala') + '</h1>' +
      '<div class="cartao">' +
        '<p class="codigo-legenda">Código da sala</p>' +
        '<p class="codigo-grande">' + esc(ui.estado.codigo) + '</p>' +
        '<p class="codigo-legenda">Passe o código para as pessoas entrarem.</p>' +
        statusHtml() +
        jogadoresHtml() +
        (ui.estado.jogadores.length < 2
          ? '<p class="aguardando">Aguardando as pessoas entrarem…</p>' : '') +
        '<div class="acoes">' +
          '<div class="acoes-duplas">' +
            '<button class="btn-secundario" id="copiar-codigo">Copiar código</button>' +
            '<button class="btn-secundario" id="copiar-link">Copiar convite</button>' +
          '</div>' +
          (souAnfitriao
            ? '<button class="btn-criar" id="comecar"' + (pode ? '' : ' disabled') +
              '>Começar o jogo</button>'
            : '<p class="aguardando">Aguardando o anfitrião começar…</p>') +
          '<button class="btn-sair" id="sair">Sair da sala</button>' +
        '</div>' +
      '</div>' +
      '<p class="rodape">versão ' + VERSAO + '</p>';
    document.getElementById('copiar-codigo').addEventListener('click', function () {
      copiar(ui.estado.codigo, 'Código copiado.');
    });
    document.getElementById('copiar-link').addEventListener('click', function () {
      copiar(linkConvite(), 'Convite copiado.');
    });
    var btn = document.getElementById('comecar');
    if (btn) btn.addEventListener('click', iniciarJogo);
    document.getElementById('sair').addEventListener('click', sairDaSala);
  }

  function renderJogo() {
    ui.tela = 'jogo';
    $app.innerHTML =
      (PREVIA ? '<p class="previaselo">PRÉVIA PARA APROVAÇÃO</p>' : '') +
      logoHtml() +
      '<p class="sub">Sala ' + esc(ui.estado.codigo) + '</p>' +
      '<div class="cartao">' +
        statusHtml() +
        jogadoresHtml() +
        '<p class="aguardando">A parte interna do jogo entra na próxima etapa.</p>' +
        '<div class="acoes"><button class="btn-sair" id="sair">Sair da sala</button></div>' +
      '</div>' +
      '<p class="rodape">versão ' + VERSAO + '</p>';
    document.getElementById('sair').addEventListener('click', sairDaSala);
  }
  function render() {
    if (!ui.estado) return renderInicio();
    if (ui.estado.fase === 'jogo') return renderJogo();
    return renderHall();
  }
  function linkConvite() {
    return location.origin + location.pathname + '?sala=' + ui.estado.codigo;
  }
  function copiar(texto, msg) {
    function feito() { toast(msg); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(texto).then(feito, function () { toast(texto); });
    } else toast(texto);
  }

  function apelidoValido() {
    var nome = String(ui.apelido || '').trim().slice(0, 16);
    if (!nome) {
      toast('Digite seu apelido primeiro.');
      var el = document.getElementById('apelido');
      if (el) { el.classList.add('tremer'); el.focus(); }
      return null;
    }
    ui.apelido = nome;
    try { localStorage.setItem('cubirds-apelido', nome); } catch (e) {}
    return nome;
  }

  /* ---------- salas ---------- */
  function criarSala() {
    var nome = apelidoValido();
    if (!nome) return;
    ui.meuId = novoId();
    ui.teste = false;
    ui.estado = novoEstado(gerarCodigo(), { id: ui.meuId, nome: nome });
    ui.entrouEm = Date.now();
    render();
    if (PREVIA) return simularConvidado();
    conectar(ui.estado.codigo);
  }
  function entrarNaSala() {
    var nome = apelidoValido();
    if (!nome) return;
    var codigo = normalizarCodigo(ui.codigoDigitado);
    if (!codigoValido(codigo)) {
      toast('Digite o código de 3 letras da sala.');
      var el = document.getElementById('codigo');
      if (el) { el.classList.add('tremer'); el.focus(); }
      return;
    }
    ui.meuId = novoId();
    ui.entrouEm = Date.now();
    if (codigo === CODIGO_TESTE) {
      ui.teste = true;
      ui.estado = novoEstado(CODIGO_TESTE, { id: ui.meuId, nome: nome });
      adicionarJogador(ui.estado, { id: 'jogador-2-teste', nome: 'Jogador 2' });
      render();
      return;
    }
    ui.teste = false;
    /* Estado provisório até o anfitrião responder com o hall de verdade. */
    ui.estado = {
      fase: 'hall', codigo: codigo, seq: 0,
      anfitriaoId: 'aguardando',
      jogadores: [{ id: ui.meuId, nome: nome }]
    };
    render();
    if (PREVIA) return simularAnfitriao(nome);
    conectar(codigo);
  }
  function iniciarJogo() {
    var r = comecar(ui.estado, ui.meuId);
    if (!r.ok) { toast(r.erro); return; }
    ui.estado.seq++;
    render();
    publicarEstado(true);
  }
  function sairDaSala() {
    if (ui.estado && !ui.teste && !PREVIA) {
      if (ui.estado.anfitriaoId === ui.meuId && ui.estado.jogadores.length > 1) {
        removerJogador(ui.estado, ui.meuId);
        ui.estado.seq++;
        publicarEstado(true);
      } else {
        publicar({ tipo: 'sair', id: ui.meuId });
      }
    }
    var cliente = ui.cliente;
    limparTimers();
    ui.cliente = null; ui.conexao = 'fechada';
    if (cliente) setTimeout(function () {
      try { cliente.end(true); } catch (e) {}
    }, 500);
    ui.estado = null; ui.meuId = null; ui.teste = false;
    renderInicio();
  }

  /* ---------- prévia simulada (só na prévia) ---------- */
  function simularConvidado() {
    setTimeout(function () {
      if (!ui.estado || ui.estado.fase !== 'hall') return;
      adicionarJogador(ui.estado, { id: 'convidado-previa', nome: 'Convidado' });
      ui.estado.seq++;
      render();
      toast('Convidado entrou na sala.');
    }, 2200);
  }
  function simularAnfitriao(nome) {
    setTimeout(function () {
      if (!ui.estado) return;
      ui.estado = novoEstado(ui.estado.codigo, { id: 'anfitriao-previa', nome: 'Anfitrião' });
      adicionarJogador(ui.estado, { id: ui.meuId, nome: nome });
      render();
      toast('Você entrou na sala.');
    }, 1200);
  }

  /* ---------- ligação entre aparelhos (MQTT, como no Odin) ---------- */
  function sha256Hex(texto) {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto))
      .then(function (buf) {
        return Array.prototype.map.call(new Uint8Array(buf), function (b) {
          return ('0' + b.toString(16)).slice(-2);
        }).join('');
      });
  }
  function prepararCanal(codigo) {
    return Promise.all([
      sha256Hex('cubirds-sala:' + codigo),
      crypto.subtle.digest('SHA-256', new TextEncoder().encode('cubirds-chave:' + codigo))
        .then(function (buf) {
          return crypto.subtle.importKey('raw', buf, 'AES-GCM', false, ['encrypt', 'decrypt']);
        })
    ]).then(function (r) {
      ui.topico = 'cubirds-celulares/v1/' + r[0].slice(0, 40);
      ui.chave = r[1];
    });
  }
  function cifrar(obj) {
    var iv = crypto.getRandomValues(new Uint8Array(12));
    return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, ui.chave,
      new TextEncoder().encode(JSON.stringify(obj))).then(function (buf) {
      var dados = new Uint8Array(buf), junto = new Uint8Array(12 + dados.length);
      junto.set(iv); junto.set(dados, 12);
      var bin = '';
      junto.forEach(function (b) { bin += String.fromCharCode(b); });
      return btoa(bin);
    });
  }
  function decifrar(texto) {
    var bin = atob(texto), junto = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) junto[i] = bin.charCodeAt(i);
    return crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: junto.slice(0, 12) }, ui.chave, junto.slice(12)
    ).then(function (buf) {
      return JSON.parse(new TextDecoder().decode(buf));
    });
  }
  function publicar(obj, reter) {
    if (!ui.cliente || !ui.topico || !ui.chave) return;
    cifrar(obj).then(function (texto) {
      if (ui.cliente && ui.cliente.connected) {
        ui.cliente.publish(ui.topico, texto, { qos: 1, retain: !!reter });
      }
    }).catch(function () {});
  }
  function publicarEstado(reter) {
    if (ui.estado) publicar({ tipo: 'estado', estado: ui.estado }, reter);
  }
  function souAnfitriao() { return ui.estado && ui.estado.anfitriaoId === ui.meuId; }
  function pedirEntrada() {
    publicar({ tipo: 'entrar', id: ui.meuId, nome: ui.apelido });
  }

  function aoReceber(msg) {
    if (!msg || !ui.estado) return;
    if (msg.tipo === 'estado') {
      var novo = sanitizarEstado(msg.estado);
      if (!novo || novo.codigo !== ui.estado.codigo) return;
      var euEstou = novo.jogadores.some(function (j) { return j.id === ui.meuId; });
      if (souAnfitriao() && novo.anfitriaoId !== ui.meuId &&
          Date.now() - ui.ultimoEstadoEm < 20000 && novo.seq <= ui.estado.seq) return;
      if (!euEstou && novo.seq > 0) {
        if (ui.estado.seq > 0) {
          toast('Você saiu da sala.');
          desconectar(); ui.estado = null; renderInicio();
        } else {
          /* Ainda esperando o anfitrião me colocar no hall. */
          ui.ultimoEstadoEm = Date.now();
          pedirEntrada();
        }
        return;
      }
      var igual = novo.seq === ui.estado.seq && novo.fase === ui.estado.fase &&
        novo.anfitriaoId === ui.estado.anfitriaoId &&
        JSON.stringify(novo.jogadores) === JSON.stringify(ui.estado.jogadores);
      if (igual) { ui.ultimoEstadoEm = Date.now(); return; }
      if (novo.seq >= ui.estado.seq) {
        var antes = ui.estado.jogadores.length;
        ui.estado = novo;
        ui.ultimoEstadoEm = Date.now();
        render();
        if (euEstou && novo.jogadores.length > antes && novo.fase === 'hall') {
          var ultimo = novo.jogadores[novo.jogadores.length - 1];
          if (ultimo.id !== ui.meuId) toast(ultimo.nome + ' entrou na sala.');
        }
      }
      return;
    }
    if (!souAnfitriao()) return;
    if (msg.tipo === 'entrar' && msg.id && msg.id !== ui.meuId) {
      var antes2 = ui.estado.jogadores.length;
      var r = adicionarJogador(ui.estado,
        { id: String(msg.id).slice(0, 40), nome: String(msg.nome || 'Jogador').slice(0, 16) });
      if (r.ok) {
        ui.estado.seq++;
        publicarEstado(true);
        if (ui.estado.jogadores.length > antes2) {
          render();
          toast(String(msg.nome || 'Jogador') + ' entrou na sala.');
        }
      } else {
        publicar({ tipo: 'recusa', para: msg.id, erro: r.erro });
      }
    }
    if (msg.tipo === 'sair' && msg.id) {
      removerJogador(ui.estado, msg.id);
      ui.estado.seq++;
      publicarEstado(true);
      render();
    }
  }

  function conectar(codigo, brokerIdx) {
    brokerIdx = brokerIdx || 0;
    ui.brokerIdx = brokerIdx;
    ui.conexao = 'conectando';
    if (!window.mqtt || !window.crypto || !crypto.subtle) {
      ui.conexao = 'erro';
      toast('Este navegador não conseguiu ligar as salas. Tente de novo.');
      render();
      return;
    }
    prepararCanal(codigo).then(function () {
      if (!ui.estado || ui.estado.codigo !== codigo) return;
      var cliente = window.mqtt.connect(BROKERS[brokerIdx % BROKERS.length], {
        protocolVersion: 4, reconnectPeriod: 2500, connectTimeout: 8000,
        clientId: 'cubirds-' + ui.meuId
      });
      ui.cliente = cliente;
      var conectou = false;
      cliente.on('connect', function () {
        conectou = true;
        ui.conexao = 'conectado';
        cliente.subscribe(ui.topico, { qos: 1 });
        if (souAnfitriao()) publicarEstado(true); else pedirEntrada();
        render();
      });
      cliente.on('message', function (topico, payload) {
        decifrar(payload.toString()).then(function (msg) {
          if (msg && msg.tipo === 'recusa' && msg.para === ui.meuId) {
            toast(msg.erro || 'Não deu para entrar nessa sala.');
            desconectar(); ui.estado = null; renderInicio();
            return;
          }
          aoReceber(msg);
        }).catch(function () {});
      });
      cliente.on('error', function () {
        if (!conectou && brokerIdx + 1 < BROKERS.length) {
          try { cliente.end(true); } catch (e) {}
          if (ui.cliente === cliente) conectar(codigo, brokerIdx + 1);
        } else { ui.conexao = 'erro'; render(); }
      });
      cliente.on('close', function () {
        if (ui.cliente === cliente && ui.estado) { ui.conexao = 'conectando'; render(); }
      });
      limparTimers();
      aCada(4000, function () {
        if (!ui.estado) return;
        if (souAnfitriao()) publicarEstado(true);
        else if (!ui.estado.jogadores.some(function (j) { return j.id === ui.meuId; }) ||
                 ui.estado.seq === 0) pedirEntrada();
        if (!souAnfitriao() && ui.estado.seq === 0 &&
            Date.now() - ui.entrouEm > 7000) {
          if (ui.brokerIdx + 1 < BROKERS.length) {
            /* O anfitrião pode ter caído para outro servidor. */
            var codigoAtual = ui.estado.codigo, proximo = ui.brokerIdx + 1;
            desconectar();
            ui.entrouEm = Date.now();
            conectar(codigoAtual, proximo);
          } else {
            toast('Não encontrei essa sala. Confira o código de 3 letras.');
            desconectar(); ui.estado = null; renderInicio();
          }
        }
      });
    }).catch(function () {
      ui.conexao = 'erro';
      toast('Não consegui preparar a sala neste navegador. Tente de novo.');
      render();
    });
  }
  function desconectar() {
    limparTimers();
    if (ui.cliente) { try { ui.cliente.end(true); } catch (e) {} ui.cliente = null; }
    ui.conexao = 'fechada';
  }

  renderInicio();
})();
