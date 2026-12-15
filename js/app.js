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
    return { cardProgress: {}, exam: null, history: [], days: {}, fav: {}, wrong: {} };
  }
  function loadState() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (!raw) return defaultState();
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return defaultState();
      if (!parsed.cardProgress) parsed.cardProgress = {};
      if (!parsed.history) parsed.history = [];
      if (!parsed.days) parsed.days = {};
      if (!parsed.fav) parsed.fav = {};
      if (!parsed.wrong) parsed.wrong = {};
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
    if (name !== 'cards') setFocus(false);
    tabs.forEach(function (t) {
      var on = t.dataset.view === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    ['home', 'cards', 'browse', 'lecture', 'exam', 'stats'].forEach(function (v) {
      var el = $('view-' + v);
      if (el) el.classList.toggle('active', v === name);
    });
    if (name === 'cards') renderCards();
    if (name === 'lecture') renderLecture();
    if (name === 'exam') renderExam();
    if (name === 'stats') renderStats();
    if (name === 'browse') renderBrowse();
    if (name === 'home') renderHome();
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
    var q = stems($('cardSearch').value);
    var onlyDue = $('onlyDue').checked;
    var ts = now();
    var list = DATA.cards.filter(function (c) {
      if (topic !== 'all' && c.section !== topic) return false;
      if (focusTopics && focusTopics.indexOf(c.section) < 0) return false;
      var p = state.cardProgress[c.id];
      if (status === 'new' && p) return false;
      if (status === 'learning' && (!p || p.box >= 5)) return false;
      if (status === 'known' && !(p && p.box >= 5)) return false;
      if (onlyDue && p && p.due > ts) return false;
      if (status === 'fav' && !state.fav[c.id]) return false;
      if (!found(c.q + ' ' + c.a, q)) return false;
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
  function rebuildCards() { undo = []; buildSession(); renderCards(); }
  function cleanQ(s) { return String(s).replace(/^(\d+\.\d+)(?=[^\d\s.])/, '$1 '); }

  function renderCards() {
    var s = session, k = Object.keys(s.know).length, d = Object.keys(s.dont).length, t = s.total;
    $('cardPos').innerHTML = '<b>' + (t ? 'Пройдено ' + k + ' из ' + t : 'Нет карточек') + (focusTopics ? ' · слабые темы' : '') + '</b>';
    $('cardTally').textContent = 'Знаю ' + k + ' · Повторить ' + d + ' · Осталось ' + plural(s.queue.length, ['карточка', 'карточки', 'карточек']) + ' · сегодня повторено ' + reviewedToday();
    $('barKnow').style.width = (t ? k / t * 100 : 0) + '%';
    $('barDont').style.width = (t ? d / t * 100 : 0) + '%';
    if (!s.queue.length) {
      currentCard = null;
      $('cardBox').classList.add('hidden');
      setFocus(false);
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
    var tl = $('cardTopicLabel'); tl.textContent = SECTION_TITLE[c.section] || c.section; tl.className = 'pill tpill'; tl.style.setProperty('--h', secHue(c.section));
    var boxLabel = $('cardBoxLabel');
    if (!p) boxLabel.textContent = 'Новая карточка';
    else if (p.box >= 5) boxLabel.textContent = 'Выучена · коробка ' + p.box + '/5';
    else boxLabel.textContent = 'Коробка ' + p.box + '/5 · повтор через ' + INTERVALS[p.box] + ' дн.';
    boxLabel.textContent += ' · ' + topicHint(c.section);
    HLQ = $('cardSearch').value.trim().toLowerCase();
    hl($('cardQuestion'), cleanQ(c.q));
    fmtAnswer($('cardAnswer'), c.a); paintStar($('btnStar'), c.id);
    var cs = $('cardSource'); cs.innerHTML = ''; cs.appendChild(srcBadge(c.source));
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
    undo.push(JSON.stringify({ id: id, p: state.cardProgress[id] || null, s: session, days: state.days }));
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
    markDay();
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
    var desired = EXAM_COUNT;
    var picked;
    if (variant !== 'random') {
      var v = (DATA.variants || []).filter(function (x) { return x.id === variant; })[0];
      if (!v || v.questions.length !== EXAM_COUNT) {
        alert('Вариант ' + variant + ' недоступен.');
        return;
      }
      picked = v.questions;
    } else {
      desired = parseInt($('examSize').value, 10) || EXAM_COUNT;
      if (desired !== 20 && desired !== 30 && desired !== 40) desired = EXAM_COUNT;
      var pool = DATA.quiz.slice();
      if (pool.length < desired) {
        alert('В банке меньше ' + desired + ' вопросов — экзамен недоступен.');
        return;
      }
      picked = pickBalanced(pool, desired, 'all');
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
      if (ex.answers[q.id] === q.correct) {
        score++;
        if (ex.mode !== 'past') delete state.wrong[q.id];
      } else if (ex.mode !== 'past') {
        state.wrong[q.id] = q.topicLabel || q.topic;
      }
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
    markDay();
    save();
    renderExam();
    updateHeader();
    if (examTimerId) { clearInterval(examTimerId); examTimerId = null; }
  }

  function closeExamToMenu() {
    state.exam = null;
    save();
    if (examTimerId) { clearInterval(examTimerId); examTimerId = null; }
    renderExam();
    updateHeader();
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
    if (ex.mode === 'past') {
      h.textContent = 'Результат: Вопросы прошлого года — ' + (ex.pastTitle || 'тест');
    } else {
      h.textContent = ex.variant ? 'Результат экзамена — вариант ' + ex.variant : 'Результат экзамена — случайная выборка (' + total + ' вопросов)';
    }
    res.appendChild(h);

    var scoreRow = document.createElement('div');
    scoreRow.className = 'result-score';
    var big = document.createElement('span');
    big.className = 'big';
    big.textContent = score + ' / ' + total;
    var sub = document.createElement('span');
    sub.className = 'sub';
    sub.textContent = pct + '% верных · ' + fmtDuration(ex.finishedAt - ex.startedAt) + ' · попытка завершена';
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
    note.textContent = 'История попыток сохраняется. Нажмите «Выйти», чтобы вернуться в меню и при желании начать новый экзамен.';
    res.appendChild(note);

    var exitBtn = document.createElement('button');
    exitBtn.id = 'btnExamResultExit';
    exitBtn.type = 'button';
    exitBtn.className = 'btn primary big';
    exitBtn.textContent = 'Выйти в меню';
    exitBtn.addEventListener('click', closeExamToMenu);
    res.appendChild(exitBtn);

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
      if (!ok || ex.mode === 'past') {
        var rc = document.createElement('div');
        rc.className = 'ra';
        rc.textContent = 'Верный ответ: ' + q.options[q.correct];
        item.appendChild(rc);
      }
      if (q.explanation) {
        var re = document.createElement('div');
        re.className = 'ra exp';
        fmtAnswer(re, q.explanation);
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
    var bad = ex.questions.filter(function (q) { return ex.answers[q.id] !== q.correct; });
    if (bad.length) {
      var rb = el('button', 'btn primary', 'Повторить неверные вопросы (' + bad.length + ')');
      rb.type = 'button'; rb.onclick = function () { drill(bad); };
      res.insertBefore(rb, list);
    }
  }

  function sourceText(src) {
    if (typeof src === 'string') return src;
    if (!src || typeof src !== 'object') return '';
    var f = src.file || '';
    var loc = src.location || (src.page ? 'стр. ' + src.page : '');
    return (f + (loc ? ', ' + loc : '')).trim();
  }

  // ---------- тест по конспекту (522 вопроса) ----------
  var lecture = null;

  function lecturePool(topic) {
    var all = DATA.htmlQuiz || [];
    return topic === 'all' ? all : all.filter(function (q) { return q.topic === topic; });
  }
  function lectureLabel(topic) {
    var all = DATA.htmlQuiz || [];
    for (var i = 0; i < all.length; i++) if (all[i].topic === topic) return all[i].topicLabel || topic;
    return topic;
  }
  function fillLectureTopics() {
    var sel = $('lectureTopic');
    if (!sel) return;
    var all = DATA.htmlQuiz || [];
    var meta = {};
    all.forEach(function (q) {
      if (!meta[q.topic]) meta[q.topic] = { label: q.topicLabel || q.topic, count: 0 };
      meta[q.topic].count++;
    });
    sel.innerHTML = '';
    var allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = 'Все темы (' + all.length + ' вопросов)';
    sel.appendChild(allOpt);
    Object.keys(meta).sort().forEach(function (k) {
      var o = document.createElement('option');
      o.value = k;
      o.textContent = meta[k].label + ' (' + meta[k].count + ')';
      sel.appendChild(o);
    });
    syncLectureSizes();
  }
  function syncLectureSizes() {
    var sizeSel = $('lectureSize');
    if (!sizeSel) return;
    var topic = ($('lectureTopic') && $('lectureTopic').value) || 'all';
    var count = lecturePool(topic).length;
    var opts = sizeSel.children || [];
    Array.prototype.forEach.call(opts, function (o) {
      if (o.value) o.disabled = parseInt(o.value, 10) > count;
    });
    if (!sizeSel.value || parseInt(sizeSel.value, 10) > count) sizeSel.value = '20';
  }
  function pickLecture(pool, n, topic) {
    if (topic !== 'all') return shuffle(pool.slice()).slice(0, n);
    var groups = {};
    pool.forEach(function (q) {
      if (!groups[q.topic]) groups[q.topic] = [];
      groups[q.topic].push(q);
    });
    var keys = shuffle(Object.keys(groups));
    keys.forEach(function (k) { shuffle(groups[k]); });
    var picked = [];
    // При «Все темы» сначала берём по одному вопросу из каждой из 14 групп.
    keys.forEach(function (k) { if (groups[k].length) picked.push(groups[k].pop()); });
    var rest = [];
    keys.forEach(function (k) { rest = rest.concat(groups[k]); });
    shuffle(rest);
    while (picked.length < n && rest.length) picked.push(rest.pop());
    return shuffle(picked);
  }
  function startLecture() {
    var topic = ($('lectureTopic') && $('lectureTopic').value) || 'all';
    var size = parseInt($('lectureSize').value, 10) || 20;
    var pool = lecturePool(topic);
    if (pool.length < size) {
      alert('В выбранной теме только ' + pool.length + ' вопросов — выберите меньший размер выборки.');
      return;
    }
    var picked = pickLecture(pool, size, topic);
    var questions = picked.map(function (q) {
      var opts = q.options.map(function (label, i) { return { label: label, correct: i === q.correct }; });
      shuffle(opts);
      return {
        id: q.id,
        topic: q.topic,
        topicLabel: q.topicLabel || q.topic || '',
        q: q.q,
        options: opts.map(function (o) { return o.label; }),
        correct: opts.findIndex(function (o) { return o.correct; }),
        explanation: q.explanation || ''
      };
    });
    lecture = { topic: topic, size: size, questions: questions, answers: {}, index: 0, finished: false, score: 0 };
    renderLecture();
  }
  function lectureCounts() {
    var answered = 0, correct = 0;
    if (!lecture) return { answered: 0, correct: 0 };
    lecture.questions.forEach(function (q) {
      if (lecture.answers[q.id] !== undefined) {
        answered++;
        if (lecture.answers[q.id] === q.correct) correct++;
      }
    });
    return { answered: answered, correct: correct };
  }
  function renderLecture() {
    var startP = $('lectureStart'), runP = $('lectureRun'), resP = $('lectureResult');
    if (!startP) return;
    startP.classList.add('hidden');
    runP.classList.add('hidden');
    resP.classList.add('hidden');
    if (!lecture) { startP.classList.remove('hidden'); return; }
    if (lecture.finished) { resP.classList.remove('hidden'); renderLectureResult(); return; }
    runP.classList.remove('hidden');
    renderLectureQuestion();
  }
  function renderLectureQuestion() {
    var s = lecture;
    if (!s || s.finished) return;
    if (s.index < 0) s.index = 0;
    if (s.index >= s.questions.length) s.index = s.questions.length - 1;
    var q = s.questions[s.index];
    $('lecturePos').textContent = String(s.index + 1);
    $('lectureTotal').textContent = String(s.questions.length);
    $('lectureBar').style.width = Math.round(s.index / s.questions.length * 100) + '%';
    var cnt = lectureCounts();
    $('lectureScore').textContent = 'Верно: ' + cnt.correct + ' из ' + cnt.answered;
    $('lectureQuestion').textContent = q.q;
    var box = $('lectureOptions');
    box.innerHTML = '';
    var keys = ['А', 'Б', 'В', 'Г', 'Д', 'Е'];
    var chosen = s.answers[q.id];
    var answered = chosen !== undefined;
    q.options.forEach(function (label, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'opt' + (answered ? (i === q.correct ? ' right locked' : (i === chosen ? ' miss locked' : ' locked')) : '');
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', chosen === i ? 'true' : 'false');
      var k = document.createElement('span');
      k.className = 'key';
      k.textContent = keys[i] || String(i + 1);
      var tx = document.createElement('span');
      tx.textContent = label;
      b.appendChild(k);
      b.appendChild(tx);
      if (!answered) {
        b.addEventListener('click', function () {
          s.answers[q.id] = i;
          renderLectureQuestion();
        });
      }
      box.appendChild(b);
    });
    var fb = $('lectureFeedback');
    if (answered) {
      fb.className = 'lecture-fb ' + (chosen === q.correct ? 'ok' : 'bad');
      fb.innerHTML = '';
      var title = document.createElement('div');
      title.className = 'fb-title';
      title.textContent = chosen === q.correct ? 'Верно!' : 'Неверно. Правильный ответ: ' + q.options[q.correct];
      fb.appendChild(title);
      if (q.explanation) {
        var exp = document.createElement('div');
        exp.className = 'fb-exp';
        fmtAnswer(exp, q.explanation);
        fb.appendChild(exp);
      }
    } else {
      fb.className = 'lecture-fb hidden';
      fb.innerHTML = '';
    }
    $('btnLecturePrev').disabled = s.index === 0;
    $('btnLectureNext').textContent = s.index === s.questions.length - 1 ? 'Завершить' : 'Далее →';
  }
  function finishLecture() {
    if (!lecture || lecture.finished) return;
    var cnt = lectureCounts();
    lecture.score = cnt.correct;
    lecture.finished = true;
    renderLecture();
  }
  function renderLectureResult() {
    var s = lecture;
    var res = $('lectureResult');
    res.innerHTML = '';
    var total = s.questions.length;
    var score = s.score || 0;
    var pct = total ? Math.round(score / total * 100) : 0;
    var h = document.createElement('h2');
    h.textContent = 'Результат теста по конспекту';
    res.appendChild(h);
    var scoreRow = document.createElement('div');
    scoreRow.className = 'result-score';
    var big = document.createElement('span');
    big.className = 'big';
    big.textContent = score + ' / ' + total;
    var sub = document.createElement('span');
    sub.className = 'sub';
    sub.textContent = pct + '% верных · тема: ' + (s.topic === 'all' ? 'все темы' : lectureLabel(s.topic));
    scoreRow.appendChild(big);
    scoreRow.appendChild(sub);
    res.appendChild(scoreRow);
    var badge = document.createElement('span');
    badge.className = 'result-badge ' + (pct >= 60 ? 'pass' : 'fail');
    badge.textContent = pct >= 60 ? 'Более половины верно' : 'Меньше половины верно';
    res.appendChild(badge);
    var note = document.createElement('p');
    note.className = 'lead';
    note.style.marginTop = '12px';
    note.textContent = 'Ниже — все вопросы этой выборки с правильными ответами и пояснениями.';
    res.appendChild(note);
    var again = document.createElement('button');
    again.id = 'btnLectureAgain';
    again.type = 'button';
    again.className = 'btn primary big';
    again.textContent = 'Пройти ещё раз';
    again.addEventListener('click', function () { lecture = null; renderLecture(); });
    var actions = document.createElement('div');
    actions.className = 'exam-actions';
    actions.style.justifyContent = 'flex-start';
    actions.appendChild(again);
    var menuBtn = document.createElement('button');
    menuBtn.id = 'btnLectureMenu';
    menuBtn.type = 'button';
    menuBtn.className = 'btn ghost big';
    menuBtn.textContent = 'Выйти в меню';
    menuBtn.addEventListener('click', function () { lecture = null; renderLecture(); });
    actions.appendChild(menuBtn);
    res.appendChild(actions);
    var list = document.createElement('div');
    list.className = 'review-list';
    s.questions.forEach(function (q, idx) {
      var user = s.answers[q.id];
      var ok = user === q.correct;
      var item = document.createElement('div');
      item.className = 'review-item ' + (ok ? 'ok' : 'bad');
      var rq = document.createElement('div');
      rq.className = 'rq';
      rq.textContent = (idx + 1) + '. ' + q.q;
      item.appendChild(rq);
      var topic = document.createElement('div');
      topic.className = 'ra';
      topic.textContent = q.topicLabel || q.topic || '';
      item.appendChild(topic);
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
        fmtAnswer(re, q.explanation);
        item.appendChild(re);
      }
      list.appendChild(item);
    });
    res.appendChild(list);
  }

  // ---------- stats ----------
  function renderStats() {
    var c = scoreCounts();
    $('statsDonut').innerHTML = ''; $('statsDonut').appendChild(donut(c));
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
      t.className = 't wt'; t.style.setProperty('--h', secHue(s.id));
      t.appendChild(el('i', 'tdot')); t.appendChild(document.createTextNode(s.title));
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
    all.textContent = 'Случайно: 20 из ' + DATA.quiz.length + ' вопросов';
    sel.appendChild(all);
    (DATA.variants || []).forEach(function (v) {
      var o = document.createElement('option');
      o.value = v.id;
      o.textContent = 'Вариант ' + v.id + ' (' + v.questions.length + ' вопросов)';
      sel.appendChild(o);
    });
    syncExamSize();
  }
  function syncExamSize() {
    var sel = $('examSize');
    if (sel) sel.disabled = $('examVariant').value !== 'random';
  }

  function fillPastYear() {
    var sel = $('pastYearTest');
    if (!sel) return;
    sel.innerHTML = '';
    var tests = DATA.pastYear || [];
    tests.forEach(function (t) {
      var o = document.createElement('option');
      o.value = t.id;
      o.textContent = (t.title || ('Тест ' + t.id)) + ' (' + t.questions.length + ' вопросов)';
      sel.appendChild(o);
    });
    var btn = $('btnStartPastYear');
    if (btn) btn.disabled = !tests.length;
    if (!tests.length) sel.disabled = true;
  }

  function startPastYear() {
    if (state.exam && !state.exam.finished) { setView('exam'); renderExam(); return; }
    if (state.exam && state.exam.finished) { renderExam(); return; }
    var tests = DATA.pastYear || [];
    var sel = $('pastYearTest');
    var t = tests.filter(function (x) { return x.id === (sel && sel.value); })[0] || tests[0];
    if (!t || !t.questions || t.questions.length !== 20) {
      alert('Тест прошлого года недоступен.');
      return;
    }
    var questions = t.questions.map(function (q) {
      var opts = q.options.map(function (label, i) { return { label: label, correct: i === q.correct }; });
      shuffle(opts);
      return {
        id: 'py' + t.id + '-' + q.id,
        topic: 'past_year',
        topicLabel: 'Вопросы прошлого года',
        q: q.q,
        options: opts.map(function (o) { return o.label; }),
        correct: opts.findIndex(function (o) { return o.correct; }),
        explanation: q.explanation || '',
        source: q.source || ''
      };
    });
    state.exam = {
      startedAt: now(),
      deadline: now() + EXAM_MS,
      scope: 'past-' + t.id,
      variant: null,
      mode: 'past',
      pastTitle: t.title || ('Тест ' + t.id),
      questions: questions,
      answers: {},
      index: 0,
      finished: false
    };
    save();
    renderExam();
    ensureTimer();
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
  $('cardTopic').addEventListener('change', onFilter);
  $('cardStatus').addEventListener('change', onFilter);
  $('cardSearch').addEventListener('input', onFilter);
  $('onlyDue').addEventListener('change', onFilter);
  $('btnReveal').addEventListener('click', revealCard);
  $('btnKnow').addEventListener('click', function () { gradeCard(true); });
  $('btnDont').addEventListener('click', function () { gradeCard(false); });

  $('btnStartExam').addEventListener('click', startExam);
  $('btnStartPastYear').addEventListener('click', startPastYear);
  $('btnExamExit').addEventListener('click', function () {
    if (!state.exam || state.exam.finished) return;
    if (!window.confirm('Прервать экзамен? Текущая попытка не сохранится.')) return;
    closeExamToMenu();
  });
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
  $('examVariant').addEventListener('change', syncExamSize);

  $('lectureTopic').addEventListener('change', syncLectureSizes);
  $('btnStartLecture').addEventListener('click', startLecture);
  $('btnLectureExit').addEventListener('click', function () {
    if (!lecture) return;
    if (!window.confirm('Прервать тест по конспекту? Текущее прохождение не сохранится.')) return;
    lecture = null;
    renderLecture();
  });
  $('btnLecturePrev').addEventListener('click', function () {
    if (!lecture || lecture.finished || lecture.index <= 0) return;
    lecture.index--;
    renderLectureQuestion();
  });
  $('btnLectureNext').addEventListener('click', function () {
    if (!lecture || lecture.finished) return;
    if (lecture.index < lecture.questions.length - 1) {
      lecture.index++;
      renderLectureQuestion();
      return;
    }
    var miss = lecture.questions.length - Object.keys(lecture.answers).length;
    if (miss > 0 && !window.confirm('Без ответа осталось вопросов: ' + miss + '. Завершить тест?')) return;
    finishLecture();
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
    var src = brSrc(), topic = $('brTopic').value, q = stems($('brSearch').value), fav = $('brFav').checked;
    return (src === 'cards' ? DATA.cards : DATA.quiz).filter(function (x) {
      if (src === 'cards' && topic !== 'all' && x.section !== topic) return false;
      if (fav && !(src === 'cards' && state.fav[x.id])) return false;
      return found(x.q + ' ' + (x.a || x.options.join(' ')), q);
    });
  }
  function brAnswer(x, wrap) {
    if (brSrc() === 'cards') {
      var a = el('div', 'card-answer');
      a.appendChild(fmtAnswer(el('div', 'card-answer-text'), x.a));
      a.appendChild(srcBadge(x.source));
      wrap.appendChild(a);
      return;
    }
    var o = el('div', 'br-opts');
    x.options.forEach(function (t, i) { o.appendChild(hlEl('div', 'br-opt' + (i === x.correct ? ' right' : ''), (i === x.correct ? '✓ ' : '') + t)); });
    wrap.appendChild(o);
    if (x.explanation) wrap.appendChild(fmtAnswer(el('div', 'br-expl'), x.explanation));
    var s = sourceText(x.source);
    if (s) wrap.appendChild(srcBadge(s));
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
    var bp = el('span', 'pill tpill', brSrc() === 'cards' ? (SECTION_TITLE[x.section] || x.section) : (x.topicLabel || x.topic));
    bp.style.setProperty('--h', brSrc() === 'cards' ? secHue(x.section) : hueN(x.topic));
    meta.appendChild(bp);
    if (brSrc() === 'cards') { var st = el('button', 'star'); st.type = 'button'; paintStar(st, x.id); st.onclick = function () { toggleFav(x.id, st); }; meta.appendChild(st); }
    card.appendChild(meta);
    HLQ = $('brSearch').value.trim().toLowerCase();
    card.appendChild(hlEl('div', 'card-question', cleanQ(x.q)));
    brAnswer(x, card);
    $('brRange').max = n; $('brRange').value = br.i + 1;
    $('brPos').textContent = (br.i + 1) + ' из ' + n;
    $('brPrev').disabled = br.i === 0;
    $('brNext').disabled = br.i === n - 1;
  }
  function renderBrList() {
    var box = $('brItemsBox');
    box.innerHTML = '';
    HLQ = $('brSearch').value.trim().toLowerCase();
    br.list.forEach(function (x) {
      var d = el('details', 'br-item');
      d.style.setProperty('--h', brSrc() === 'cards' ? secHue(x.section) : hueN(x.topic));
      d.appendChild(hlEl('summary', '', cleanQ(x.q)));
      var body = el('div', 'br-body');
      brAnswer(x, body);
      d.appendChild(body);
      if (HLQ) d.open = true;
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

  // ---------- подсветка поиска, бейдж источника ----------
  var HLQ = '';
  function hl(node, text) {
    node.textContent = '';
    var w = stems(HLQ);
    if (!w.length) { node.textContent = text; return node; }
    var re = new RegExp('(' + w.map(function (x) { return x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/е/g, '[её]'); }).join('|') + ')', 'gi');
    String(text).split(re).forEach(function (part, i) { if (part) node.appendChild(i % 2 ? el('mark', '', part) : document.createTextNode(part)); });
    return node;
  }
  function hlEl(tag, cls, text) { return hl(el(tag, cls), text); }
  function srcBadge(s) {
    if (!s) return document.createElement('span');
    var t = /pdf/i.test(s) ? ['pdf', 'PDF'] : /xls|excel|csv/i.test(s) ? ['excel', 'Excel'] : /html/i.test(s) ? ['html', 'HTML'] : /doc/i.test(s) ? ['word', 'Word'] : ['', 'Файл'];
    var m = s.match(/^(.*?\.(?:pdf|html?|xlsx?|docx?|pptx?)),\s*(.+)$/i), name = m ? m[1] : s, loc = m ? m[2] : '';
    var w = el('details', 'src'), sm = el('summary', '');
    sm.appendChild(el('span', 'srcb ' + t[0], t[1]));
    sm.appendChild(el('span', 'src-name', name + (loc ? ' · ' + loc : '')));
    w.appendChild(sm);
    var b = el('div', 'src-body');
    b.appendChild(el('div', '', 'Файл: ' + name));
    if (loc) b.appendChild(el('div', '', 'Где искать: ' + loc));
    w.appendChild(b);
    return w;
  }

  // ---------- главная: прогресс, слабые темы, график, серия ----------
  var focusTopics = null;
  function onFilter() { focusTopics = null; rebuildCards(); }
  function dayKey(d) { return d.toLocaleDateString('sv'); }
  function markDay() { var k = dayKey(new Date()); state.days[k] = (state.days[k] || 0) + 1; }
  function streak() {
    var d = new Date(), n = 0;
    if (!state.days[dayKey(d)]) d.setDate(d.getDate() - 1);
    while (state.days[dayKey(d)]) { n++; d.setDate(d.getDate() - 1); }
    return n;
  }
  function donut(c) {
    var R = 42, C = 2 * Math.PI * R, t = c.total || 1, off = 0, s = '';
    var segs = [[c.known, 'var(--ok)', 'Выучено'], [c.learning, '#f59e0b', 'В процессе'], [c.fresh, 'var(--line)', 'Новые']], lg = '';
    segs.forEach(function (g) {
      var len = g[0] / t * C;
      s += '<circle r="' + R + '" cx="60" cy="60" fill="none" stroke="' + g[1] + '" stroke-width="14" stroke-dasharray="' + len + ' ' + (C - len) + '" stroke-dashoffset="' + (-off) + '" transform="rotate(-90 60 60)"/>';
      off += len;
      lg += '<li><i style="background:' + g[1] + '"></i>' + g[2] + ': <b>' + g[0] + '</b></li>';
    });
    var w = el('div', 'donut');
    w.innerHTML = '<svg viewBox="0 0 120 120" role="img" aria-label="Выучено, в процессе, новые">' + s + '<text x="60" y="67" text-anchor="middle" class="dn">' + Math.round(c.known / t * 100) + '%</text></svg><ul class="legend">' + lg + '</ul>';
    return w;
  }
  function topicScores() {
    var m = {};
    DATA.sections.forEach(function (s) { m[s.id] = { id: s.id, title: s.title, total: 0, sum: 0 }; });
    DATA.cards.forEach(function (c) {
      var t = m[c.section]; if (!t) return;
      t.total++;
      var p = state.cardProgress[c.id]; if (p) t.sum += Math.min(p.box, 5);
    });
    return Object.keys(m).map(function (k) { return m[k]; }).filter(function (t) { return t.total; })
      .map(function (t) { t.pct = Math.round(t.sum / (5 * t.total) * 100); return t; })
      .sort(function (a, b) { return a.pct - b.pct; });
  }
  function startFocus(ids, dueOnly) {
    $('cardTopic').value = 'all'; $('cardStatus').value = 'all'; $('cardSearch').value = ''; $('onlyDue').checked = !!dueOnly;
    focusTopics = ids; rebuildCards(); setView('cards');
  }
  function renderHome() {
    var c = scoreCounts(), pct = c.total ? Math.round(c.known / c.total * 100) : 0, st = streak();
    var h = $('homeHero'); h.innerHTML = '';
    h.appendChild(donut(c));
    var r = el('div', 'hero-text');
    r.appendChild(el('h2', '', c.known || c.learning ? 'Продолжить обучение' : 'Начать обучение'));
    r.appendChild(el('p', 'lead', 'Выучено ' + c.known + ' из ' + c.total + ' (' + pct + '%) · в процессе ' + c.learning));
    r.appendChild(el('p', 'hero-today', 'Сегодня: ' + (c.due - c.fresh) + ' на повторение и ' + c.fresh + ' новых'));
    var meta = el('div', 'hero-meta');
    meta.appendChild(el('span', 'chip', '🔥 Серия: ' + st + ' дн.'));
    meta.appendChild(el('span', 'chip', 'Дней занятий: ' + Object.keys(state.days).length));
    meta.appendChild(el('span', 'chip', 'Сегодня повторено: ' + reviewedToday()));
    r.appendChild(meta);
    var b = el('button', 'btn primary big', c.due ? 'Продолжить →' : 'Позаниматься ещё →');
    b.type = 'button';
    b.addEventListener('click', function () { startFocus(null, c.due > 0); });
    r.appendChild(b);
    var fb = el('button', 'btn big ghost', '◎ В режиме фокуса');
    fb.type = 'button'; fb.style.marginLeft = '8px';
    fb.addEventListener('click', function () { startFocus(null, c.due > 0); setFocus(true); });
    r.appendChild(fb);
    h.appendChild(r);

    var w = $('homeWeak'); w.innerHTML = '';
    w.appendChild(el('h2', '', 'Что подтянуть'));
    w.appendChild(el('p', 'lead', 'Темы с наименьшим прогрессом'));
    var weak = topicScores().slice(0, 4);
    weak.forEach(function (t) {
      var row = el('div', 'weak-row'), bar = el('div', 'bar'), f = el('span');
      f.style.width = t.pct + '%'; f.style.background = 'hsl(' + secHue(t.id) + ' 50% 50%)'; bar.appendChild(f);
      var tt = el('div', 'wt'); tt.style.setProperty('--h', secHue(t.id));
      tt.appendChild(el('i', 'tdot')); tt.appendChild(document.createTextNode(t.title)); tt.appendChild(el('small', '', levelLabel(t.pct)));
      row.appendChild(tt); row.appendChild(bar); row.appendChild(el('div', 'n', t.pct + '%'));
      w.appendChild(row);
    });
    var errs = {};
    DATA.quiz.forEach(function (q) { var t = state.wrong[q.id]; if (t) (errs[t] = errs[t] || []).push(q); });
    Object.keys(errs).sort(function (a, b) { return errs[b].length - errs[a].length; }).slice(0, 3).forEach(function (t) {
      var eb = el('button', 'btn small ghost weak-err', 'Ошибки на экзамене: ' + t + ' (' + errs[t].length + ')');
      eb.type = 'button'; eb.onclick = function () { drill(errs[t]); }; w.appendChild(eb);
    });
    var wb = el('button', 'btn small primary', 'Потренировать их');
    wb.type = 'button';
    wb.addEventListener('click', function () { startFocus(weak.map(function (t) { return t.id; }), false); });
    w.appendChild(wb);

    var e = $('homeExam'); e.innerHTML = '';
    e.appendChild(el('h2', '', 'Попытки экзамена'));
    var hs = state.history.slice(-10);
    if (!hs.length) { e.appendChild(el('p', 'lead', 'Попыток ещё нет — результаты появятся здесь.')); return; }
    e.appendChild(el('p', 'lead', 'Последняя: ' + hs[hs.length - 1].score + ' / ' + hs[hs.length - 1].total + ' · лучшая: ' + Math.max.apply(null, hs.map(function (x) { return x.score; }))));
    var pts = hs.map(function (x, i) {
      return [hs.length > 1 ? 12 + i * 276 / (hs.length - 1) : 150, 100 - x.score / x.total * 90, x];
    });
    var g = '<line class="grid" x1="12" x2="288" y1="10" y2="10"/><line class="grid" x1="12" x2="288" y1="55" y2="55"/><line class="grid" x1="12" x2="288" y1="100" y2="100"/><text x="0" y="13">100%</text><text x="0" y="58">50%</text>';
    g += '<polyline points="' + pts.map(function (p) { return p[0] + ',' + p[1]; }).join(' ') + '"/>';
    pts.forEach(function (p) { g += '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="4"><title>' + fmtDate(p[2].date) + ': ' + p[2].score + ' / ' + p[2].total + '</title></circle>'; });
    var sv = el('div', 'chart-wrap'); sv.innerHTML = '<svg class="chart" viewBox="0 0 300 112" role="img" aria-label="Баллы по датам">' + g + '</svg>';
    e.appendChild(sv);
  }

  // ---------- цвета тем, подсказки, режим фокуса ----------
  var HUE = {};
  DATA.sections.forEach(function (s, i) { HUE[s.id] = (i * 20 + 10) % 360; });
  function secHue(id) { return HUE[id] === undefined ? 215 : HUE[id]; }
  function hueN(t) { return ((parseInt(String(t).replace(/\D/g, ''), 10) || 0) * 47) % 360; }
  function levelLabel(p) { return p < 30 ? 'сложная тема' : p < 70 ? 'в работе' : 'почти выучена'; }
  function plural(n, a) {
    var m = n % 100, d = n % 10;
    return n + ' ' + (m > 10 && m < 15 ? a[2] : d === 1 ? a[0] : d > 1 && d < 5 ? a[1] : a[2]);
  }
  function reviewedToday() {
    var s = new Date(); s.setHours(0, 0, 0, 0);
    var n = 0, t = s.getTime();
    DATA.cards.forEach(function (c) { var p = state.cardProgress[c.id]; if (p && p.last >= t) n++; });
    return n;
  }
  function topicHint(id) {
    var t = topicScores().filter(function (x) { return x.id === id; })[0];
    return t ? (t.pct < 30 ? 'сложная тема — ' : 'тема — ') + t.pct + '%' : '';
  }
  function setFocus(on) {
    document.body.classList.toggle('focus-mode', !!on);
    $('btnFocusExit').classList.toggle('hidden', !on);
  }
  $('btnFocus').addEventListener('click', function () { setFocus(true); });
  $('btnFocusExit').addEventListener('click', function () { setFocus(false); });

  // ---------- тема ----------
  var THEMES = ['system', 'light', 'dark'], TL = { system: '◐ Системная', light: '☀ Светлая', dark: '☾ Тёмная' };
  function getTheme() { try { return localStorage.getItem('trainer_theme') || 'system'; } catch (e) { return 'system'; } }
  function applyTheme(t) {
    var r = document.documentElement;
    if (t === 'system') r.removeAttribute('data-theme'); else r.setAttribute('data-theme', t);
    $('btnTheme').textContent = TL[t]; $('btnTheme').title = 'Тема: ' + TL[t] + ' — нажмите, чтобы сменить';
  }
  $('btnTheme').addEventListener('click', function () {
    var t = THEMES[(THEMES.indexOf(getTheme()) + 1) % 3];
    try { localStorage.setItem('trainer_theme', t); } catch (e) { /* ignore */ }
    applyTheme(t);
  });
  applyTheme(getTheme());

  // keyboard
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && document.body.classList.contains('focus-mode')) { setFocus(false); return; }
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

  // ---------- поиск по основам ----------
  function stem(w) {
    var m = w.replace(/(иями|ями|ами|ией|иях|ях|ах|ого|его|ому|ему|ыми|ими|ой|ей|ий|ый|ая|яя|ое|ее|ые|ие|ую|юю|ов|ев|ом|ем|ам|ям|ию|ия|ии|а|я|о|е|ы|и|у|ю|ь|й)$/, '');
    return m.length >= 3 ? m : w;
  }
  function stems(q) { return String(q).toLowerCase().replace(/ё/g, 'е').split(/\s+/).filter(Boolean).map(stem); }
  function found(text, w) { var t = text.toLowerCase().replace(/ё/g, 'е'); return w.every(function (x) { return t.indexOf(x) >= 0; }); }

  // ---------- оформление длинных ответов ----------
  // Разметка уже лежит в данных: пункты через \n, ключевые фрагменты через **...**.
  function fmtAnswer(node, text) {
    node.textContent = '';
    var lines = String(text).split(/\n+/).map(function (x) { return x.trim(); }).filter(Boolean);
    lines.forEach(function (l) {
      l = l.replace(/^[•\-–—]\s+/, '');
      var row = el('div', lines.length > 1 ? 'pt' : '');
      String(l).split('**').forEach(function (part, i) {
        if (!part) return;
        var child = i % 2 ? el('b', '') : el('span', '');
        hl(child, part);
        row.appendChild(child);
      });
      node.appendChild(row);
    });
    return node;
  }

  // ---------- отмена ответа ----------
  var undo = [];
  function undoGrade() {
    if (!undo.length) return;
    var u = JSON.parse(undo.pop());
    if (u.p) state.cardProgress[u.id] = u.p; else delete state.cardProgress[u.id];
    state.days = u.days; session = u.s; save(); updateHeader(); renderCards(); revealCard();
  }
  $('btnUndo').onclick = undoGrade;
  ['btnResetCards', 'btnResetAll'].forEach(function (id) { $(id).addEventListener('click', function () { undo = []; }); });

  // ---------- избранное ----------
  function paintStar(b, id) { var on = !!state.fav[id]; b.textContent = on ? '★' : '☆'; b.setAttribute('aria-pressed', on); b.setAttribute('aria-label', on ? 'Убрать из избранного' : 'В избранное'); }
  function toggleFav(id, b) { if (state.fav[id]) delete state.fav[id]; else state.fav[id] = 1; save(); paintStar(b, id); }
  $('btnStar').onclick = function () { if (currentCard) toggleFav(currentCard.id, this); };
  $('brFav').onchange = brReset;

  // ---------- работа над ошибками (не тратит попытку экзамена) ----------
  function drill(list) {
    var d = $('drill'), i = 0, ok = 0;
    function show() {
      d.innerHTML = '';
      var q = list[i];
      var x = el('button', 'btn small ghost', '✕ Закрыть'); x.onclick = function () { d.close(); }; d.appendChild(x);
      if (!q) { d.appendChild(el('h2', '', 'Верно ' + ok + ' из ' + list.length)); return; }
      d.appendChild(el('p', 'lead', (i + 1) + ' из ' + list.length));
      d.appendChild(el('h3', '', cleanQ(q.q)));
      var done = false, next = el('button', 'btn primary hidden', 'Дальше');
      var btns = q.options.map(function (t, n) {
        var b = el('button', 'br-opt', t);
        b.onclick = function () {
          if (done) return; done = true;
          btns[q.correct].classList.add('right'); btns[q.correct].textContent = '✓ ' + q.options[q.correct];
          if (n === q.correct) { ok++; delete state.wrong[q.id]; save(); } else b.classList.add('miss');
          if (q.explanation) { var ex = el('div', 'br-expl'); fmtAnswer(ex, q.explanation); d.insertBefore(ex, next); }
          next.classList.remove('hidden'); next.focus();
        };
        d.appendChild(b); return b;
      });
      next.onclick = function () { i++; show(); }; d.appendChild(next);
    }
    HLQ = ''; show(); d.showModal();
  }
  $('drill').addEventListener('close', renderHome);

  // ---------- сохранить / загрузить ----------
  $('btnExport').onclick = function () {
    var a = el('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify({ app: LS_KEY, state: state })], { type: 'application/json' }));
    a.download = 'progress-' + dayKey(new Date()) + '.json'; a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  };
  $('btnImport').onclick = function () { $('fileImport').click(); };
  $('fileImport').onchange = function () {
    var f = this.files[0], input = this; if (!f) return;
    f.text().then(function (t) {
      var d = JSON.parse(t);
      if (d.app !== LS_KEY || !d.state || !d.state.cardProgress) throw 0;
      if (!window.confirm('Заменить прогресс на этом устройстве данными из файла?')) return;
      localStorage.setItem(LS_KEY, JSON.stringify(d.state)); location.reload();
    }).catch(function () { window.alert('Не удалось загрузить: это не файл прогресса тренажёра.'); }).then(function () { input.value = ''; });
  };

  // ---------- клавиши и свайпы ----------
  document.addEventListener('keydown', function (e) {
    if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || e.ctrlKey || e.metaKey || $('drill').open) return;
    if (e.key === '?') $('help').open ? $('help').close() : $('help').showModal();
    else if (e.key === 'Backspace' && $('view-cards').classList.contains('active')) { e.preventDefault(); undoGrade(); }
  });
  function swipe(node, fn) {
    var x, y;
    node.addEventListener('touchstart', function (e) { x = e.touches[0].clientX; y = e.touches[0].clientY; }, { passive: true });
    node.addEventListener('touchend', function (e) {
      var dx = e.changedTouches[0].clientX - x, dy = e.changedTouches[0].clientY - y;
      if (Math.abs(dx) > 70 && Math.abs(dx) > 2 * Math.abs(dy)) fn(dx > 0);
    }, { passive: true });
  }
  swipe($('cardBox'), function (right) { gradeCard(right); });
  swipe($('brCard'), function (right) { brGo(right ? -1 : 1); });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js');

  // ---------- boot ----------
  fillExamVariants();
  syncExamSize();
  fillPastYear();
  fillCardTopics();
  fillBrTopics();
  fillLectureTopics();
  updateHeader();
  buildSession();
  renderCards();
  renderLecture();
  renderHome();
  if (state.exam && !state.exam.finished) {
    ensureTimer();
    if (state.exam.deadline <= now()) finishExam();
  }
})();
