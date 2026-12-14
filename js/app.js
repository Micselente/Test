(function () {
  'use strict';

  var DATA = window.TRAINER_DATA;
  var LS_KEY = 'terekh_trainer_v1';
  var DAY = 24 * 60 * 60 * 1000;
  var INTERVALS = [0, 1, 3, 7, 16, 35]; // days by Leitner box
  var EXAM_COUNT = 20;
  var EXAM_MINUTES = 20;
  var EXAM_MS = EXAM_MINUTES * 60 * 1000;

  var SECTION_TITLE = {};
  DATA.sections.forEach(function (s) { SECTION_TITLE[s.id] = s.title; });

  // stable pseudo-random order for card sorting
  var ORDER = {};
  DATA.cards.forEach(function (c, i) { ORDER[c.id] = (i * 2654435761) % 1000003; });

  function $(id) { return document.getElementById(id); }
  function now() { return Date.now(); }
  function shuffle(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }
  function fmtTime(ms) {
    var total = Math.max(0, Math.ceil(ms / 1000));
    var m = Math.floor(total / 60), s = total % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function fmtDate(ts) {
    try { return new Date(ts).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }); }
    catch (e) { return new Date(ts).toISOString(); }
  }
  function fmtDuration(ms) {
    var total = Math.max(0, Math.round(ms / 1000));
    var m = Math.floor(total / 60), s = total % 60;
    return m + ' мин ' + (s < 10 ? '0' : '') + s + ' с';
  }

  // ---------- state ----------
  function defaultState() {
    return { cardProgress: {}, exam: null, history: [] };
  }
  function loadState() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (!raw) return defaultState();
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return defaultState();
      if (!parsed.cardProgress) parsed.cardProgress = {};
      if (!parsed.history) parsed.history = [];
      if (parsed.exam === undefined) parsed.exam = null;
      return parsed;
    } catch (e) { return defaultState(); }
  }
  var state = loadState();
  function save() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) { /* storage unavailable */ }
  }

  // ---------- tabs ----------
  var tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));
  function setView(name) {
    tabs.forEach(function (t) {
      var on = t.dataset.view === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    ['cards', 'browse', 'exam', 'stats'].forEach(function (v) {
      var el = $('view-' + v);
      if (el) el.classList.toggle('active', v === name);
    });
    if (name === 'cards') renderCards();
    if (name === 'exam') renderExam();
    if (name === 'stats') renderStats();
    if (name === 'browse') renderBrowse();
  }
  tabs.forEach(function (t) {
    t.addEventListener('click', function () { setView(t.dataset.view); });
  });

  // ---------- header ----------
  function scoreCounts() {
    var total = DATA.cards.length, known = 0, learning = 0, due = 0, ts = now();
    DATA.cards.forEach(function (c) {
      var p = state.cardProgress[c.id];
      if (!p) { due++; return; }
      if (p.box >= 5) known++;
      else { learning++; if (p.due <= ts) due++; }
    });
    return { total: total, known: known, learning: learning, due: due, fresh: total - known - learning };
  }
  function updateHeader() {
    var c = scoreCounts();
    var box = $('headerStats');
    box.innerHTML = '';
    [
      ['Карточек', c.total],
      ['Выучено', c.known],
      ['К повторению', c.due],
      ['Вопросов в банке', DATA.quiz.length]
    ].forEach(function (pair) {
      var chip = document.createElement('span');
      chip.className = 'chip';
      chip.appendChild(document.createTextNode(pair[0] + ': '));
      var b = document.createElement('b');
      b.textContent = pair[1];
      chip.appendChild(b);
      box.appendChild(chip);
    });
    var tb = $('tabCardsBadge');
    if (tb) tb.textContent = c.due;
  }

  // ---------- cards ----------
  var currentCard = null;
  var revealed = false;

  function filteredCards() {
    var topic = $('cardTopic').value;
    var status = $('cardStatus').value;
    var q = $('cardSearch').value.trim().toLowerCase();
    var onlyDue = $('onlyDue').checked;
    var ts = now();
    var list = DATA.cards.filter(function (c) {
      if (topic !== 'all' && c.section !== topic) return false;
      var p = state.cardProgress[c.id];
      if (status === 'new' && p) return false;
      if (status === 'learning' && (!p || p.box >= 5)) return false;
      if (status === 'known' && !(p && p.box >= 5)) return false;
      if (onlyDue && p && p.due > ts) return false;
      if (q && (c.q + ' ' + c.a).toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
    list.sort(function (a, b) {
      var pa = state.cardProgress[a.id], pb = state.cardProgress[b.id];
      var da = pa ? pa.due : 0, db = pb ? pb.due : 0;
      if (da !== db) return da - db;
      var la = pa ? (pa.last || 0) : 0, lb = pb ? (pb.last || 0) : 0;
      if (la !== lb) return la - lb;
      return ORDER[a.id] - ORDER[b.id];
    });
    return list;
  }

  function cardSourceText(c) {
    if (c.source) return 'Источник: ' + c.source;
    return 'Раздел: ' + (SECTION_TITLE[c.section] || c.section);
  }

  var BY_ID = {};
  DATA.cards.forEach(function (c) { BY_ID[c.id] = c; });
  var session = { queue: [], know: {}, dont: {}, total: 0 };
  function buildSession() {
    var list = filteredCards();
    session = { queue: list.map(function (c) { return c.id; }), know: {}, dont: {}, total: list.length };
  }
  function rebuildCards() { buildSession(); renderCards(); }
  function cleanQ(s) { return String(s).replace(/^(\d+\.\d+)(?=[^\d\s.])/, '$1 '); }

  function renderCards() {
    var s = session, k = Object.keys(s.know).length, d = Object.keys(s.dont).length, t = s.total;
    $('cardPos').innerHTML = '<b>' + (t ? 'Пройдено ' + k + ' из ' + t : 'Нет карточек') + '</b>';
    $('cardTally').textContent = 'Знаю ' + k + ' · Повторить ' + d + ' · Осталось ' + s.queue.length;
    $('barKnow').style.width = (t ? k / t * 100 : 0) + '%';
    $('barDont').style.width = (t ? d / t * 100 : 0) + '%';
    if (!s.queue.length) {
      currentCard = null;
      $('cardBox').classList.add('hidden');
      $('cardEmpty').classList.remove('hidden');
      $('cardEmpty').querySelector('b').textContent = t ? 'Готово! Все карточки пройдены' : 'Карточек не найдено';
      $('cardEmptyText').textContent = t ? 'Нажмите «Начать заново» или выберите другую тему.' : 'Нет карточек под текущие фильтры. Попробуйте снять «Только к повторению» или сменить тему.';
      return;
    }
    $('cardEmpty').classList.add('hidden');
    $('cardBox').classList.remove('hidden');
    var c = BY_ID[s.queue[0]];
    currentCard = c;
    revealed = false;
    var p = state.cardProgress[c.id];
    $('cardTopicLabel').textContent = SECTION_TITLE[c.section] || c.section;
    var boxLabel = $('cardBoxLabel');
    if (!p) boxLabel.textContent = 'Новая карточка';
    else if (p.box >= 5) boxLabel.textContent = 'Выучена · коробка ' + p.box + '/5';
    else boxLabel.textContent = 'Коробка ' + p.box + '/5 · повтор через ' + INTERVALS[p.box] + ' дн.';
    $('cardQuestion').textContent = cleanQ(c.q);
    $('cardAnswer').textContent = c.a;
    $('cardSource').textContent = cardSourceText(c);
    $('cardAnswerWrap').classList.add('hidden');
    $('btnReveal').classList.remove('hidden');
    $('btnKnow').classList.add('hidden');
    $('btnDont').classList.add('hidden');
  }

  function revealCard() {
    if (!currentCard || revealed) return;
    revealed = true;
    $('cardAnswerWrap').classList.remove('hidden');
    $('btnReveal').classList.add('hidden');
    $('btnKnow').classList.remove('hidden');
    $('btnDont').classList.remove('hidden');
    $('btnKnow').focus();
  }

  function gradeCard(known) {
    if (!currentCard || !revealed) return;
    var id = currentCard.id;
    var p = state.cardProgress[id] || { box: 0, due: 0, last: 0, seen: 0, known: 0, lapses: 0 };
    p.seen++;
    if (known) {
      p.known++;
      p.box = Math.min(5, p.box + 1);
      p.due = now() + INTERVALS[p.box] * DAY;
    } else {
      p.box = 1;
      p.due = now();
      p.lapses++;
    }
    p.last = now();
    state.cardProgress[id] = p;
    var q = session.queue;
    q.shift();
    if (known) { delete session.dont[id]; session.know[id] = 1; }
    else { session.dont[id] = 1; q.splice(Math.min(3, q.length), 0, id); } // «не знаю» вернётся через 3 карточки
    save();
    updateHeader();
    renderCards();
  }

  // ---------- exam ----------
  var examTimerId = null;

  function pickBalanced(pool, n, scope) {
    if (scope !== 'all') return shuffle(pool.slice()).slice(0, n);
    var groups = {};
    pool.forEach(function (q) {
      if (!groups[q.topic]) groups[q.topic] = [];
      groups[q.topic].push(q);
    });
    var keys = shuffle(Object.keys(groups));
    keys.forEach(function (k) { shuffle(groups[k]); });
    var picked = [];
    while (picked.length < n) {
      var added = false;
      for (var i = 0; i < keys.length && picked.length < n; i++) {
        var g = groups[keys[i]];
        if (g.length) { picked.push(g.pop()); added = true; }
      }
      if (!added) break;
    }
    return picked;
  }

  function startExam() {
    if (state.exam && !state.exam.finished) { setView('exam'); renderExam(); return; }
    if (state.exam && state.exam.finished) { renderExam(); return; }
    var variant = $('examVariant').value;
    var picked;
    if (variant !== 'random') {
      var v = (DATA.variants || []).filter(function (x) { return x.id === variant; })[0];
      if (!v || v.questions.length !== EXAM_COUNT) {
        alert('Вариант ' + variant + ' недоступен.');
        return;
      }
      picked = v.questions;
    } else {
      var pool = DATA.quiz.slice();
      if (pool.length < EXAM_COUNT) {
        alert('В банке меньше ' + EXAM_COUNT + ' вопросов — экзамен недоступен.');
        return;
      }
      picked = pickBalanced(pool, EXAM_COUNT, 'all');
    }
    var questions = picked.map(function (q) {
      var opts = q.options.map(function (label, i) { return { label: label, correct: i === q.correct }; });
      shuffle(opts);
      return {
        id: q.id, topic: q.topic || ('t' + q.topic_num), topicLabel: q.topicLabel || q.topic || '', q: q.q,
        options: opts.map(function (o) { return o.label; }),
        correct: opts.findIndex(function (o) { return o.correct; }),
        explanation: q.explanation || '',
        source: q.source || ''
      };
    });
    state.exam = {
      startedAt: now(),
      deadline: now() + EXAM_MS,
      scope: variant,
      variant: variant === 'random' ? null : variant,
      questions: questions,
      answers: {},
      index: 0,
      finished: false
    };
    save();
    renderExam();
    ensureTimer();
  }

  function unansweredCount() {
    if (!state.exam) return 0;
    var n = 0;
    state.exam.questions.forEach(function (q) {
      if (state.exam.answers[q.id] === undefined) n++;
    });
    return n;
  }

  function finishExam() {
    var ex = state.exam;
    if (!ex || ex.finished) return;
    ex.finished = true;
    ex.finishedAt = now();
    var score = 0;
    ex.questions.forEach(function (q) {
      if (ex.answers[q.id] === q.correct) score++;
    });
    ex.score = score;
    state.history.push({
      date: ex.finishedAt,
      score: score,
      total: ex.questions.length,
      duration: Math.round((ex.finishedAt - ex.startedAt) / 1000),
      scope: ex.scope
    });
    if (state.history.length > 30) state.history = state.history.slice(-30);
    save();
    renderExam();
    updateHeader();
    if (examTimerId) { clearInterval(examTimerId); examTimerId = null; }
  }

  function ensureTimer() {
    if (examTimerId) return;
    examTimerId = setInterval(function () {
      if (!state.exam || state.exam.finished) {
        if (examTimerId) { clearInterval(examTimerId); examTimerId = null; }
        return;
      }
      var left = state.exam.deadline - now();
      var t = $('examTimer');
      if (t) {
        t.textContent = fmtTime(left);
        t.classList.toggle('warn', left <= 5 * 60 * 1000 && left > 60 * 1000);
        t.classList.toggle('danger', left <= 60 * 1000);
      }
      if (left <= 0) finishExam();
    }, 250);
  }

  function renderExam() {
    var ex = state.exam;
    var startP = $('examStart'), runP = $('examRun'), resP = $('examResult');
    startP.classList.add('hidden');
    runP.classList.add('hidden');
    resP.classList.add('hidden');
    if (!ex) {
      startP.classList.remove('hidden');
      $('btnStartExam').disabled = false;
      $('examLocked').classList.add('hidden');
      return;
    }
    if (ex.finished) { resP.classList.remove('hidden'); renderExamResult(); return; }
    runP.classList.remove('hidden');
    renderExamQuestion();
    ensureTimer();
    var left = ex.deadline - now();
    var t = $('examTimer');
    if (t) t.textContent = fmtTime(left);
  }

  function renderExamQuestion() {
    var ex = state.exam;
    if (!ex || ex.finished) return;
    if (ex.index < 0) ex.index = 0;
    if (ex.index >= ex.questions.length) ex.index = ex.questions.length - 1;
    var q = ex.questions[ex.index];
    $('examPos').textContent = String(ex.index + 1);
    $('examTotal').textContent = String(ex.questions.length);
    $('examBar').style.width = Math.round(ex.index / ex.questions.length * 100) + '%';
    $('examQuestion').textContent = q.q;
    var box = $('examOptions');
    box.innerHTML = '';
    var keys = ['А', 'Б', 'В', 'Г', 'Д', 'Е'];
    var chosen = ex.answers[q.id];
    q.options.forEach(function (label, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'opt' + (chosen === i ? ' selected' : '');
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', chosen === i ? 'true' : 'false');
      var k = document.createElement('span');
      k.className = 'key';
      k.textContent = keys[i] || String(i + 1);
      var tx = document.createElement('span');
      tx.textContent = label;
      b.appendChild(k);
      b.appendChild(tx);
      b.addEventListener('click', function () {
        state.exam.answers[q.id] = i;
        save();
        renderExamQuestion();
      });
      box.appendChild(b);
    });
    $('btnExamPrev').disabled = ex.index === 0;
    $('btnExamNext').textContent = ex.index === ex.questions.length - 1 ? 'Завершить' : 'Далее →';
    var dots = $('examDots');
    dots.innerHTML = '';
    ex.questions.forEach(function (qq, i) {
      var d = document.createElement('button');
      d.type = 'button';
      d.className = 'dot' + (ex.answers[qq.id] !== undefined ? ' answered' : '') + (i === ex.index ? ' current' : '');
      d.textContent = String(i + 1);
      d.title = 'Вопрос ' + (i + 1);
      d.addEventListener('click', function () { state.exam.index = i; save(); renderExamQuestion(); });
      dots.appendChild(d);
    });
  }

  function renderExamResult() {
    var ex = state.exam;
    var res = $('examResult');
    res.innerHTML = '';
    var score = ex.score || 0;
    var total = ex.questions.length;
    var pct = total ? Math.round(score / total * 100) : 0;
    var h = document.createElement('h2');
    h.textContent = ex.variant ? 'Результат экзамена — вариант ' + ex.variant : 'Результат экзамена — случайная выборка';
    res.appendChild(h);

    var scoreRow = document.createElement('div');
    scoreRow.className = 'result-score';
    var big = document.createElement('span');
    big.className = 'big';
    big.textContent = score + ' / ' + total;
    var sub = document.createElement('span');
    sub.className = 'sub';
    sub.textContent = pct + '% верных · ' + fmtDuration(ex.finishedAt - ex.startedAt) + ' · попытка использована';
    scoreRow.appendChild(big);
    scoreRow.appendChild(sub);
    res.appendChild(scoreRow);

    var badge = document.createElement('span');
    badge.className = 'result-badge ' + (pct >= 60 ? 'pass' : 'fail');
    badge.textContent = pct >= 60 ? 'Более половины верно' : 'Меньше половины верно';
    res.appendChild(badge);

    var bar = document.createElement('div');
    bar.className = 'bar';
    bar.style.margin = '14px 0 6px';
    var fill = document.createElement('span');
    fill.style.width = pct + '%';
    bar.appendChild(fill);
    res.appendChild(bar);

    var note = document.createElement('p');
    note.className = 'lead';
    note.style.marginTop = '12px';
    note.textContent = 'Попытка одна. Чтобы пройти заново, сбросьте её в разделе «Статистика».';
    res.appendChild(note);

    var list = document.createElement('div');
    list.className = 'review-list';
    ex.questions.forEach(function (q, idx) {
      var user = ex.answers[q.id];
      var ok = user === q.correct;
      var item = document.createElement('div');
      item.className = 'review-item ' + (ok ? 'ok' : 'bad');
      var rq = document.createElement('div');
      rq.className = 'rq';
      rq.textContent = (idx + 1) + '. ' + q.q;
      item.appendChild(rq);
      var ra = document.createElement('div');
      ra.className = 'ra' + (ok ? '' : ' user-wrong');
      ra.textContent = user === undefined ? 'Ваш ответ: — (нет ответа)' : 'Ваш ответ: ' + q.options[user];
      item.appendChild(ra);
      if (!ok) {
        var rc = document.createElement('div');
        rc.className = 'ra';
        rc.textContent = 'Верный ответ: ' + q.options[q.correct];
        item.appendChild(rc);
      }
      if (q.explanation) {
        var re = document.createElement('div');
        re.className = 'ra exp';
        re.textContent = q.explanation;
        item.appendChild(re);
      }
      if (q.source) {
        var rs = document.createElement('div');
        rs.className = 'ra exp';
        rs.textContent = 'Источник: ' + sourceText(q.source);
        item.appendChild(rs);
      }
      list.appendChild(item);
    });
    res.appendChild(list);
  }

  function sourceText(src) {
    if (typeof src === 'string') return src;
    if (!src || typeof src !== 'object') return '';
    var f = src.file || '';
    var loc = src.location || (src.page ? 'стр. ' + src.page : '');
    return (f + (loc ? ', ' + loc : '')).trim();
  }

  // ---------- stats ----------
  function renderStats() {
    var c = scoreCounts();
    var grid = $('statsSummary');
    grid.innerHTML = '';
    [
      ['Всего карточек', c.total],
      ['Новые', c.fresh],
      ['В процессе', c.learning],
      ['Выучено', c.known],
      ['К повторению', c.due]
    ].forEach(function (pair) {
      var d = document.createElement('div');
      d.className = 'stat-box';
      var v = document.createElement('div');
      v.className = 'v';
      v.textContent = pair[1];
      var l = document.createElement('div');
      l.className = 'l';
      l.textContent = pair[0];
      d.appendChild(v); d.appendChild(l);
      grid.appendChild(d);
    });

    var topicsBox = $('statsTopics');
    topicsBox.innerHTML = '';
    var bySection = {};
    DATA.cards.forEach(function (card) {
      if (!bySection[card.section]) bySection[card.section] = { total: 0, known: 0 };
      bySection[card.section].total++;
      var p = state.cardProgress[card.id];
      if (p && p.box >= 5) bySection[card.section].known++;
    });
    DATA.sections.forEach(function (s) {
      var st = bySection[s.id] || { total: 0, known: 0 };
      var row = document.createElement('div');
      row.className = 'topic-stat';
      var t = document.createElement('div');
      t.className = 't';
      t.textContent = s.title;
      var b = document.createElement('div');
      b.className = 'bar';
      var f = document.createElement('span');
      f.style.width = (st.total ? Math.round(st.known / st.total * 100) : 0) + '%';
      b.appendChild(f);
      var n = document.createElement('div');
      n.className = 'n';
      n.textContent = st.known + ' / ' + st.total;
      row.appendChild(t); row.appendChild(b); row.appendChild(n);
      topicsBox.appendChild(row);
    });

    var hist = $('examHistory');
    hist.innerHTML = '';
    if (!state.history.length) {
      var p = document.createElement('p');
      p.className = 'lead';
      p.style.margin = '0';
      p.textContent = 'Попыток ещё нет.';
      hist.appendChild(p);
    } else {
      state.history.slice().reverse().forEach(function (h) {
        var item = document.createElement('div');
        item.className = 'history-item';
        var left = document.createElement('span');
        left.textContent = fmtDate(h.date);
        var right = document.createElement('span');
        var b = document.createElement('b');
        b.textContent = h.score + ' / ' + h.total;
        right.appendChild(b);
        right.appendChild(document.createTextNode(' · ' + Math.round(h.score / h.total * 100) + '% · ' + Math.round(h.duration / 60) + ' мин'));
        item.appendChild(left); item.appendChild(right);
        hist.appendChild(item);
      });
    }
  }

  function fillExamVariants() {
    var sel = $('examVariant');
    sel.innerHTML = '';
    var all = document.createElement('option');
    all.value = 'random';
    all.textContent = 'Случайно: 20 из 60 тем';
    sel.appendChild(all);
    (DATA.variants || []).forEach(function (v) {
      var o = document.createElement('option');
      o.value = v.id;
      o.textContent = 'Вариант ' + v.id + ' (' + v.questions.length + ' вопросов)';
      sel.appendChild(o);
    });
  }

  function fillCardTopics() {
    var sel = $('cardTopic');
    sel.innerHTML = '';
    var all = document.createElement('option');
    all.value = 'all';
    all.textContent = 'Все темы (' + DATA.cards.length + ')';
    sel.appendChild(all);
    var counts = {};
    DATA.cards.forEach(function (c) { counts[c.section] = (counts[c.section] || 0) + 1; });
    DATA.sections.forEach(function (s) {
      var o = document.createElement('option');
      o.value = s.id;
      o.textContent = s.title + ' (' + (counts[s.id] || 0) + ')';
      sel.appendChild(o);
    });
    // sections present in data but not in DATA.sections
    Object.keys(counts).forEach(function (id) {
      if (SECTION_TITLE[id] && DATA.sections.some(function (s) { return s.id === id; })) return;
      if (!SECTION_TITLE[id]) {
        var o2 = document.createElement('option');
        o2.value = id;
        o2.textContent = id + ' (' + counts[id] + ')';
        sel.appendChild(o2);
      }
    });
  }

  // ---------- events ----------
  $('cardTopic').addEventListener('change', rebuildCards);
  $('cardStatus').addEventListener('change', rebuildCards);
  $('cardSearch').addEventListener('input', rebuildCards);
  $('onlyDue').addEventListener('change', rebuildCards);
  $('btnReveal').addEventListener('click', revealCard);
  $('btnKnow').addEventListener('click', function () { gradeCard(true); });
  $('btnDont').addEventListener('click', function () { gradeCard(false); });

  $('btnStartExam').addEventListener('click', startExam);
  $('btnExamPrev').addEventListener('click', function () {
    if (!state.exam || state.exam.index <= 0) return;
    state.exam.index--;
    save();
    renderExamQuestion();
  });
  $('btnExamNext').addEventListener('click', function () {
    var ex = state.exam;
    if (!ex || ex.finished) return;
    if (ex.index < ex.questions.length - 1) {
      ex.index++;
      save();
      renderExamQuestion();
      return;
    }
    var miss = unansweredCount();
    if (miss > 0 && !window.confirm('Без ответа осталось вопросов: ' + miss + '. Завершить экзамен?')) return;
    finishExam();
  });

  $('btnResetCards').addEventListener('click', function () {
    if (!window.confirm('Сбросить весь прогресс карточек?')) return;
    state.cardProgress = {};
    save();
    rebuildCards(); updateHeader();
    if ($('view-stats').classList.contains('active')) renderStats();
  });
  $('btnResetExam').addEventListener('click', function () {
    if (!window.confirm('Сбросить текущую/последнюю попытку экзамена? История попыток сохранится.')) return;
    state.exam = null;
    save();
    renderExam(); updateHeader();
  });
  $('btnResetAll').addEventListener('click', function () {
    if (!window.confirm('Сбросить всё: прогресс карточек, попытку и историю экзаменов?')) return;
    state = defaultState();
    save();
    rebuildCards(); renderExam(); renderStats(); updateHeader();
  });

  // ---------- browse (прогресс не затрагивается) ----------
  var br = { list: [], i: 0, mode: 'flip' };
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function brSrc() { return $('brSource').value; }
  function fillBrTopics() {
    var sel = $('brTopic'), counts = {};
    DATA.cards.forEach(function (c) { counts[c.section] = (counts[c.section] || 0) + 1; });
    sel.innerHTML = '';
    var all = el('option', '', 'Все темы (' + DATA.cards.length + ')'); all.value = 'all'; sel.appendChild(all);
    DATA.sections.forEach(function (s) {
      var o = el('option', '', s.title + ' (' + (counts[s.id] || 0) + ')'); o.value = s.id; sel.appendChild(o);
    });
  }
  function brItems() {
    var src = brSrc(), topic = $('brTopic').value, q = $('brSearch').value.trim().toLowerCase();
    return (src === 'cards' ? DATA.cards : DATA.quiz).filter(function (x) {
      if (src === 'cards' && topic !== 'all' && x.section !== topic) return false;
      return !q || (x.q + ' ' + (x.a || x.options.join(' '))).toLowerCase().indexOf(q) !== -1;
    });
  }
  function brAnswer(x, wrap) {
    if (brSrc() === 'cards') {
      var a = el('div', 'card-answer');
      a.appendChild(el('div', 'card-answer-text', x.a));
      a.appendChild(el('div', 'card-source', cardSourceText(x)));
      wrap.appendChild(a);
      return;
    }
    var o = el('div', 'br-opts');
    x.options.forEach(function (t, i) { o.appendChild(el('div', 'br-opt' + (i === x.correct ? ' right' : ''), (i === x.correct ? '✓ ' : '') + t)); });
    wrap.appendChild(o);
    if (x.explanation) wrap.appendChild(el('div', 'br-expl', x.explanation));
    var s = sourceText(x.source);
    if (s) wrap.appendChild(el('div', 'card-source', 'Источник: ' + s));
  }
  function renderBrowse() {
    br.list = brItems();
    var n = br.list.length, flip = br.mode === 'flip';
    $('brTopic').disabled = brSrc() !== 'cards';
    $('brEmpty').classList.toggle('hidden', n > 0);
    $('brFlip').classList.toggle('hidden', !n || !flip);
    $('brList').classList.toggle('hidden', !n || flip);
    Array.prototype.forEach.call($('brMode').children, function (b) { b.classList.toggle('on', b.dataset.mode === br.mode); });
    if (!n) return;
    if (flip) { br.i = Math.max(0, Math.min(br.i, n - 1)); renderBrFlip(); } else renderBrList();
  }
  function renderBrFlip() {
    var x = br.list[br.i], n = br.list.length, card = $('brCard');
    card.innerHTML = '';
    var meta = el('div', 'card-meta');
    meta.appendChild(el('span', 'pill', brSrc() === 'cards' ? (SECTION_TITLE[x.section] || x.section) : (x.topicLabel || x.topic)));
    card.appendChild(meta);
    card.appendChild(el('div', 'card-question', cleanQ(x.q)));
    brAnswer(x, card);
    $('brRange').max = n; $('brRange').value = br.i + 1;
    $('brPos').textContent = (br.i + 1) + ' из ' + n;
    $('brPrev').disabled = br.i === 0;
    $('brNext').disabled = br.i === n - 1;
  }
  function renderBrList() {
    var box = $('brItemsBox');
    box.innerHTML = '';
    br.list.forEach(function (x) {
      var d = el('details', 'br-item');
      d.appendChild(el('summary', '', cleanQ(x.q)));
      var body = el('div', 'br-body');
      brAnswer(x, body);
      d.appendChild(body);
      box.appendChild(d);
    });
    $('brCount').textContent = 'Найдено: ' + br.list.length;
    $('brToggle').dataset.open = '';
    $('brToggle').textContent = 'Раскрыть все';
  }
  function brGo(d) {
    var j = br.i + d;
    if (br.mode !== 'flip' || j < 0 || j >= br.list.length) return;
    br.i = j; renderBrFlip();
  }
  function brReset() { br.i = 0; renderBrowse(); }
  $('brSource').addEventListener('change', brReset);
  $('brTopic').addEventListener('change', brReset);
  $('brSearch').addEventListener('input', brReset);
  $('brPrev').addEventListener('click', function () { brGo(-1); });
  $('brNext').addEventListener('click', function () { brGo(1); });
  $('brRange').addEventListener('input', function () { br.i = (+this.value) - 1; renderBrFlip(); });
  $('brMode').addEventListener('click', function (e) { var m = e.target.dataset && e.target.dataset.mode; if (m) { br.mode = m; renderBrowse(); } });
  $('brToggle').addEventListener('click', function () {
    var open = this.dataset.open !== '1';
    Array.prototype.forEach.call($('brItemsBox').querySelectorAll('details'), function (d) { d.open = open; });
    this.dataset.open = open ? '1' : '';
    this.textContent = open ? 'Свернуть все' : 'Раскрыть все';
  });

  // дубли кнопок сброса и перезапуск сессии
  $('btnResetAllTop').addEventListener('click', function () { $('btnResetAll').click(); });
  $('btnResetCards2').addEventListener('click', function () { $('btnResetCards').click(); });
  $('btnRestart').addEventListener('click', rebuildCards);

  // keyboard
  document.addEventListener('keydown', function (e) {
    var tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if ($('view-cards').classList.contains('active')) {
      if (e.code === 'Space' || e.key === ' ') {
        if ($('cardBox').classList.contains('hidden')) return;
        e.preventDefault();
        if (!revealed) revealCard();
      } else if (e.key === '1' && revealed) {
        gradeCard(true);
      } else if (e.key === '2' && revealed) {
        gradeCard(false);
      }
      return;
    }
    if ($('view-browse').classList.contains('active')) {
      if (e.key === 'ArrowRight') brGo(1); else if (e.key === 'ArrowLeft') brGo(-1);
      return;
    }
    if ($('view-exam').classList.contains('active') && state.exam && !state.exam.finished) {
      var num = parseInt(e.key, 10);
      if (num >= 1 && num <= 6) {
        var q = state.exam.questions[state.exam.index];
        if (q && num <= q.options.length) {
          state.exam.answers[q.id] = num - 1;
          save();
          renderExamQuestion();
        }
      } else if (e.key === 'Enter') {
        var next = $('btnExamNext');
        if (next) next.click();
      } else if (e.key === 'ArrowRight') {
        var next2 = $('btnExamNext');
        if (next2) next2.click();
      } else if (e.key === 'ArrowLeft') {
        var prev = $('btnExamPrev');
        if (prev) prev.click();
      }
    }
  });

  // ---------- boot ----------
  fillExamVariants();
  fillCardTopics();
  fillBrTopics();
  updateHeader();
  buildSession();
  renderCards();
  if (state.exam && !state.exam.finished) {
    ensureTimer();
    if (state.exam.deadline <= now()) finishExam();
  }
})();
