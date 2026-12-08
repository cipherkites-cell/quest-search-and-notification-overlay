// Quest Search and Notification Overlay view: the J panel (0.10.0: list, search, filters, tracking, detail pane, sort, NEW badges, untrack all,
// show on map, objective locations, nearby quests).
// C++ -> JS: window.qsoOpened(json), window.qsoRefresh(listJson), window.qsoClosed(), window.qsoNotice(text)
//            0.11.0: window.qsoToast(json), window.qsoToastPause('1' | '0'), window.qsoSettings(json)
// 0.13.0: qsoOpened json has "pins":["0001A2B3",...] (pinned quest FormIDs, from the save's co-save) and
//   settings.bGroupHeadings; the page sends 'pin:<formID hex>:<1|0>'.
// 0.14.0: qsoOpened json has "hidden":[...] too; the page sends 'hide:<formID hex>:<1|0>'. Tabs down the left: Pinned,
//   Nearby and Hidden are single views (`single`), Main / Side / Misc / Completed combine (`filters`).
// 0.15.0: each quest has "notes":[{"book":"000BA9C","name":"委托：…","text":"plain text"}] (running quests only,
//   notes the player carries or has read). Shown folded under the description; the open state is page-only.
// 0.16.0: the notification boxes moved to boxes.js (one stack with the game's own lines); this file tells it when the
//   panel opens / closes (window.qsoBoxesPanel). qsoOpened json has "captureHooked":true|false (the game-notification
//   hook went in at startup) and settings.bCaptureEnabled / iLineSeconds (Settings page "游戏通知").
// 0.16.1: qsoOpened json has "b612":true|false (B612 NotificationManager installed; the Settings page mentions it only then).
// 0.17.0: the Notifications tab (single view 'history') sends 'history'; the plugin answers window.qsoHistory(json):
//   {"cap":300,"total":N,"entries":[{"n","real":"20:14:05","game":"8:14 PM, 17 Last Seed","kind":"quest"|"game","how",
//   "folded", quest fields or "text"}]} newest first. Settings key iMinBoxSeconds (Min time on screen, 1-30).
// 1.4.0: each quest has "oldRun" (an earlier, finished run of a quest that restarts: never pinned or hidden, filed
//   with Completed), "ready" and "readyWhy" (Ready to turn in; only while settings.bShowReady is on). Single view
//   'ready' (the Ready tab); the page sends 'refresh' after switching bShowReady on.
// JS -> C++: window.qsoCommand('close' | 'track:<formID hex>:<1|0>' | 'untrackall' |
//            'map:<formID hex>:<instance>:<objective index>' |
//            0.11.0: 'toasts:idle:<newest box id>' | 'settings:<key>=<n>;<key>=<n>' | 'settings:reset' | 'toasttest')
// qsoToast json: {"id":3,"pos":1,"secs":8,"scale":100,"max":5,"kind":"arrive|leave|near|updated","head":"在雪漫城",
//   "quest":"Hunt and Gather","line":"把鹿肉带给安诺瑞斯","where":"醉猎手","more":0,"key":"J"}
// qsoOpened json also has "settings":{"bOpenOnMap":1,"bNotifyArrive":1,...,"iMaxBoxes":5} (the Settings page keys, see Settings.cpp).
// qsoOpened json: {"build":"0.7.0","loadId":1,"journalKey":36,
//   "options":{"showCompleted":false,"rememberSearch":false,"maxObjectives":3},"list":{"valid":true,"problem":"","quests":[
//   {"id":"0001A2B3","inst":0,"type":1,"typeName":"主线","name":"...","plugin":"Skyrim.esm","desc":"journal text","tracked":true,"completed":false,
//    "failed":false,"objectives":[{"state":1,"index":10,"map":true,"loc":"0001A2B3","place":"龙临堡",
//    "town":"雪漫城","hold":"雪漫领地","area":"00018A56","holdId":"00016772","text":"..."}]}],
//   "here":{"area":"00018A56","hold":"00016772","placed":true,"radius":300,"areaName":"雪漫城","holdName":"雪漫领地"}}}
//   (area = town/city, else the dungeon or site under the hold; "00000000" = none)
//   0.10.4: each objective also has "dist": metres from the player, both taken outdoors (-1 = unknown); "radius" is
//   iNearbyRadius. Nearby = in the town you are in (HERE) or within the radius (NEAR).
//   (objective state 1 shown, 3 completed, 5 failed; map = the game has a map target for it, like the journal's button)
(function () {
  'use strict';
  var panel = document.getElementById('panel');
  var search = document.getElementById('search');
  var build = document.getElementById('build');
  var list = document.getElementById('list');
  var empty = document.getElementById('empty');
  var status = document.getElementById('status');
  var scroll = document.getElementById('scroll');
  var jkeyLabel = document.getElementById('jkey');
  var toast = document.getElementById('toast');
  var detail = document.getElementById('detail');
  var sortButton = document.getElementById('sort');
  var untrackButton = document.getElementById('untrackall');
  var nearbyButton = document.getElementById('nearby');
  var readyButton = document.getElementById('ready');
  var here = { area: '', hold: '', placed: false, radius: 300, areaName: '', holdName: '' };  // where the player is, from the plugin
  // 0.14.0: '' = the combined tabs (Main / Side / Misc / Completed), else one single view: 'pinned', 'nearby' or 'hidden'.
  var single = '';
  var nearbyWanted = false; // the player left NEARBY on when closing: open on it again while it has something to show
  var hiddenSet = {};       // quest FormID -> true; from the plugin at each open (kept per save in the co-save)
  var singleTabs = Array.prototype.slice.call(document.querySelectorAll('.tab[data-view]'));
  var toastTimer = 0;
  var chips = Array.prototype.slice.call(document.querySelectorAll('.chip[data-filter]'));

  var quests = [];       // prepared rows
  var listProblem = '';
  var journalCode = 'KeyJ';
  var filters = { main: true, side: true, misc: true, done: false };
  var options = { showCompleted: false, rememberSearch: false, maxObjectives: 3 };
  var visible = [];      // rows currently on screen, in order
  var selKey = '';       // keyboard selection (quest key), '' = none
  var PAGE = 5;
  var openedBefore = false;
  var hoverKey = '';      // quest under the mouse: previewed in the detail pane (1.1.1: ahead of the selection)
  var SORTS = [
    { key: 'tracked', label: '追踪优先' },
    { key: 'newest', label: '最新' },
    { key: 'az', label: 'A\u2013Z' },
    { key: 'type', label: '类型' }
  ];
  var sortIndex = 0;      // kept for the whole game session
  // ---- 0.13.0 group headings + pins ----
  var pinSet = {};        // quest FormID -> true; from the plugin at each open (kept per save in the co-save)
  var folded = {};        // group key -> true; kept for the whole game session, like the sort
  var openNotes = {};     // 0.15.0: quest key + '#' + book -> true; kept for the whole game session
  var groupedNow = false; // this render shows type headings (so rows drop their type badge)
  // Engine quest types (QuestReader TypeName): 0 None, 1 Main, 2 College, 3 Thieves, 4 DarkBrotherhood, 5 Companions,
  // 6 Misc, 7 Daedric, 8 Side, 9 CivilWar, 10 Dawnguard, 11 Dragonborn. CC and mod quests use these too.
  var GROUPS = [
    { key: 'pinned', label: '已置顶' }, { key: 't1', label: '主线' }, { key: 't9', label: '内战' },
    { key: 't10', label: '黎明守卫' }, { key: 't11', label: '龙裔' }, { key: 't5', label: '战友团' },
    { key: 't2', label: '冬堡学院' }, { key: 't3', label: '盗贼公会' },
    { key: 't4', label: '黑暗兄弟会' }, { key: 't7', label: '魔神' }, { key: 't8', label: '支线' },
    { key: 't6', label: '杂项' }, { key: 'done', label: '已完成' }
  ];
  var GROUP_RANK = {};
  GROUPS.forEach(function (g, i) { GROUP_RANK[g.key] = i; });

  function headingsOn() { return Number(settingsValues.bGroupHeadings) !== 0; }  // missing = on (the default)

  // Which group a quest is listed under. Headings off: only the Pinned block is separate ('' = the flat list).
  function groupOf(q) {
    if (q.done) return headingsOn() ? 'done' : '';
    if (q.pinned) return 'pinned';
    if (!headingsOn()) return '';
    var t = q.type === 0 ? 6 : q.type;
    return GROUP_RANK['t' + t] !== undefined ? 't' + t : 't8';  // an unknown type goes with Side
  }
  var seen = null;        // key -> signature at the last open; null = nothing to compare yet (first open after a load)
  var lastLoadId = -1;  // with rememberSearch, the INI defaults still apply on the first open of a session

  // DirectInput scan code (what the game's control map stores) -> KeyboardEvent.code, for the keys a player
  // would plausibly bind Journal to. Unknown codes fall back to J.
  var SCAN_TO_CODE = (function () {
    var map = {};
    function row(start, keys) { for (var i = 0; i < keys.length; i++) map[start + i] = keys[i]; }
    row(0x02, ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0']);
    row(0x10, ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP']);
    row(0x1E, ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL']);
    row(0x2C, ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM']);
    row(0x3B, ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10']);
    map[0x57] = 'F11'; map[0x58] = 'F12'; map[0x0F] = 'Tab'; map[0x29] = 'Backquote'; map[0x1C] = 'Enter';
    map[0xC7] = 'Home'; map[0xCF] = 'End'; map[0xC9] = 'PageUp'; map[0xD1] = 'PageDown'; map[0xD2] = 'Insert';
    map[0xD3] = 'Delete'; map[0x0E] = 'Backspace';
    return map;
  })();

  // KeyboardEvent.code -> old-style keyCode, for engines that do not fill event.code.
  function codeToKeyCode(code) {
    if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
    if (/^Digit[0-9]$/.test(code)) return code.charCodeAt(5);
    var m = /^F([0-9]{1,2})$/.exec(code);
    if (m) return 111 + Number(m[1]);
    return { Tab: 9, Backquote: 192, Enter: 13, Home: 36, End: 35, PageUp: 33, PageDown: 34, Insert: 45, Delete: 46, Backspace: 8 }[code] || -1;
  }

  function isJournalKey(event) {
    if (event.code) return event.code === journalCode;
    return event.keyCode === codeToKeyCode(journalCode);
  }

  function keyLabel(code) {
    if (/^Key[A-Z]$/.test(code)) return code.charAt(3);
    if (/^Digit[0-9]$/.test(code)) return code.charAt(5);
    return code;
  }

  // Lower case, accents removed, so "dragon" finds "Dragón" and the like.
  function fold(text) {
    var s = String(text || '').toLowerCase();
    try { s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) { /* engine without normalize */ }
    return s;
  }

  function realId(id) { id = String(id || ''); return /^0*$/.test(id) ? '' : id; }

  function withinRadius(o) { return here.placed && o.dist >= 0 && o.dist <= here.radius; }

  // 2 = an open objective in the town/area the player is in, 1 = one within the nearby radius (0.10.4; was "same
  // hold"), 0 = not nearby.
  function nearness(q) {
    if (q.done || q.hidden) return 0;  // 0.14.0: a hidden quest is silent
    var best = 0;
    q.objectives.forEach(function (o) {
      if (o.state !== 1) return;
      if (here.area && o.area === here.area) best = 2;
      else if (best < 1 && withinRadius(o)) best = 1;
    });
    return best;
  }

  // Metres to the quest's closest open objective that counts as nearby (in this town, or within the radius), rounded
  // to 10; -1 = no distance known. Used by both tags (0.10.5: HERE keeps its distance too, user request).
  function nearestMetres(q) {
    var best = -1;
    q.objectives.forEach(function (o) {
      if (o.state !== 1 || !here.placed || o.dist < 0) return;
      if (!withinRadius(o) && !(here.area && o.area === here.area)) return;
      if (best < 0 || o.dist < best) best = o.dist;
    });
    return best < 0 ? -1 : Math.round(best / 10) * 10;
  }

  // 1.4.0 Ready to turn in: from the plugin (C++ Ready.cpp); never for finished, hidden or earlier runs.
  function readyOn() { return Number(settingsValues.bShowReady) !== 0; }  // missing = on (the default)
  function isReady(q) { return readyOn() && q.ready && !q.done && !q.hidden; }
  function readyTag() { return tag('可交付', 'tag-ready'); }

  function withMetres(label, q) { var m = nearestMetres(q); return m < 0 ? label : label + ' · ' + m + ' m'; }
  function nearTag(q) { return tag(withMetres('Near', q), 'tag-hold'); }
  function hereTag(q) { return tag(withMetres('此处', q), 'tag-here'); }

  function setHere(raw) {
    raw = raw || {};
    var radius = Number(raw.radius);
    here = { area: realId(raw.area), hold: realId(raw.hold), placed: raw.placed === true, radius: radius > 0 ? radius : 300,
      areaName: String(raw.areaName || ''), holdName: String(raw.holdName || '') };
  }

  function bucketOf(type) {
    if (type === 1) return 'main';
    if (type === 6 || type === 0) return 'misc';
    return 'side';
  }

  function prepare(raw) {
    var objectives = (raw.objectives || []).map(function (o) {
      var place = String(o.place || ''), town = String(o.town || ''), hold = String(o.hold || '');
      // Short form for the list ("雪漫城，龙临堡"), full form for the detail pane (+ the hold).
      var parts = [];
      [place, town, hold].forEach(function (p) { if (p && parts.indexOf(p) === -1) parts.push(p); });
      var shortWhere = parts.slice(0, parts.length > 2 ? 2 : parts.length).join(', ');
      if (parts.length === 1 && hold && parts[0] === hold) shortWhere = hold;
      return { state: o.state, index: o.index, map: !!o.map && o.state === 1, text: String(o.text || ''), folded: fold(o.text),
        loc: String(o.loc || ''), place: place, town: town, hold: hold, where: shortWhere, whereFull: parts.join(' \u00B7 '),
        area: realId(o.area), holdId: realId(o.holdId), dist: typeof o.dist === 'number' ? o.dist : -1,
        whereFolded: fold(parts.join(' ')) };
    });
    // The objective "在地图上显示" uses for the whole quest: the newest open one with a target (the journal's default).
    var mapObjective = null;
    for (var m = 0; m < objectives.length && !mapObjective; m++) if (objectives[m].map) mapObjective = objectives[m];
    var plugin = String(raw.plugin || '');
    var leftover = !raw.completed && !raw.failed && bucketOf(raw.type) === 'misc' &&
      (raw.objectives || []).length > 0 && !(raw.objectives || []).some(function (o) { return o.state === 1; });
    var desc = String(raw.desc || '');
    var notes = (raw.notes || []).map(function (n) {
      var name = String(n.name || '纸条');
      var text = String(n.text || '');
      return { book: String(n.book || ''), name: name, text: text, folded: fold(name + ' ' + text) };
    });
    return {
      id: raw.id,
      inst: raw.inst,
      // A quest with no name (radiant favours) goes by its newest objective, as in the vanilla journal's Misc list.
      name: String(raw.name || (objectives[0] && objectives[0].text) || '（未命名任务）'),
      folded: fold(raw.name || (objectives[0] && objectives[0].text)),
      plugin: plugin,
      pluginShort: plugin.replace(/\.(esp|esm|esl)$/i, ''),
      pluginFolded: fold(plugin),
      desc: desc,
      descFolded: fold(desc),
      notes: notes,
      type: raw.type,
      // What "changed" means for the NEW badge: the objectives (text + state) and the journal text.
      sig: desc + '|' + (raw.objectives || []).map(function (o) { return o.state + ':' + o.text; }).join('|'),
      isNew: false,
      typeName: String(raw.typeName || ''),
      bucket: bucketOf(raw.type),
      tracked: !!raw.tracked,
      // 1.4.0: pins and hides belong to the current run; an earlier run never shows them.
      pinned: !raw.oldRun && !!pinSet[String(raw.id || '')],
      hidden: !raw.oldRun && !!hiddenSet[String(raw.id || '')],
      oldRun: !!raw.oldRun,
      ready: !!raw.ready,
      readyWhy: String(raw.readyWhy || ''),
      done: !!raw.completed || !!raw.failed || leftover,
      failed: !!raw.failed,
      // "Finished": a misc quest that is still running but has no objective left to do (e.g. the vanilla
      // "An enemy's gratitude" letter quests, WIKill*). The vanilla journal's Misc list shows only open objectives, so
      // these never appear there; here they go with the completed ones instead of cluttering the open list.
      leftover: leftover,
      status: raw.failed ? '失败' : (raw.completed ? '已完成' : (leftover ? '做完了' : '')),
      objectives: objectives,
      mapObjective: mapObjective,
      order: 0
    };
  }

  function tokens() {
    return fold(search.value).split(/\s+/).filter(function (t) { return t.length > 0; });
  }

  // Every search word must appear somewhere in the quest: name, objectives, journal text or plugin name.
  function matches(quest, words) {
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (quest.folded.indexOf(w) !== -1 || quest.descFolded.indexOf(w) !== -1 || quest.pluginFolded.indexOf(w) !== -1) continue;
      var found = false;
      for (var n = 0; n < quest.notes.length && !found; n++) found = quest.notes[n].folded.indexOf(w) !== -1;
      for (var k = 0; k < quest.objectives.length && !found; k++) {
        found = quest.objectives[k].folded.indexOf(w) !== -1 ||
          (quest.objectives[k].state === 1 && quest.objectives[k].whereFolded.indexOf(w) !== -1);
      }
      if (!found) return false;
    }
    return true;
  }

  // Appends text to a node with every search word wrapped in <mark>. Built with text nodes only (no innerHTML),
  // so quest text can never inject markup.
  function appendHighlighted(node, text, words) {
    var folded = fold(text);
    if (folded.length !== text.length || words.length === 0) {
      // Folding changed the length (rare characters): no offsets to trust, show plain text.
      node.appendChild(document.createTextNode(text));
      return;
    }
    var marks = new Array(text.length);
    words.forEach(function (w) {
      var at = folded.indexOf(w);
      while (at !== -1) {
        for (var i = at; i < at + w.length; i++) marks[i] = true;
        at = folded.indexOf(w, at + w.length);
      }
    });
    var i = 0;
    while (i < text.length) {
      var j = i;
      while (j < text.length && !!marks[j] === !!marks[i]) j++;
      var piece = document.createTextNode(text.slice(i, j));
      if (marks[i]) {
        var mark = document.createElement('mark');
        mark.appendChild(piece);
        node.appendChild(mark);
      } else {
        node.appendChild(piece);
      }
      i = j;
    }
  }

  function objectiveHits(objective, words) {
    for (var i = 0; i < words.length; i++) if (objective.folded.indexOf(words[i]) !== -1 || objective.whereFolded.indexOf(words[i]) !== -1) return true;
    return false;
  }

  function renderRow(quest, words) {
    var li = document.createElement('li');
    li.className = 'quest' + (quest.tracked ? ' tracked' : '') + (quest.done ? ' done' : '');
    li.setAttribute('data-index', String(quests.indexOf(quest)));
    li.title = quest.done && !quest.tracked ? '这个任务没有可追踪的内容了' : (quest.tracked ? '点击取消追踪' : '点击追踪');

    var head = document.createElement('div');
    head.className = 'head';
    var star = textEl('span', 'star' + (quest.pinned ? ' on' : ''), quest.pinned ? '\u2605' : '\u2606');
    star.title = quest.pinned ? '取消置顶（P）' : '置顶（P）';
    head.appendChild(star);
    var name = document.createElement('span');
    name.className = 'name';
    appendHighlighted(name, quest.name, words);
    head.appendChild(name);
    var tags = document.createElement('span');
    tags.className = 'tags';
    if (quest.isNew) tags.appendChild(tag('New', 'tag-new'));
    if (quest.tracked) tags.appendChild(tag('已追踪', 'tag-tracked'));
    if (isReady(quest)) tags.appendChild(readyTag());
    if (quest.done) tags.appendChild(tag(quest.status, 'tag-done'));
    var near = nearness(quest);
    if (near === 2) tags.appendChild(hereTag(quest));
    else if (near === 1) tags.appendChild(nearTag(quest));
    if (!groupedNow) tags.appendChild(tag(typeLabel(quest), 'tag-type'));  // the heading says it (0.13.0)
    head.appendChild(tags);
    li.appendChild(head);
    if (quest.plugin) {
      var from = document.createElement('div');
      from.className = 'from';
      appendHighlighted(from, quest.pluginShort, words);
      li.appendChild(from);
    }

    // Current objectives first (newest first, like the journal); finished ones only when they match the search.
    var shown = quest.objectives.filter(function (o) { return o.state === 1; });
    var extra = quest.objectives.filter(function (o) { return o.state !== 1 && words.length > 0 && objectiveHits(o, words); });
    if (quest.done && shown.length === 0 && extra.length === 0) shown = quest.objectives.slice(0, 1);
    var max = options.maxObjectives;
    var hidden = Math.max(0, shown.length - max);
    shown = shown.slice(0, max).concat(extra.slice(0, max));
    if (shown.length > 0) {
      var ul = document.createElement('ul');
      ul.className = 'objectives';
      shown.forEach(function (o) {
        var item = document.createElement('li');
        if (o.state !== 1) item.className = 'finished';
        appendHighlighted(item, o.text, words);
        if (o.state === 1 && o.where) {
          var at = textEl('span', 'where', '');
          appendHighlighted(at, o.where, words);
          item.appendChild(at);
        }
        ul.appendChild(item);
      });
      if (hidden > 0) {
        var more = document.createElement('li');
        more.className = 'more';
        more.textContent = '+' + hidden + ' 个目标';
        ul.appendChild(more);
      }
      li.appendChild(ul);
    }
    return li;
  }

  function headingRow(key, count, isFolded) {
    var li = textEl('li', 'group' + (isFolded ? ' folded' : '') + (key === 'pinned' ? ' g-pinned' : ''), '');
    li.setAttribute('data-group', key);
    li.appendChild(textEl('span', 'g-arrow', isFolded ? '\u25B8' : '\u25BE'));
    li.appendChild(textEl('span', 'g-name', GROUPS[GROUP_RANK[key]].label));
    li.appendChild(textEl('span', 'g-count', String(count)));
    li.title = isFolded ? '点击展开这些任务' : '点击折叠这组';
    return li;
  }

  function typeLabel(quest) {
    return quest.typeName === 'None' ? '杂项' : quest.typeName.replace(/([a-z])([A-Z])/g, '$1 $2');
  }

  function tag(text, cls) {
    var s = document.createElement('span');
    s.className = 'tag ' + cls;
    s.textContent = text;
    return s;
  }

  // 1.5.0 R2: a long list (Completed on its own can be 1000+ quests on a long save) is drawn in parts: the first
  // ROW_CHUNK quest rows, then more as the list scrolls near its end or the selection moves past the drawn rows.
  // Every render rebuilds the rows (each keystroke in the search box), so drawing only what can be seen keeps typing
  // quick in Ultralight. visible[] still holds every quest, so counts, selection and the details pane are unchanged.
  var ROW_CHUNK = 150;
  var pendingRows = [];  // rows not drawn yet, in order: {q, words} or a heading {h, n, f}
  function drawMore(atLeast) {
    if (!pendingRows.length) return;
    var want = Math.max(ROW_CHUNK, atLeast || 0);
    var frag = document.createDocumentFragment();
    var drawn = 0;
    while (pendingRows.length && drawn < want) {
      var it = pendingRows.shift();
      if (it.q) { drawn += 1; frag.appendChild(renderRow(it.q, it.words)); }
      else frag.appendChild(headingRow(it.h, it.n, it.f));
    }
    while (pendingRows.length && !pendingRows[0].q && (pendingRows.length === 1 || !pendingRows[1].q)) {
      var h = pendingRows.shift();  // folded groups' headings right after the last drawn row (no rows of their own)
      frag.appendChild(headingRow(h.h, h.n, h.f));
    }
    list.appendChild(frag);
  }
  // Quest row `index` of visible[] is in the list (drawn).
  function ensureDrawn(index) {
    var have = list.querySelectorAll('li.quest').length;
    if (index >= have && pendingRows.length) drawMore(index - have + 1 + 20);
  }
  scroll.addEventListener('scroll', function () {
    if (pendingRows.length && scroll.scrollTop + scroll.clientHeight > scroll.scrollHeight - scroll.clientHeight) drawMore(0);
  });

  function render(resetScroll) {
    var words = tokens();
    var keepDrawn = resetScroll ? 0 : list.querySelectorAll('li.quest').length;  // a re-render keeps what was drawn
    columnsEl.classList.toggle('history-mode', single === 'history');
    panel.classList.toggle('history-on', single === 'history');  // 0.17.1: footer key hints
    panel.classList.toggle('hidden-on', single === 'hidden');    // 1.1.0: "R3 unhide" on the Hidden tab
    var histShown = [];
    if (single === 'history') {
      visible = [];  // no quest rows: keyboard selection, Enter, P, H and M do nothing here
      histShown = history ? history.entries.filter(function (e) { return historyMatches(e, words); }) : [];
    } else if (single === 'nearby') {
      // Nearby mode ignores the type filters: everything with work in this town first, then what is within the radius.
      visible = quests.filter(function (q) { return nearness(q) > 0 && matches(q, words); });
      visible.sort(function (a, b) {
        return (nearness(b) - nearness(a)) || (isReady(b) - isReady(a)) || (quests.indexOf(a) - quests.indexOf(b));
      });
    } else if (single === 'ready') {
      // 1.4.0: what you can hand in now; where you are first (here, then near), then tracked, then the list order.
      visible = quests.filter(function (q) { return isReady(q) && matches(q, words); });
      visible.sort(function (a, b) {
        return (nearness(b) - nearness(a)) || (b.tracked - a.tracked) || (quests.indexOf(a) - quests.indexOf(b));
      });
    } else if (single) {
      // 0.14.0 Pinned / Hidden: every quest of that kind, finished ones last (quests[] is in sort order).
      visible = quests.filter(function (q) { return inSingle(q, single) && matches(q, words); });
    } else {
      visible = quests.filter(function (q) { return inCombined(q) && matches(q, words); });
    }
    while (list.firstChild) list.removeChild(list.firstChild);
    pendingRows = [];
    var frag = document.createDocumentFragment();
    if (single === 'history') {
      groupedNow = false;
      histShown.forEach(function (e) { frag.appendChild(historyRow(e, words)); });
    } else if (single) {
      groupedNow = false;  // the single views are flat lists; pinned rows keep their star
      visible.forEach(function (q) { pendingRows.push({ q: q, words: words }); });
    } else {
      // 0.13.0: group order first, then the chosen sort (quests[] is already in sort order).
      var pos = {};
      quests.forEach(function (q, i) { pos[keyOf(q)] = i; });
      visible.forEach(function (q) { q.group = groupOf(q); });
      visible.sort(function (a, b) {
        var ra = a.group ? GROUP_RANK[a.group] : 0.5, rb = b.group ? GROUP_RANK[b.group] : 0.5;  // flat rows after Pinned
        return (ra - rb) || (pos[keyOf(a)] - pos[keyOf(b)]);
      });
      groupedNow = headingsOn();
      var counts = {};
      visible.forEach(function (q) { counts[q.group] = (counts[q.group] || 0) + 1; });
      var openAll = words.length > 0;  // while searching every group is open, so a hit is never hidden
      var shown = [];
      var current = null;
      visible.forEach(function (q) {
        if (q.group !== current) {
          current = q.group;
          if (current) pendingRows.push({ h: current, n: counts[current], f: !openAll && !!folded[current] });
        }
        if (current && !openAll && folded[current]) return;
        shown.push(q);
        pendingRows.push({ q: q, words: words });
      });
      visible = shown;  // keyboard selection moves over the shown rows only
    }
    list.appendChild(frag);
    drawMore(keepDrawn);
    if (resetScroll) scroll.scrollTop = 0;
    if (selKey && selIndex() === -1) selKey = visible.length ? keyOf(visible[0]) : '';
    paintSelection();
    renderDetail(words);
    untrackButton.disabled = !quests.some(function (q) { return q.tracked; });

    var total = quests.filter(function (q) { return !q.hidden && (filters.done || !q.done); }).length;
    var tracked = quests.filter(function (q) { return q.tracked; }).length;
    var fresh = quests.filter(function (q) { return q.isNew && !q.hidden; }).length;
    var nHere = quests.filter(function (q) { return nearness(q) === 2; }).length;
    var nNear = quests.filter(function (q) { return nearness(q) === 1; }).length;
    var nHidden = quests.filter(function (q) { return q.hidden; }).length;
    var nReady = quests.filter(isReady).length;
    if (readyButton) {
      readyButton.style.display = readyOn() ? '' : 'none';  // inline: the stylesheet's display rules beat the attribute
      readyButton.classList.toggle('glow', nReady > 0);
      readyButton.title = '现在可提交的任务：' + nReady + ' 个（你已带着交付所需的东西，' +
        '或上一步做完后下一步会给东西）。点击只看这些。';
    }
    singleTabs.forEach(function (t) {
      var v = t.getAttribute('data-view');
      if (v === 'history') {  // its count is known only once it has been opened in this game session
        tabText(t, history ? (words.length ? history.entries.filter(function (e) { return historyMatches(e, words); }).length : history.entries.length) : '');
        t.classList.toggle('on', single === v);
        return;
      }
      var n = v === 'nearby' ? nHere + nNear : quests.filter(function (q) { return inSingle(q, v) && matches(q, words); }).length;
      tabText(t, n);
      t.classList.toggle('on', single === v);
    });
    nearbyButton.classList.toggle('glow', nHere > 0);
    nearbyButton.classList.toggle('warm', nHere === 0 && nNear > 0);
    nearbyButton.title = (here.areaName ? '你当前在' + here.areaName + '。' : '') +
      '这个城镇里有目标的任务 ' + nHere + ' 个，' + here.radius + ' 米内还有 ' + nNear +
      ' 个。点击只看这些。';
    if (single === 'history') {
      status.textContent = '通知：' + (history ? '显示 ' + histShown.length + '/' + history.entries.length +
        ' 条（本次游戏会话，仅保留最新 ' + history.cap + ' 条）' : '读取中…');
    } else status.textContent = (single ? SINGLE_NAMES[single] + '：' : '') + '显示 ' + visible.length + '/' + total +
      (tracked ? ' · 追踪 ' + tracked : '') + (fresh ? ' · 新 ' + fresh : '') +
      (nHidden ? ' · 隐藏 ' + nHidden : '');
    // Each tab shows how many quests it covers with the current search; the combined tabs are lit only in that view.
    chips.forEach(function (chip) {
      var key = chip.getAttribute('data-filter');
      var n = quests.filter(function (q) {
        if (q.hidden || !matches(q, words)) return false;
        if (key === 'done') return q.done;
        return q.bucket === key && (filters.done || !q.done);
      }).length;
      tabText(chip, n);
      chip.classList.toggle('on', !single && !!filters[key]);
    });
    if (single === 'history') {
      empty.textContent = !history ? '正在读取通知…' : histShown.length ? '' : history.entries.length ?
        '没有通知符合“' + search.value.trim() + '”。' :
        '本次游戏会话还没有通知。任务通知框和游戏自带提示会在出现时列在这里（不保存：关游戏即清空）。再点一次「通知」返回。';
    } else if (listProblem) {
      empty.textContent = '无法读取任务列表（' + listProblem + '）。暂停菜单的「任务」页仍可用。';
    } else if (quests.length === 0) {
      empty.textContent = '你的任务日志里还没有任务。';
    } else if (visible.length === 0 && single === 'pinned') {
      empty.textContent = '没有已置顶的任务' + (words.length > 0 ? '符合“' + search.value.trim() + '”' : '') +
        '。用星标或 P 置顶。再点「已置顶」看全部。';
    } else if (visible.length === 0 && single === 'hidden') {
      empty.textContent = '没有已隐藏的任务' + (words.length > 0 ? '符合“' + search.value.trim() + '”' : '') +
        '。按 H 或右侧「隐藏」按钮可隐藏。再点「已隐藏」看全部。';
    } else if (visible.length === 0 && single === 'ready') {
      empty.textContent = '现在没有可提交的任务' + (words.length > 0 ? '符合“' + search.value.trim() + '”' : '') +
        '。当你带着交付所需的东西，或上一步已完成后下一步会给东西时，任务会出现在这里。' +
        '委托、人情、跑腿之类的差事会出现在这里；只是让你去和某人说话的故事步骤、' +
        '付金币的任务和赏金不算。再点「可交付」看全部。';
    } else if (visible.length === 0 && single === 'nearby') {
      empty.textContent = ((here.areaName ? '在' + here.areaName + '或 ' : '在 ') + here.radius + ' 米内没有可做的事') +
        (words.length > 0 ? '符合“' + search.value.trim() + '”' : '') +
        '。只算带任务标记的目标。再点「附近」看全部。';
    } else if (visible.length === 0) {
      empty.textContent = words.length > 0 ? '没有任务符合“' + search.value.trim() + '”和这些筛选条件。' : '没有符合这些筛选条件的任务。';
    } else {
      empty.textContent = '';
    }
    // Say when the search would find quests that a filter is hiding, so an empty list is never a dead end.
    var hiddenHits = (words.length === 0 || single) ? 0 : quests.filter(function (q) {  // (never in the single views)
      return visible.indexOf(q) === -1 && !q.hidden && matches(q, words);  // groups are all open while searching
    }).length;
    if (hiddenHits > 0) {
      empty.textContent += (empty.textContent ? ' ' : '') + hiddenHits + (visible.length ? ' 个' : ' 个任务') + '符合条件，' +
        '但在左侧其它页（主线 / 支线 / 杂项 / 已完成）里。';
    }
    empty.hidden = empty.textContent === '';
  }

  // ---- 0.14.0 tabs ----
  var SINGLE_NAMES = { pinned: '已置顶', nearby: '附近', ready: '可交付', hidden: '已隐藏', history: '通知' };

  // ---- 0.17.0 Notifications tab: this game session's notifications, from the plugin (memory only) ----
  var history = null;    // {cap, total, entries[]} newest first; null = not asked yet / waiting
  var HOW = { 'box': '', 'vanilla': '游戏自带文字', 'vanilla-disabled': '游戏自带文字（已关闭）',
    'vanilla-B612': '游戏自带文字（B612）', 'vanilla-not-ready': '游戏自带文字（页面未就绪）',
    'bounty-replaced': '已被赏金框替代', 'vanilla-icon': '游戏自带图标' };

  function stripTags(s) { return String(s || '').replace(/<[^<>]*>/g, ''); }

  function historyText(e) {
    if (e.kind === 'game') return stripTags(e.text);
    return [e.head, e.quest, e.line, e.where].filter(function (x) { return x; }).join(' \u00b7 ');
  }

  function historyMatches(e, words) {
    if (!words.length) return true;
    var hay = fold(historyText(e) + ' ' + (e.real || '') + ' ' + (e.game || ''));
    return words.every(function (w) { return hay.indexOf(w) !== -1; });
  }

  function historyRow(e, words) {
    var li = textEl('li', 'hist', '');
    var meta = textEl('div', 'h-meta', '');
    meta.appendChild(textEl('span', 'h-kind', e.kind === 'game' ? '游戏' : String(e.kind || '').indexOf('bounty') === 0 ? '犯罪' : '任务'));
    meta.appendChild(textEl('span', 'h-time', (e.real || '') + (e.game ? ' \u00b7 ' + e.game : '')));
    if (e.folded) meta.appendChild(textEl('span', 'h-flag warn', '未显示：一次性太多'));
    if (HOW[e.how]) meta.appendChild(textEl('span', 'h-flag', HOW[e.how]));
    li.appendChild(meta);
    var body = textEl('div', 'h-body', '');
    if (e.kind === 'game') {
      if (words.length || typeof window.qsoRenderLine !== 'function') appendHighlighted(body, stripTags(e.text), words);
      else window.qsoRenderLine(body, String(e.text || ''));
    } else {
      var head = textEl('div', 'h-sub', '');
      appendHighlighted(head, String(e.head || ''), words);
      body.appendChild(head);
      var q = textEl('div', '', '');
      appendHighlighted(q, String(e.quest || ''), words);
      body.appendChild(q);
      if (e.line) { var l = textEl('div', 'h-sub', ''); appendHighlighted(l, '\u25c7 ' + e.line + (e.more > 0 ? ' (+' + e.more + ' 条）' : ''), words); body.appendChild(l); }
      if (e.where) { var w = textEl('div', 'h-sub', ''); appendHighlighted(w, '\u2014 ' + e.where, words); body.appendChild(w); }
    }
    li.appendChild(body);
    return li;
  }

  window.qsoHistory = function (json) {
    try { history = JSON.parse(json || '{}'); } catch (e) { history = { cap: 0, total: 0, entries: [] }; }
    history.entries = history.entries || [];
    if (single === 'history') render(false);
  };

  // The combined tabs: Main / Side / Misc / Completed as switched on; hidden quests never.
  // 1.5.0 R2 (user, TESTING-1.5.0 G2): Completed lit on its own = every completed quest of any type. Before, Completed
  // only added the finished quests of the lit Main / Side / Misc tabs, so alone it showed nothing ("I don't expect
  // players to remember every quest they completed").
  function completedOnly() { return !!filters.done && !filters.main && !filters.side && !filters.misc; }
  function inCombined(q) {
    if (q.hidden) return false;
    if (q.done && !filters.done) return false;
    if (completedOnly()) return !!q.done;
    return !!filters[q.bucket];
  }

  function inSingle(q, view) {
    if (view === 'pinned') return q.pinned && !q.hidden;  // hidden wins: a hidden quest shows only under Hidden
    if (view === 'hidden') return q.hidden;
    if (view === 'nearby') return nearness(q) > 0;
    if (view === 'ready') return isReady(q);
    return false;
  }

  function tabText(tab, n) {
    while (tab.firstChild) tab.removeChild(tab.firstChild);
    tab.appendChild(textEl('span', 't-label', tab.getAttribute('data-label')));
    tab.appendChild(textEl('span', 't-count', String(n)));
  }

  function setSingle(view) {
    single = single === view ? '' : view;  // clicking the lit single tab again goes back to the combined tabs
    nearbyWanted = single === 'nearby';
    if (single === 'history') { history = null; send('history'); }  // fresh each time the tab is opened
    selKey = '';
    render(true);
  }

  // 0.14.0: hidden per quest (all instances share it), saved by the plugin in the co-save. Silent: no boxes, not
  // nearby. Tracking and map markers are left alone.
  function toggleHide(quest) {
    if (!quest) return;
    if (quest.oldRun) { showToast('“' + quest.name + '”有更早的一轮：请改为隐藏当前这一轮。', 'off'); return; }
    var on = !quest.hidden;
    if (on) hiddenSet[quest.id] = true; else delete hiddenSet[quest.id];
    quests.forEach(function (q) { if (q.id === quest.id && !q.oldRun) q.hidden = on; });
    send('hide:' + quest.id + ':' + (on ? 1 : 0));
    showToast(on ? '已隐藏：' + quest.name + '。它现在在「已隐藏」页。' : '已重新显示：' + quest.name, on ? 'off' : 'on');
    renderKeepingPlace(quest);
  }

  function send(command) {
    if (typeof window.qsoCommand === 'function') window.qsoCommand(command);
  }

  // ---- detail pane: 1.1.1: the quest under the mouse (while the mouse is over the list or the pane), else the
  // selected quest, else the first one shown ----
  function focusedQuest() {
    var key = hoverKey || selKey;
    for (var i = 0; i < visible.length; i++) if (keyOf(visible[i]) === key) return visible[i];
    return visible[0] || null;
  }

  function renderDetail(words) {
    while (detail.firstChild) detail.removeChild(detail.firstChild);
    var q = focusedQuest();
    if (!q) {
      detail.appendChild(textEl('p', 'd-empty', '未选中任务。'));
      return;
    }
    var title = textEl('h2', '', '');
    appendHighlighted(title, q.name, words);
    detail.appendChild(title);
    var meta = document.createElement('div');
    meta.className = 'd-meta';
    if (q.isNew) meta.appendChild(tag('New', 'tag-new'));
    if (q.hidden) meta.appendChild(tag('已隐藏', 'tag-done'));
    if (q.tracked) meta.appendChild(tag('已追踪', 'tag-tracked'));
    if (isReady(q)) meta.appendChild(readyTag());
    if (q.done) meta.appendChild(tag(q.status, 'tag-done'));
    if (q.oldRun) meta.appendChild(tag('更早的一轮', 'tag-done'));
    var qNear = nearness(q);
    if (qNear === 2) meta.appendChild(hereTag(q));
    else if (qNear === 1) meta.appendChild(nearTag(q));
    if (q.leftover) detail.appendChild(textEl('p', 'd-hint', '任务在游戏里仍在进行，但已经没有可做的事。原版日志不会列出它；这里把它归在已完成任务中。'));
    meta.appendChild(tag(typeLabel(q), 'tag-type'));
    detail.appendChild(meta);
    // 1.4.0 test (user 2026-12-04): no "可以提交。<原因>" line here; the READY tag and the objective say it.
    if (q.oldRun) detail.appendChild(textEl('p', 'd-hint', '又重新开始的任务的旧一轮（新的委托或差事）。它归在已完成任务里；要置顶或隐藏请对当前这一轮操作。'));
    var pinButton = textEl('button', 'chip action d-pinbutton' + (q.pinned ? ' on' : ''), q.pinned ? '\u2605 取消置顶' : '\u2606 置顶');
    if (q.oldRun) pinButton.disabled = true;
    pinButton.type = 'button';
    pinButton.setAttribute('data-pin', '1');
    pinButton.title = q.pinned ? '取消置顶（P）' : '把这个任务置顶，对本角色有效（P）';
    detail.appendChild(pinButton);
    var hideButton = textEl('button', 'chip action d-hidebutton' + (q.hidden ? ' on' : ''), q.hidden ? '取消隐藏' : '隐藏');
    if (q.oldRun) hideButton.disabled = true;
    hideButton.type = 'button';
    hideButton.setAttribute('data-hide', '1');
    hideButton.title = q.hidden ? '在其它页重新显示这个任务（H）' :
      '隐藏这个任务：只在「已隐藏」页显示，也不发通知。不改变追踪状态（H）';
    detail.appendChild(hideButton);
    if (q.mapObjective) {
      var mapButton = textEl('button', 'chip action d-mapbutton', '在地图上显示');
      mapButton.type = 'button';
      mapButton.setAttribute('data-map', String(q.mapObjective.index));
      mapButton.title = '关闭本界面并在地图上标记：' + q.mapObjective.text + ' (M)';
      detail.appendChild(mapButton);
    }
    if (q.plugin) {
      var from = textEl('div', 'd-from', '来自 ');
      appendHighlighted(from, q.plugin, words);
      detail.appendChild(from);
    }
    var desc = textEl('p', 'd-desc', '');
    if (q.desc) appendHighlighted(desc, q.desc, words);
    else { desc.textContent = '任务日志里没有这个任务的描述。'; desc.className += ' d-none'; }
    detail.appendChild(desc);
    // 0.15.0: the quest's notes (a missive, a letter), folded; a search word inside a note opens it.
    q.notes.forEach(function (n) {
      var noteKey = keyOf(q) + '#' + n.book;
      var hit = words.length > 0 && words.some(function (w) { return n.folded.indexOf(w) !== -1; });
      var open = !!openNotes[noteKey] || hit;
      var line = textEl('button', 'd-note' + (open ? ' open' : ''), '');
      line.type = 'button';
      line.setAttribute('data-note', noteKey);
      line.title = open ? '折叠纸条' : '显示纸条内容（不会打开物品）';
      line.appendChild(textEl('span', 'd-note-arrow', open ? '▾' : '▸'));
      var label = textEl('span', 'd-note-name', '');
      appendHighlighted(label, n.name, words);
      line.appendChild(label);
      detail.appendChild(line);
      if (open) {
        var body = textEl('p', 'd-note-text', '');
        appendHighlighted(body, n.text, words);
        detail.appendChild(body);
      }
    });
    if (q.objectives.length) {
      detail.appendChild(textEl('h3', '', '目标'));
      var ul = document.createElement('ul');
      ul.className = 'objectives';
      q.objectives.forEach(function (o) {  // newest first, finished ones crossed out
        var item = document.createElement('li');
        if (o.state !== 1) item.className = 'finished';
        appendHighlighted(item, o.text, words);
        if (o.state === 1 && o.whereFull) {
          var at = textEl('div', 'd-where', '');
          appendHighlighted(at, o.whereFull, words);
          item.appendChild(at);
        }
        if (o.map) {
          var pin = textEl('button', 'd-pin', '地图');
          pin.type = 'button';
          pin.setAttribute('data-map', String(o.index));
          pin.title = '在地图上显示此目标';
          item.appendChild(pin);
        }
        ul.appendChild(item);
      });
      detail.appendChild(ul);
    }
    var pad = typeof padMode !== 'undefined' && padMode;  // 1.1.0: pad button names while the pad is in use
    var trackText = q.tracked ? '取消追踪' : '追踪';
    var hint = textEl('p', 'd-hint', q.done && !q.tracked ? '' : (pad ? 'A：' + trackText : 'Enter 或点击任务：' + trackText));
    if (!q.oldRun) {  // 1.4.0: an earlier run can't be pinned or hidden
      hint.textContent += (hint.textContent ? ' \u00b7 ' : '') + (pad ? 'X：' : 'P 或星标：') + (q.pinned ? '取消置顶' : '置顶') +
        ' \u00b7 ' + (pad ? 'R3：' : 'H：') + (q.hidden ? '取消隐藏' : '隐藏');
    }
    detail.appendChild(hint);
    if (!q.mapObjective && !q.done) {
      detail.appendChild(textEl('p', 'd-hint', '地图上无可显示内容：没有开着的目标带标记（原版日志同样没有「在地图上显示」）。'));
    }

    if (typeof padZone !== 'undefined' && padMode && padZone === 'detail') paintPadFocus();  // rebuilt: ring again
  }

  var columnsEl = document.getElementById('columns');

  function textEl(tagName, cls, text) {
    var el = document.createElement(tagName);
    if (cls) el.className = cls;
    el.textContent = text;
    return el;
  }

  // ---- sorting: applied on open and when the Sort button is pressed, never while clicking (rows stay put) ----
  function sortQuests() {
    if (headingsOn() && SORTS[sortIndex].key === 'type') sortIndex = 0;  // the headings already group by type
    var mode = SORTS[sortIndex].key;
    quests.sort(function (a, b) {
      if (a.done !== b.done) return a.done ? 1 : -1;
      if (mode === 'tracked' && a.tracked !== b.tracked) return a.tracked ? -1 : 1;
      if (mode === 'tracked' && isReady(a) !== isReady(b)) return isReady(a) ? -1 : 1;  // 1.4.0: then what you can hand in
      if (mode === 'newest' && a.isNew !== b.isNew) return a.isNew ? -1 : 1;
      if (mode === 'az') { var c = a.name.localeCompare(b.name); if (c) return c; }
      if (mode === 'type') {
        var ta = a.type === 1 ? -1 : a.type, tb = b.type === 1 ? -1 : b.type;  // Main first
        if (ta !== tb) return ta - tb;
      }
      return a.order - b.order;
    });
    sortButton.textContent = '排序：' + SORTS[sortIndex].label;
  }

  // ---- keyboard selection ----
  function selIndex() {
    for (var i = 0; i < visible.length; i++) if (keyOf(visible[i]) === selKey) return i;
    return -1;
  }

  function paintSelection() {
    var at = selIndex();
    if (at >= 0) ensureDrawn(at);  // 1.5.0 R2: a long list is drawn in parts
    var rows = list.querySelectorAll('li.quest');  // heading rows are not selectable
    for (var i = 0; i < rows.length; i++) {
      if (i === at) rows[i].classList.add('sel'); else rows[i].classList.remove('sel');
    }
    if (at >= 0 && rows[at]) {
      // Keep the selected row in view (manual, so it works without scrollIntoView options).
      var row = rows[at];
      var top = row.offsetTop - list.offsetTop;
      var prev = row.previousElementSibling;  // the first row of a group: keep its heading in view too
      if (prev && prev.classList.contains('group') && top - prev.offsetHeight < scroll.scrollTop) top -= prev.offsetHeight;
      if (top < scroll.scrollTop) scroll.scrollTop = top;
      else if (top + row.offsetHeight > scroll.scrollTop + scroll.clientHeight) scroll.scrollTop = top + row.offsetHeight - scroll.clientHeight;
    }
  }

  function select(index) {
    hoverKey = '';  // 1.1.1: the keyboard / pad selection takes the pane back from a mouse preview
    if (visible.length === 0) { selKey = ''; paintSelection(); return; }
    index = Math.max(0, Math.min(visible.length - 1, index));
    selKey = keyOf(visible[index]);
    paintSelection();
    renderDetail(tokens());
  }

  function leaveBox() {
    search.blur();
    keyNav = true;  // 1.1.1: Down out of the box: the list has the focus (gold frame)
    padZone = 'list';
    if (selIndex() === -1) select(0);
    paintPadFocus();
  }

  function backToBox() {
    keyNav = false;  // 1.1.1: typing: the text cursor is the focus now, not the ring
    padZone = 'list';
    paintPadFocus();
    selKey = '';
    paintSelection();
    renderDetail(tokens());
    search.focus();
  }

  function syncChips() {
    chips.forEach(function (chip) {
      var key = chip.getAttribute('data-filter');
      if (filters[key]) chip.classList.add('on'); else chip.classList.remove('on');
    });
  }

  window.qsoOpened = function (json) {
    var data = {};
    try { data = JSON.parse(json || '{}'); } catch (e) { data = { list: { valid: false, problem: '插件传来的数据有误' } }; }
    build.textContent = '任务搜索与通知界面' + (data.build ? ' · build ' + data.build : '');
    captureHooked = !!data.captureHooked;
    b612Present = !!data.b612;
    var o = data.options || {};
    options.showCompleted = !!o.showCompleted;
    options.rememberSearch = !!o.rememberSearch;
    options.maxObjectives = Math.max(1, Math.min(10, Number(o.maxObjectives) || 3));
    journalCode = SCAN_TO_CODE[data.journalKey] || 'KeyJ';
    jkeyLabel.textContent = keyLabel(journalCode);
    if (data.settings) settingsValues = data.settings;
    applySavedTheme();  // 1.2.0: the colour preset (boxes.js)
    applyDisplay();  // 1.5.0: text size, full screen
    pinSet = {};
    (data.pins || []).forEach(function (id) { pinSet[String(id).toUpperCase()] = true; });
    hiddenSet = {};
    (data.hidden || []).forEach(function (id) { hiddenSet[String(id).toUpperCase()] = true; });
    showSettings(false);
    loadList(data.list || {});
    // NEW = a quest that was not there, or whose objectives / journal text changed, since the last open. After a save
    // is loaded there is nothing to compare with, so the first open marks nothing.
    if (data.loadId !== lastLoadId) { seen = null; lastLoadId = data.loadId; }
    var nowSeen = {};
    quests.forEach(function (q) {
      q.isNew = seen !== null && seen[keyOf(q)] !== q.sig;
      nowSeen[keyOf(q)] = q.sig;
    });
    seen = nowSeen;
    sortQuests();
    if (!options.rememberSearch || !openedBefore) {
      openedBefore = true;
      search.value = '';
      filters = { main: true, side: true, misc: true, done: options.showCompleted };
      single = '';
    }
    // Reopen on NEARBY if it was on when the overlay was closed, unless nothing is nearby now (0.10.1, user request).
    if (nearbyWanted) {
      single = quests.some(function (q) { return nearness(q) > 0; }) ? 'nearby' : '';
    } else if (single === 'pinned' && !quests.some(function (q) { return inSingle(q, 'pinned'); })) {
      single = '';  // an empty single view would open on nothing (e.g. another save was loaded)
    } else if (single === 'hidden' && !quests.some(function (q) { return q.hidden; })) {
      single = '';
    } else if (single === 'ready' && !quests.some(isReady)) {
      single = '';
    }
    if (single === 'history') { history = null; send('history'); }
    syncChips();
    selKey = '';
    hoverKey = '';
    toast.textContent = '';
    toast.className = '';
    panel.hidden = false;
    applyPause();
    render(true);
    // rc9: "gameMenu":false = the plugin could not find the game's journal functions on this game version: no System /
    // General Stats entries (and their line), no "长按 Start" hint.
    // (An inline display style, because the stylesheet's display rules would override the hidden attribute.)
    var gameMenuShow = data.gameMenu === false ? 'none' : '';
    Array.prototype.forEach.call(document.querySelectorAll('#tabs [data-game]'), function (b) {
      b.style.display = gameMenuShow;
      var rule = b.previousElementSibling;
      if (rule && rule.classList.contains('tab-rule')) rule.style.display = gameMenuShow;
    });
    Array.prototype.forEach.call(document.querySelectorAll('footer kbd'), function (k) {
      if (k.textContent === '长按 Start') k.parentNode.style.display = gameMenuShow;
    });
    if (data.pad) {  // 1.1.0: opened with the pad: the list is selected (no typing on a pad), pad hints show
      setPadMode(true);
      search.blur();
      if (single !== 'history') select(0);
      paintPadFocus();
    } else {
      setPadMode(false);
      search.focus();
    }
  };

  function loadList(raw) {
    listProblem = raw.valid === false ? String(raw.problem || '未知问题') : '';
    setHere(raw.here);
    quests = (raw.quests || []).map(prepare);
    quests.forEach(function (q, i) { q.order = i; });
  }

  function keyOf(q) { return q.id + '/' + q.inst; }

  // The game's real state after a track call: keep the current row order, search and filters, update the flags,
  // add any quest that appeared, drop any that left the journal.
  window.qsoRefresh = function (json) {
    if (panel.hidden) return;
    var raw;
    try { raw = JSON.parse(json || '{}'); } catch (e) { return; }
    if (raw.valid === false) return;  // keep showing what we have rather than blanking the list
    setHere(raw.here);
    var fresh = {};
    (raw.quests || []).forEach(function (r, i) { var q = prepare(r); q.order = i; fresh[keyOf(q)] = q; });
    var kept = [];
    quests.forEach(function (q) {
      var f = fresh[keyOf(q)];
      if (!f) return;
      f.order = q.order;
      f.isNew = q.isNew;
      kept.push(f);
      delete fresh[keyOf(q)];
    });
    Object.keys(fresh).forEach(function (k) { kept.push(fresh[k]); if (seen) seen[k] = fresh[k].sig; });
    quests = kept;
    render();
  };

  function showToast(text, cls) {
    toast.textContent = text;
    toast.className = 'show ' + (cls || '');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.className = ''; }, 2600);
  }

  list.addEventListener('mousedown', function (event) {
    var t = event.target;
    if (t && t.classList && (t.classList.contains('star') || t.classList.contains('group'))) event.preventDefault();
  });
  list.addEventListener('click', function (event) {
    var node = event.target;
    var g = node;
    while (g && g !== list && !(g.classList && g.classList.contains('group'))) g = g.parentNode;
    if (g && g !== list) {
      var gk = g.getAttribute('data-group');
      if (tokens().length > 0) { showToast('搜索时分组保持展开。', 'warn'); return; }
      folded[gk] = !folded[gk];
      render();
      return;
    }
    var onStar = !!(node && node.classList && node.classList.contains('star'));
    while (node && node !== list && !(node.classList && node.classList.contains('quest'))) node = node.parentNode;
    if (!node || node === list) return;
    var quest = quests[Number(node.getAttribute('data-index'))];
    if (!quest) return;
    selKey = keyOf(quest);
    if (onStar) togglePin(quest); else toggleTrack(quest);
  });

  // 1.1.1: re-render after pinning / hiding without the list jumping. The gold row stays at the same height on screen.
  // If the quest that changed was the selected one, the gold row moves on to the quest that was just below it (just
  // above at the end of the list), so you can work down the list; otherwise it stays on its quest. The list scrolls only
  // as much as needed to keep that row where the gold row was.
  function selRowY() {
    var row = list.querySelector('li.quest.sel');
    return row ? row.getBoundingClientRect().top - scroll.getBoundingClientRect().top : null;
  }

  function renderKeepingPlace(quest) {
    var at = selIndex();
    var wasSelected = at >= 0 && !!quest && keyOf(visible[at]) === keyOf(quest);
    var next = wasSelected ? (visible[at + 1] || visible[at - 1] || null) : null;
    var nextKey = next ? keyOf(next) : '';
    var y = selRowY();
    var top = scroll.scrollTop;
    render();
    if (wasSelected) {
      var i = -1;
      for (var n = 0; n < visible.length; n++) if (keyOf(visible[n]) === nextKey) i = n;
      if (i < 0 && visible.length) i = Math.min(at, visible.length - 1);
      selKey = i >= 0 ? keyOf(visible[i]) : '';
    }
    scroll.scrollTop = top;
    paintSelection();
    var y2 = selRowY();
    if (y !== null && y2 !== null) scroll.scrollTop += y2 - y;  // the gold row back where it was
    renderDetail(tokens());
  }

  // 0.13.0: pins are per quest (all instances of a radiant quest share one), saved by the plugin in the co-save.
  function togglePin(quest) {
    if (!quest) return;
    if (quest.oldRun) { showToast('“' + quest.name + '”有更早的一轮：请改为置顶当前这一轮。', 'off'); return; }
    var on = !quest.pinned;
    if (on) pinSet[quest.id] = true; else delete pinSet[quest.id];
    quests.forEach(function (q) { if (q.id === quest.id && !q.oldRun) q.pinned = on; });
    send('pin:' + quest.id + ':' + (on ? 1 : 0));
    showToast((on ? '已置顶：' : '已取消置顶：') + quest.name, on ? 'on' : 'off');
    renderKeepingPlace(quest);
  }

  // Same as the vanilla journal's "在地图上显示": the plugin closes the overlay and opens the map at the target.
  function showOnMap(quest, index) {
    if (!quest) return;
    var objective = null;
    quest.objectives.forEach(function (o) { if (o.map && (index === undefined || o.index === index)) objective = objective || o; });
    if (!objective) {
      showToast(quest.done ? quest.status + '的任务没有可在地图上显示的内容。' : '这个任务没有可在地图上显示的内容。', 'warn');
      return;
    }
    send('map:' + quest.id + ':' + quest.inst + ':' + objective.index);
  }

  detail.addEventListener('mousedown', function (event) {
    var t = event.target;
    if (t && t.getAttribute && (t.getAttribute('data-map') !== null || t.getAttribute('data-pin') !== null ||
      t.getAttribute('data-hide') !== null)) event.preventDefault();
    var nb = noteButton(t);
    if (nb) event.preventDefault();  // keep the focus in the search box
  });
  function noteButton(node) {
    while (node && node !== detail) {
      if (node.getAttribute && node.getAttribute('data-note') !== null) return node;
      node = node.parentNode;
    }
    return null;
  }
  detail.addEventListener('click', function (event) {
    var node = event.target;
    var nb = noteButton(node);
    if (nb) {
      var nk = nb.getAttribute('data-note');
      if (openNotes[nk]) delete openNotes[nk]; else openNotes[nk] = true;
      renderDetail(tokens());
      return;
    }
    if (node && node.getAttribute && node.getAttribute('data-pin') !== null) { togglePin(focusedQuest()); return; }
    if (node && node.getAttribute && node.getAttribute('data-hide') !== null) { toggleHide(focusedQuest()); return; }
    if (!node || !node.getAttribute || node.getAttribute('data-map') === null) return;
    showOnMap(focusedQuest(), Number(node.getAttribute('data-map')));
  });

  window.qsoNotice = function (text) { showToast(String(text || ''), 'warn'); };

  function toggleTrack(quest) {
    if (quest.done && !quest.tracked) {  // a finished quest that is somehow still tracked can still be untracked
      showToast(quest.status + '的任务无法追踪。', 'warn');
      return;
    }
    var on = !quest.tracked;
    quest.tracked = on;  // shown at once; the plugin sends the game's real state back when the call finishes
    send('track:' + quest.id + ':' + (on ? 1 : 0));
    showToast((on ? '追踪：' : '已取消追踪：') + quest.name, on ? 'on' : 'off');
    render();
  }

  list.addEventListener('mouseover', function (event) {
    var node = event.target;
    while (node && node !== list && !(node.classList && node.classList.contains('quest'))) node = node.parentNode;
    if (!node || node === list) return;
    var quest = quests[Number(node.getAttribute('data-index'))];
    if (!quest || keyOf(quest) === hoverKey) return;
    hoverKey = keyOf(quest);
    renderDetail(tokens());  // 1.1.1: preview it (only when the hovered quest changes; the selection is untouched)
  });

  // 1.1.1: the preview stays while the mouse is over the list or the details pane (so it can reach the previewed
  // quest's Pin / Hide / notes) and goes back to the selected quest anywhere else.
  // 1.1.1 rc2: the gap between the list and the pane belongs to their container (#columns): it counts as part of the
  // zone (before, crossing it slowly reverted the preview). Anywhere else the revert waits kHoverRevertMs and is
  // cancelled if the mouse comes back over the list, the gap or the pane first.
  var kHoverRevertMs = 200;
  var hoverRevertTimer = 0;
  function inPreviewZone(t) { return !!t && (t === columnsEl || scroll.contains(t) || detail.contains(t)); }
  function cancelHoverRevert() { if (hoverRevertTimer) { clearTimeout(hoverRevertTimer); hoverRevertTimer = 0; } }
  function scheduleHoverRevert() {
    if (hoverRevertTimer || !hoverKey) return;
    hoverRevertTimer = setTimeout(function () {
      hoverRevertTimer = 0;
      if (!hoverKey || panel.hidden) return;
      hoverKey = '';
      renderDetail(tokens());
    }, kHoverRevertMs);
  }
  document.addEventListener('mouseover', function (event) {
    if (!hoverKey || panel.hidden) return;
    if (inPreviewZone(event.target)) cancelHoverRevert(); else scheduleHoverRevert();
  });
  document.addEventListener('mouseout', function (event) {  // out of the page altogether
    if (hoverKey && !panel.hidden && !event.relatedTarget) scheduleHoverRevert();
  });

  sortButton.addEventListener('mousedown', function (event) { event.preventDefault(); });
  sortButton.addEventListener('click', function () {
    sortIndex = (sortIndex + 1) % SORTS.length;
    if (headingsOn() && SORTS[sortIndex].key === 'type') sortIndex = (sortIndex + 1) % SORTS.length;
    sortQuests();
    render(true);
  });

  singleTabs.forEach(function (t) {
    t.addEventListener('mousedown', function (event) { event.preventDefault(); });  // keep focus where it is
    t.addEventListener('click', function () { setSingle(t.getAttribute('data-view')); });
  });

  untrackButton.addEventListener('mousedown', function (event) { event.preventDefault(); });
  untrackButton.addEventListener('click', function () {
    var n = 0;
    quests.forEach(function (q) { if (q.tracked) { q.tracked = false; n += 1; } });
    if (!n) return;
    send('untrackall');
    showToast('已取消追踪 ' + n + ' 个任务。', 'off');
    render();
  });

  window.qsoClosed = function () {
    panel.hidden = true;
    search.blur();
    showSettings(false);
    applyPause();
  };

  search.addEventListener('input', function () { selKey = ''; render(true); });

  chips.forEach(function (chip) {
    chip.addEventListener('mousedown', function (event) { event.preventDefault(); });  // keep focus where it is
    chip.addEventListener('click', function () {
      var key = chip.getAttribute('data-filter');
      // In a single view (Pinned / Nearby / Hidden) a combined tab first takes you back to the combined list.
      if (single) { single = ''; nearbyWanted = false; } else { filters[key] = !filters[key]; }
      syncChips();
      render(true);
    });
  });

  // 1.5.0 R2 (B8): Esc steps back one level: an open preset list closes, Settings goes back to the quest list, the quest
  // list closes the overlay. The plugin reads Esc itself too (the page may not get the key) and calls qsoEsc(); one
  // press can reach both ways, so a second Esc within ESC_SAME_MS of the first is the same press.
  var ESC_SAME_MS = 250;
  var lastEsc = 0;
  function onEsc() {
    var now = Date.now();
    if (now - lastEsc < ESC_SAME_MS) return;
    lastEsc = now;
    if (panel.hidden) return;
    if (settingsOpen) {
      if (themeListOpen) closeThemeList(false);
      else { showSettings(false); if (padMode) paintPadFocus(); else search.focus(); }
      return;
    }
    send('close');
  }
  window.qsoEsc = onEsc;

  document.addEventListener('keydown', function (event) {
    if (panel.hidden) return;
    if (settingsOpen) {  // the Settings page: Esc goes back to the quests (an open preset list first), J closes
      var sk = event.keyCode;
      if (event.key === 'Escape' || sk === 27) {
        event.preventDefault();
        onEsc();
        return;
      }
      if (isJournalKey(event)) { event.preventDefault(); send('close'); return; }  // an open list's preview is dropped
      // 1.2.0: the arrow keys move the same ring as the D-pad, Enter = A; PgUp / PgDn / Home / End as LT / RT.
      var sa = { 37: 'left', 38: 'up', 39: 'right', 40: 'down', 13: 'accept', 33: 'pageUp', 34: 'pageDown', 36: 'home', 35: 'end' }[sk] ||
        { ArrowLeft: 'left', ArrowUp: 'up', ArrowRight: 'right', ArrowDown: 'down', Enter: 'accept', PageUp: 'pageUp',
          PageDown: 'pageDown', Home: 'home', End: 'end' }[event.key];
      if (sa) {
        event.preventDefault();
        if (!themeListOpen && !ringOn()) { keyNav = true; paintPadFocus(); if (sa !== 'accept') return; }  // first press: show the ring
        keyNav = keyNav || !padMode;
        padSettings(sa);
        return;
      }
      if (themeListOpen && event.key && event.key.length === 1 && /[a-z]/i.test(event.key)) {
        event.preventDefault();
        themeListLetter(event.key.toLowerCase());
      }
      return;
    }
    if (event.key === 'Escape' || event.keyCode === 27) {
      event.preventDefault();
      onEsc();
      return;
    }
    var k = event.keyCode;
    var inBox = document.activeElement === search;
    if (inBox) {
      if (event.key === 'ArrowUp' || k === 38) {  // 1.5.0 R2 (B9): up from the search box: the Settings button
        event.preventDefault();
        search.blur();
        keyNav = true;
        enterZone('gear', 0);
      } else if (event.key === 'ArrowDown' || event.key === 'Tab' || k === 40 || k === 9) {
        event.preventDefault();
        leaveBox();
      } else if (event.key === 'Enter' || k === 13) {
        event.preventDefault();  // Enter in the box tracks the top result
        if (visible.length) { selKey = keyOf(visible[0]); toggleTrack(visible[0]); }
      }
      return;
    }
    if (isJournalKey(event)) {
      event.preventDefault();
      send('close');
      return;
    }
    // 1.1.1: the arrow keys move the ring like the D-pad (left: tabs, right: details, up from the top: Untrack all,
    // then the search box); Enter presses the ringed control (in the list: track, as before). Esc still closes.
    var arrow = { 37: 'left', 38: 'up', 39: 'right', 40: 'down' }[k] ||
      { ArrowLeft: 'left', ArrowUp: 'up', ArrowRight: 'right', ArrowDown: 'down' }[event.key];
    if (arrow) {
      event.preventDefault();
      keyNav = true;
      padAction(arrow);
      return;
    }
    if ((event.key === 'Enter' || k === 13) && keyNav && padZone !== 'list') {
      event.preventDefault();
      padAction('accept');
      return;
    }
    if (keyNav && padZone !== 'list') {
      if (event.key === 'Tab' || k === 9) { event.preventDefault(); backToBox(); return; }
      if (event.key && event.key.length === 1 && !event.ctrlKey && !event.altKey &&
        !/^[pPhHmM ]$/.test(event.key)) { backToBox(); return; }  // typing: back into the search box
      if ([33, 34, 35, 36].indexOf(k) >= 0) enterList();  // PageUp / PageDown / Home / End act on the list
    }
    if (single === 'history') {  // 0.17.0: no rows to select; the arrows scroll the list
      var step = { 34: scroll.clientHeight, 33: -scroll.clientHeight }[k];
      if (step) { event.preventDefault(); scroll.scrollTop += step; return; }
      if (event.key === 'Home' || k === 36) { event.preventDefault(); scroll.scrollTop = 0; return; }
      if (event.key === 'End' || k === 35) { event.preventDefault(); scroll.scrollTop = scroll.scrollHeight; return; }  // 0.17.1
      if (event.key === 'Tab' || k === 9) { event.preventDefault(); backToBox(); return; }
      if (event.key && event.key.length === 1 && !event.ctrlKey && !event.altKey) backToBox();
      return;
    }
    var at = selIndex();
    var handled = true;
    if (event.key === 'PageDown' || k === 34) select(at + PAGE);
    else if (event.key === 'PageUp' || k === 33) select(Math.max(0, at - PAGE));
    else if (event.key === 'Home' || k === 36) select(0);
    else if (event.key === 'End' || k === 35) select(visible.length - 1);
    else if (event.key === 'Enter' || k === 13 || event.key === ' ' || k === 32) { if (at >= 0) toggleTrack(visible[at]); }
    else if (event.key === 'Tab' || k === 9) backToBox();
    else if ((event.key === 'm' || event.key === 'M' || k === 77) && !event.ctrlKey && !event.altKey) showOnMap(at >= 0 ? visible[at] : focusedQuest());
    else if ((event.key === 'p' || event.key === 'P' || k === 80) && !event.ctrlKey && !event.altKey) togglePin(at >= 0 ? visible[at] : focusedQuest());
    else if ((event.key === 'h' || event.key === 'H' || k === 72) && !event.ctrlKey && !event.altKey) toggleHide(at >= 0 ? visible[at] : focusedQuest());
    else handled = false;
    if (handled) {
      event.preventDefault();
      return;
    }
    if (event.key && event.key.length === 1 && !event.ctrlKey && !event.altKey) {
      backToBox();  // typing anywhere else goes back into the search box
    }
  });

  // ======== 0.11.0 notification boxes: since 0.16.0 in boxes.js ========
  // The boxes pause (and new ones wait) while this panel is open.
  function applyPause() {
    if (typeof window.qsoBoxesPanel === 'function') window.qsoBoxesPanel(!panel.hidden);
  }

  // ======== 0.11.0 Settings page ========
  // Every change is sent at once (the plugin applies it and saves it in My Games); the INI stays as it is.
  var settingsEl = document.getElementById('settings');
  var gearButton = document.getElementById('gear');
  var titleEl = document.getElementById('title');
  var settingsOpen = false;
  var settingsValues = {};
  var captureHooked = false;  // 0.16.0: the game-notification hook went in at startup (it can only go in then)
  var b612Present = false;    // 0.16.1: B612 NotificationManager is installed (the plugin checks at startup)
  var savedTimer = 0;
  var POSITIONS = ['左上', '右上', '左侧居中', '右侧居中', '左下', '右下'];
  var STEPS = {
    iBoxScale: { min: 50, max: 200, step: 10, unit: ' %' },
    iTextScale: { min: 100, max: 200, step: 10, unit: ' %' },  // 1.5.0
    iBoxSeconds: { min: 1, max: 60, step: 1, unit: ' s' },
    iLineSeconds: { min: 1, max: 60, step: 1, unit: ' s' },
    iBountySeconds: { min: 1, max: 60, step: 1, unit: ' s' },  // 1.5.0 R2
    iMaxBoxes: { min: 1, max: 10, step: 1, unit: '' },
    iMinBoxSeconds: { min: 1, max: 30, step: 1, unit: ' s' },
    iNearbyRadius: { min: 50, max: 5000, step: 50, unit: ' m' },
    iNearbyCooldown: { min: 0, max: 3600, step: 15, unit: ' s' }
  };

  function sv(key, fallback) { var v = Number(settingsValues[key]); return isNaN(v) ? fallback : v; }

  function setSetting(key, value) {
    settingsValues[key] = value;
    send('settings:' + key + '=' + value);
    if (key === 'bGroupHeadings') { sortQuests(); render(true); }
    if (key === 'iTextScale' || key === 'bFullscreen') applyDisplay();  // 1.5.0
    if (key === 'bShowReady') {  // 1.4.0: on = the plugin reads READY afresh; off = tags and tab go at once
      if (value) send('refresh');
      else if (single === 'ready') single = '';
      sortQuests();
      render(true);
    }
    renderSettings();
    var saved = document.getElementById('s-saved');
    if (saved) {
      saved.textContent = '已保存。';
      if (savedTimer) clearTimeout(savedTimer);
      savedTimer = setTimeout(function () { saved.textContent = ''; }, 1600);
    }
  }

  function button(text, cls, onClick, title) {
    var b = textEl('button', 'chip ' + (cls || ''), text);
    b.type = 'button';
    if (title) b.title = title;
    b.addEventListener('mousedown', function (event) { event.preventDefault(); });
    b.addEventListener('click', onClick);
    return b;
  }

  function row(label, control, hint) {
    var r = textEl('div', 's-row', '');
    r.appendChild(textEl('span', 's-label', label));
    r.appendChild(control);
    if (hint) r.appendChild(textEl('span', 's-hint', hint));
    return r;
  }

  function stepper(key, fallback) {
    var c = STEPS[key];
    var v = sv(key, fallback);
    var box = textEl('span', 's-step', '');
    box.appendChild(button('−', 'action', function () { setSetting(key, Math.max(c.min, v - c.step)); }));
    box.appendChild(textEl('span', 's-value', (key === 'iNearbyCooldown' && v === 0 ? '关' : v + c.unit)));
    box.appendChild(button('+', 'action', function () { setSetting(key, Math.min(c.max, v + c.step)); }));
    return box;
  }

  // 1.5.0 R2: a timer that Group timers overrides: greyed out, showing the time that applies; clicks do nothing.
  function greyStepper(key, fallback) {
    var c = STEPS[key];
    var box = textEl('span', 's-step', '');
    var why = '分组计时开着：「每个任务框停留」决定这一项';
    box.appendChild(button('−', 'action off-limits', function () {}, why));
    box.appendChild(textEl('span', 's-value s-grey', sv(key, fallback) + c.unit));
    box.appendChild(button('+', 'action off-limits', function () {}, why));
    return box;
  }

  // 1.5.0 R2 Over menu style: what each button does (the tip beside them).
  var OVER_TITLES = { 1: '通知框等菜单关闭', 2: '通知框显示在游戏性菜单之上', 3: '通知框显示在除载入画面外的一切之上' };
  var OVER_TIPS = {
    1: '①：通知框等所有菜单关闭后，按顺序依次出现。',
    2: '②：通知框会在对话、制作、背包、容器、交易、赠礼、训练、开锁、收藏、魔法与地图中显示。但仍会等载入画面、控制台、消息框、书籍、任务日志、睡觉/等待、升级与其它模组的菜单。',
    3: "③：通知框显示在除载入画面外的一切之上：所有菜单、控制台、书籍、任务日志、其它模组的窗口。只有载入画面（和标题菜单）会挡住它们。本任务界面打开期间仍会暂停它们。"
  };

  function toggle(key, label, title, fallback) {
    var on = sv(key, fallback === undefined ? 1 : fallback) !== 0;
    return button(label, on ? 'on' : '', function () { setSetting(key, on ? 0 : 1); }, title);
  }

  // 1.5.0: the Settings page has tabs along the top (user sketch design/settings-tabs-sketch-2026-12-04.png): the
  // selected tab joins the panel below like a folder tab. One entry per tab, a name and the function that fills its
  // page; a new tab is one more entry here. Arrow keys / the D-pad: on the tab row Left / Right switch tabs, Down goes
  // into the page; LB / RB switch tabs from anywhere (wrapping, like the quest tabs).
  var SETTINGS_TABS = [
    { name: '显示', title: '配色、文字大小、全屏', fill: fillDisplay },
    { name: '任务列表', title: '分组标题、可交付、地图上的日志键', fill: fillQuestList },
    { name: '通知框', title: '通知框何时出现、停留多久、分组计时、菜单上层样式、重复合并、游戏通知', fill: fillBoxes },
    { name: '消息', title: '你会收到哪些城镇、附近与赏金消息', fill: fillMessages }
  ];
  var settingsTab = 0;
  var settingsPage = null;  // the page of the selected tab (it scrolls; the tabs, buttons and key reminders stay)

  function group(title) {
    var g = textEl('div', 's-group', '');
    g.appendChild(textEl('h2', '', title));
    settingsPage.appendChild(g);
    return g;
  }

  function setSettingsTab(i, keepRing) {
    var n = SETTINGS_TABS.length;
    settingsTab = ((i % n) + n) % n;
    if (themeListOpen) closeThemeList(false);
    if (!keepRing) { padRow = 0; padCol = settingsTab; }
    renderSettings();
    if (settingsPage) settingsPage.scrollTop = 0;
  }

  function fillDisplay() {
    settingsPage.appendChild(buildLookGroup());  // 1.2.0
    var size = group('大小');
    size.appendChild(row('文字大小', stepper('iTextScale', 100),
      '整个任务界面一起缩放。文字很大时，标签列会单独滚动。通知框有各自的尺寸（「通知框」页）。'));
    var full = textEl('span', 's-chips', '');
    full.appendChild(toggle('bFullscreen', '铺满整个屏幕', '任务界面铺满屏幕，而不是居中一块面板', 0));
    size.appendChild(row('全屏', full, sv('bFullscreen', 0) !== 0 ? '开：界面铺满屏幕。' : '关：居中一块面板。'));
  }

  function fillQuestList() {
    var listGroup = group('任务列表');
    var listChips = textEl('span', 's-chips', '');
    listChips.appendChild(toggle('bGroupHeadings', '按任务类型分组', '主线、内战、魔神、支线、杂项等的分组标题；点一下即可折叠'));
    listGroup.appendChild(row('分组标题', listChips, sv('bGroupHeadings', 1) !== 0 ?
      '列表行不显示类型标记，由分组标题给出。已置顶的任务始终排最前。' :
      '单一平铺列表；已置顶的任务仍排最前。'));
    var readyChips = textEl('span', 's-chips', '');
    readyChips.appendChild(toggle('bShowReady', '显示可交付', '为现在可提交的任务显示「可交付」标记与「可交付」页'));
    listGroup.appendChild(row('可交付', readyChips, sv('bShowReady', 1) !== 0 ?
      '可交付：你身上带着交付对话所需的东西，或上一步做完后下一步会给你东西。金币与赏金不算。' :
      '不显示「可交付」标记，也没有「可交付」页。'));

    var keyGroup = group('日志键');
    var keyChips = textEl('span', 's-chips', '');
    keyChips.appendChild(toggle('bOpenOnMap', '在世界地图上也打开', '在世界地图上，日志键打开这个列表而不是游戏日志；「在地图上显示」随后移动已打开的地图'));
    keyGroup.appendChild(row('世界地图', keyChips, sv('bOpenOnMap', 1) !== 0 ? '下次按键时生效。' : '在地图上该键打开游戏自带日志。'));
  }

  function fillBoxes() {
    var captureOn = sv('bCaptureEnabled', 1) !== 0;
    // 0.16.0: with game notifications on, quest messages always use boxes (the game's own line would be caught anyway).
    var boxesOn = sv('iBoxStyle', 1) !== 0 || captureOn;

    var look = group('通知框');
    var style = textEl('span', 's-chips', '');
    if (captureOn) {
      var why = '游戏通知开着：任务消息一律用框';
      style.appendChild(button('任务框', 'on off-limits', function () {}, why));
      style.appendChild(button("游戏自带文字（左上）", 'off-limits', function () {}, why));
      look.appendChild(row('风格', style, '已置灰：游戏通知开着（见下），任务消息一律用框。'));
    } else {
      style.appendChild(button('任务框', boxesOn ? 'on' : '', function () { setSetting('iBoxStyle', 1); }));
      style.appendChild(button("游戏自带文字（左上）", boxesOn ? '' : 'on', function () { setSetting('iBoxStyle', 0); }));
      look.appendChild(row('风格', style));
    }
    var screen = textEl('div', 's-screen', '');
    screen.appendChild(textEl('span', 's-mid', '屏幕'));
    var pos = sv('iBoxPosition', 1);
    POSITIONS.forEach(function (name, i) {
      screen.appendChild(button(name, 'p' + i + (i === pos ? ' on' : ''), function () { setSetting('iBoxPosition', i); }));
    });
    look.appendChild(row('位置', screen, boxesOn ? '通知框从该侧滑入，从上到下由旧到新。游戏通知用同一位置。' : '只作用于通知框。'));
    look.appendChild(row('大小', stepper('iBoxScale', 100), '只作用于通知框；任务界面的文字大小在「显示」页。'));
    look.appendChild(row('同时最多几个框', stepper('iMaxBoxes', 5), '更多则排队：最旧的会提前离开，每秒一个。不会丢失任何一条。'));

    // 1.5.0 R2: every timer in one place (user: players may not know game lines have their own), and Group timers.
    var times = group('通知框停留时长');
    var grouped = sv('bGroupTimers', 1) !== 0;
    var groupChips = textEl('span', 's-chips', '');
    groupChips.appendChild(toggle('bGroupTimers', '分组计时', '所有类型统一时长：任务框、赏金框与游戏提示'));
    times.appendChild(row('计时', groupChips, grouped ?
      '开：「每个任务框停留」决定所有类型的框。另外两项置灰。' :
      '关：任务框、游戏提示与赏金框各自计时。'));
    times.appendChild(row('每个任务框停留', stepper('iBoxSeconds', 8), grouped ?
      '所有框：任务框、游戏提示与赏金框。计时只在它显示时走。' :
      '到达、离开、附近与任务更新。计时只在它显示时走。'));
    times.appendChild(row('每条游戏提示停留', grouped ? greyStepper('iBoxSeconds', 8) : stepper('iLineSeconds', 6),
      grouped ? '已置灰：分组计时开着。' :
      "游戏自带提示（获得物品、存档、其它模组消息）。" +
      (b612Present ? ' B612 处理的行（食物加成）仍用游戏自带文字。' : '')));
    times.appendChild(row('每个赏金框停留', grouped ? greyStepper('iBoxSeconds', 8) : stepper('iBountySeconds', 8),
      grouped ? '已置灰：分组计时开着。' : '悬赏变化，以及到达时的「通缉」。'));
    times.appendChild(row('最短停留', stepper('iMinBoxSeconds', 3), '一个框停留多久，之后排队的框才能把它顶掉。' +
      (sv('bLongNoteTime', 1) !== 0 ? ' 长框会自动多留一点（最多 30 秒）。' : '') + ' 漏看了？「通知」页会把它们全列出来。'));
    // 1.5.0 R3: the long-text extra time (and the game-line merge hold) can be switched off.
    var longChips = textEl('span', 's-chips', '');
    longChips.appendChild(toggle('bLongNoteTime', '长通知加时', '长框会自动多留一会儿，方便你看完'));
    times.appendChild(row('长通知', longChips, sv('bLongNoteTime', 1) !== 0 ?
      '开：超过 8 个词的框每多一个词多留 0.3 秒（最多 30 秒）；空闲时游戏提示多留 3 秒，这样重复内容还能合并进去。' :
      '关：每个框严格按上面的计时停留。游戏提示的重复只在其框仍在时合并。'));

    var when = group('通知框何时显示');
    // 1.5.0 R2: "菜单上层样式" #1 #2 #3 replaces the 1.5.0 on/off (bBoxesOverMenus 0 = #1, 1 = #2).
    var style3 = Math.max(1, Math.min(3, sv('iOverMenuStyle', 1)));
    var overChips = textEl('span', 's-chips s-nums', '');
    [1, 2, 3].forEach(function (n) {
      overChips.appendChild(button('#' + n, 's-num' + (n === style3 ? ' on' : ''), function () { setSetting('iOverMenuStyle', n); }, OVER_TITLES[n]));
    });
    when.appendChild(row('菜单上层样式', overChips, OVER_TIPS[style3]));
    var mergeChips = textEl('span', 's-chips', '');
    mergeChips.appendChild(toggle('bMergeSame', '合并相同通知框', '文字完全相同的框不再新建，改为显示计数'));
    when.appendChild(row('重复项', mergeChips, sv('bMergeSame', 1) !== 0 ?
      '开：同一段文字再出现时合成一个框并显示计数，如「(x3)」，计时重新开始。不同文字（另一件物品、另一个任务）仍是单独的框。赏金框改为累加：某领地已有悬赏框时，新的悬赏会更新那个框。' :
      '关：每条通知各占一个框。'));

    var game = group('游戏通知');
    var gameChips = textEl('span', 's-chips', '');
    gameChips.appendChild(toggle('bCaptureEnabled', "把游戏通知显示为框",
      "游戏左上的白色提示（获得物品、存档、其它模组消息）变成同一个队列里的框", 1));
    var gameHint = captureOn && captureHooked ? "开：游戏提示变成框，与任务框同一队列。" :
      captureOn ? '重启游戏后生效。' :
      captureHooked ? '关：从现在起游戏重新显示自带提示。（钩子仍挂着但不做事，直到重启游戏。）' :
      "关：由游戏显示它自己的白色提示。";
    var gameRow = row('通知', gameChips, gameHint);
    if (captureOn && !captureHooked) gameRow.lastChild.className = 's-hint s-note';
    game.appendChild(gameRow);
  }

  function fillMessages() {
    var captureOn = sv('bCaptureEnabled', 1) !== 0;
    var which = group('哪些消息');
    var chipsRow = textEl('span', 's-chips', '');
    chipsRow.appendChild(toggle('bNotifyArrive', '进入城镇', '走进城镇、城市或地牢里有活可干的任务'));
    chipsRow.appendChild(toggle('bNotifyLeave', '离开城镇', '离开时该地仍开着的任务'));
    chipsRow.appendChild(toggle('bNotifyNearby', '附近（距离）', '野外时，下方距离内有开启的目标'));
    chipsRow.appendChild(toggle('bNotifyUpdates', '任务更新', '任务更新，且新目标就在这个城镇或距离内'));
    chipsRow.appendChild(toggle('bNearbyIncludeMisc', '包含杂项任务', '随机人情任务与其它杂项任务也算'));
    which.appendChild(row('显示', chipsRow));
    which.appendChild(row('附近的判定距离', stepper('iNearbyRadius', 300), '一个地图格约 58 米。'));
    which.appendChild(row('同一城镇消息再次出现间隔', stepper('iNearbyCooldown', 90), '进出同一地点时不再重复。'));

    // 1.3.0: the bounty boxes ([Crime] in the INI).
    var crime = group('犯罪');
    var crimeChips = textEl('span', 's-chips', '');
    crimeChips.appendChild(toggle('bNotifyBountyArrive', '带着悬赏进入', '在你被悬赏的领地内的城镇：「通缉 · 裂谷，赏金：50 金币」'));
    crimeChips.appendChild(toggle('bNotifyBountyChange', '悬赏变化', '犯罪、罚款、入狱或任务改变你的悬赏时（最后一次变化 2 秒后）'));
    crime.appendChild(row('显示', crimeChips, sv('bNotifyBountyChange', 1) !== 0 ?
      (captureOn ? "游戏自带的悬赏提示会被这个框替代。" : '到达通知每个城镇最多每 ' + sv('iNearbyCooldown', 90) + ' 秒，例如城镇消息。') :
      '关：完全不检查你的悬赏。'));
  }

  function keyHint(cls, keys, text) {
    var s = textEl('span', cls, '');
    keys.forEach(function (k) { s.appendChild(textEl('kbd', '', k)); });
    s.appendChild(document.createTextNode(' ' + text));
    return s;
  }

  function renderSettings() {
    var keepScroll = settingsPage ? settingsPage.scrollTop : 0;
    while (settingsEl.firstChild) settingsEl.removeChild(settingsEl.firstChild);
    themeListOpen = false;

    var bar = textEl('div', 's-tabbar', '');
    bar.setAttribute('role', 'tablist');
    SETTINGS_TABS.forEach(function (t, i) {
      var b = button(t.name, 's-tab' + (i === settingsTab ? ' on' : ''), function () { setSettingsTab(i); }, t.title);
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', i === settingsTab ? 'true' : 'false');
      bar.appendChild(b);
    });
    settingsEl.appendChild(bar);

    settingsPage = textEl('div', 's-page', '');
    settingsPage.setAttribute('role', 'tabpanel');
    settingsEl.appendChild(settingsPage);
    SETTINGS_TABS[settingsTab].fill();
    if (settingsPage.querySelector('.s-theme')) paintPicker();

    var actions = textEl('div', 's-actions', '');
    actions.appendChild(button('显示测试通知', 'action', function () { send('toasttest'); },
      '关闭本界面并在游戏里显示三个示例框，预览实际效果'));
    actions.appendChild(button('恢复 INI 设置', 'action', function () { send('settings:reset'); },
      '忘掉这里改过的选项，重新使用 QuestSearchOverlay.ini（游戏通知会回到关，除非 INI 里是开）'));
    actions.appendChild(button('返回任务', 'action', function () { showSettings(false); search.focus(); }));
    var saved = textEl('span', '', '');
    saved.id = 's-saved';
    actions.appendChild(saved);
    settingsEl.appendChild(actions);
    settingsPage.appendChild(textEl('p', 's-where', '保存在 我的文档\\My Games\\Skyrim Special Edition\\SKSE\\QuestSearchOverlay_Settings.ini，对所有配置与角色生效。'));

    // Key reminders along the bottom, like the quest list's (keyboard or pad, whichever is in use).
    var keys = textEl('footer', 's-keys', '');
    keys.appendChild(keyHint('k-key', ['↑', '↓', '←', '→'], 'move'));
    keys.appendChild(keyHint('k-key', ['←', '→'], '在标签上：切换页'));
    keys.appendChild(keyHint('k-key', ['Enter'], '或点击：更改'));
    keys.appendChild(keyHint('k-key', ['Esc'], '返回任务'));
    keys.appendChild(keyHint('k-key', [jkeyLabel.textContent || 'J'], '关闭'));
    keys.appendChild(keyHint('k-pad', ['十字键', 'LS'], '移动'));
    keys.appendChild(keyHint('k-pad', ['LB', 'RB'], '切换页'));
    keys.appendChild(keyHint('k-pad', ['A'], '更改'));
    keys.appendChild(keyHint('k-pad', ['B'], '或'));
    keys.lastChild.appendChild(textEl('kbd', '', 'Back'));
    keys.lastChild.appendChild(document.createTextNode(' 返回任务'));
    settingsEl.appendChild(keys);

    // 1.5.0 R2: a tab whose page scrolls says so (the Boxes tab's last rows were missed below the fold): a bar along
    // the page's bottom edge, "More below", until the page is scrolled to its end.
    var more = textEl('div', 's-more', '\u25BE 下方更多：向下滚动 \u25BE');
    more.hidden = true;
    settingsEl.insertBefore(more, actions);
    settingsPage.addEventListener('scroll', paintMoreBelow);

    settingsPage.scrollTop = keepScroll;
    paintMoreBelow();
    if (padMode || keyNav) paintPadFocus();  // 1.1.0: keep the pad focus ring after a re-render
  }

  window.addEventListener('resize', function () { if (settingsOpen) paintMoreBelow(); });
  function paintMoreBelow() {
    var more = settingsEl.querySelector('.s-more');
    if (!more || !settingsPage) return;
    var below = settingsPage.scrollHeight - settingsPage.clientHeight - settingsPage.scrollTop > 4;
    more.hidden = !below;
    settingsPage.classList.toggle('scrolls', settingsPage.scrollHeight > settingsPage.clientHeight + 4);
  }

  function showSettings(on) {
    if (!on && settingsOpen) {  // 1.2.0: an open preset list goes back to the preset from before; a flick is saved now
      if (themeListOpen) closeThemeList(false);
      flushThemeSave();
    }
    if (on && !settingsOpen) { padRow = 0; padCol = settingsTab; }  // 1.5.0: the ring starts on the selected tab
    settingsOpen = !!on;
    settingsEl.hidden = !settingsOpen;
    panel.classList.toggle('settings-open', settingsOpen);
    titleEl.textContent = settingsOpen ? '设置' : '任务';
    gearButton.textContent = settingsOpen ? '任务' : '设置';
    if (settingsOpen) { search.blur(); renderSettings(); }
  }

  window.qsoSettings = function (json) {
    try { settingsValues = JSON.parse(json || '{}'); } catch (e) { return; }
    themeSaved = sv('iTheme', 0);
    applySavedTheme();  // 1.2.0: Reset to the INI changes the colours at once
    applyDisplay();  // 1.5.0
    if (settingsOpen) renderSettings();
    var saved = document.getElementById('s-saved');
    if (saved) saved.textContent = '已恢复 INI 中的值。';
  };

  // ======== 1.2.0 Look -> Colours: the colour presets (DESIGN-PRESETS.md section 3) ========
  // The presets, derive() and qsoTheme(id) live in boxes.js (both pages load it). Closed control: Left / Right (D-pad,
  // the arrow keys, the wheel, ‹ ›) flick to the previous / next preset live, wrapping; saved 0.4 s after the last flick.
  // A / Enter / a click on the name opens the grouped list: Up / Down (the wheel) move one preset live and stop at the
  // ends; LB / RB, LT / RT, PgUp / PgDn jump a group; Home / End the first / last; a letter the next name with it; A /
  // Enter / a click keeps it (saved at once); B / Esc goes back to the preset from before; a click outside keeps it.
  // Hovering a row only highlights it. Saved as settings:iTheme=<id> with the other Settings-page values.
  var themeListOpen = false;
  var themeHl = 0;          // the highlighted preset in the open list
  var themeBefore = 0;      // the preset when the list was opened
  var themeSaved = 0;       // the value the plugin has
  var themeSaveTimer = 0;
  var THEMES = window.qsoThemes || null;

  function themeCur() { return THEMES ? THEMES.current() : 0; }
  // 1.5.0 accessibility (player request, EliasMrDarkness: big text for a TV from a distance). iTextScale sizes the whole
  // overlay at once: every size in overlay.css is in rem, so the root size is the one knob (as in NPC Builder's Options ->
  // Text size). 100% = the old clamp(15px, 0.94vw, 30px). bFullscreen: the panel fills the screen. The notification
  // boxes keep their own size (boxes.js sizes them from the screen and iBoxScale, not from the root).
  function applyDisplay() {
    var scale = Math.max(100, Math.min(200, sv('iTextScale', 100)));
    var base = typeof window.qsoBasePx === 'function' ? window.qsoBasePx() : 18;
    document.documentElement.style.fontSize = (base * scale / 100).toFixed(2) + 'px';
    panel.classList.toggle('full', sv('bFullscreen', 0) !== 0);
    panel.classList.toggle('big-text', scale >= 150);
  }
  window.addEventListener('resize', applyDisplay);

  function applySavedTheme() {
    themeSaved = sv('iTheme', 0);
    if (typeof window.qsoTheme === 'function') window.qsoTheme(themeSaved);
  }
  function sendTheme(id) {
    if (themeSaveTimer) { clearTimeout(themeSaveTimer); themeSaveTimer = 0; }
    if (id === themeSaved) return;
    themeSaved = id;
    settingsValues.iTheme = id;
    send('settings:iTheme=' + id);
    var saved = document.getElementById('s-saved');
    if (saved) {
      saved.textContent = '已保存。';
      if (savedTimer) clearTimeout(savedTimer);
      savedTimer = setTimeout(function () { saved.textContent = ''; }, 1600);
    }
  }
  function flushThemeSave() { if (themeSaveTimer) sendTheme(themeCur()); }
  // how: 'later' = save after 400 ms of quiet (flicking), 'now', 'none' (a preview inside the open list)
  function setTheme(id, how) {
    if (typeof window.qsoTheme === 'function') window.qsoTheme(id);
    if (how === 'now') sendTheme(id);
    else if (how === 'later') {
      if (themeSaveTimer) clearTimeout(themeSaveTimer);
      themeSaveTimer = setTimeout(function () { themeSaveTimer = 0; sendTheme(themeCur()); }, 400);
    }
    paintPicker();
  }
  function themeStep(dir) {  // closed control: wraps round
    var ids = THEMES.order(), at = ids.indexOf(themeCur()) + dir;
    return ids[(at + ids.length) % ids.length];
  }
  function themeSwatch(p) {
    var sw = textEl('span', 's-th-swatch', '');
    sw.style.background = 'linear-gradient(90deg, ' + p.bg + ' 50%, ' + p.acc + ' 50%)';
    return sw;
  }
  function themeLabel(p) { return p.name + (p.id === 0 ? '（默认）' : ''); }

  function buildLookGroup() {
    var g = textEl('div', 's-group s-look', '');
    g.appendChild(textEl('h2', '', '外观'));
    if (!THEMES) return g;
    var r = textEl('div', 's-row s-look-row', '');
    r.appendChild(textEl('span', 's-label', '配色'));
    var box = textEl('div', 's-theme', '');
    box.id = 's-theme';
    var prev = textEl('button', 's-th-step', '\u2039');
    prev.type = 'button'; prev.title = '上一个预设';
    var name = textEl('button', 's-th-name', '');
    name.type = 'button'; name.title = '打开列表';
    name.appendChild(textEl('span', 's-th-sw', ''));
    name.appendChild(textEl('span', 's-th-label', ''));
    name.appendChild(textEl('span', 's-th-arrow', '\u25BC'));
    var next = textEl('button', 's-th-step', '\u203A');
    next.type = 'button'; next.title = '下一个预设';
    [prev, name, next].forEach(function (b) { b.addEventListener('mousedown', function (e) { e.preventDefault(); }); });
    prev.addEventListener('click', function () { setTheme(themeStep(-1), 'later'); });
    next.addEventListener('click', function () { setTheme(themeStep(1), 'later'); });
    name.addEventListener('click', function () { if (themeListOpen) closeThemeList(true); else openThemeList(); });
    box.appendChild(prev); box.appendChild(name); box.appendChild(next);
    box.addEventListener('wheel', function (e) {
      e.preventDefault(); e.stopPropagation();
      if (themeListOpen) return;
      setTheme(themeStep(e.deltaY > 0 ? 1 : -1), 'later');
    }, { passive: false });
    r.appendChild(box);
    r.appendChild(textEl('span', 's-hint', '滚轮、‹ › 或左右键切换预设；点击或按 Enter（A）打开列表。通知框会跟着变。'));
    var list = textEl('div', 's-theme-list', '');
    list.id = 's-theme-list';
    list.hidden = true;
    list.addEventListener('wheel', function (e) { e.preventDefault(); e.stopPropagation(); themeListMove(e.deltaY > 0 ? 1 : -1); }, { passive: false });
    r.appendChild(list);
    g.appendChild(r);
    // A sample: a selected, tracked quest row with its tags, and a notification box, to judge a preset on this page.
    var sr = textEl('div', 's-row', '');
    sr.appendChild(textEl('span', 's-label', ''));
    var sample = textEl('div', 's-sample', '');
    var q = textEl('div', 'quest sel tracked', '');
    var head = textEl('div', 'head', '');
    head.appendChild(textEl('span', 'name', '金色爪'));
    var tags = textEl('span', 'tags', '');
    tags.appendChild(textEl('span', 'tag tag-new', 'New'));
    tags.appendChild(textEl('span', 'tag tag-tracked', '已追踪'));
    head.appendChild(tags);
    q.appendChild(head);
    var obj = textEl('ul', 'objectives', '');
    var li = textEl('li', '', '和卢坎·瓦勒留斯交谈 ');
    li.appendChild(textEl('span', 'where', '河木镇杂货铺'));
    obj.appendChild(li);
    q.appendChild(obj);
    sample.appendChild(q);
    var bx = textEl('div', 'box kind-near', '');
    bx.style.fontSize = '0.8rem';
    var bh = textEl('div', 'b-head', '');
    bh.appendChild(textEl('span', 'b-kind', '附近 · 150 米'));
    bh.appendChild(textEl('span', 'b-key', 'J'));
    bx.appendChild(bh);
    bx.appendChild(textEl('div', 'b-quest', '荒瀑古坟'));
    bx.appendChild(textEl('div', 'b-line', '取回龙石'));
    sample.appendChild(bx);
    sr.appendChild(sample);
    g.appendChild(sr);
    return g;
  }

  function paintPicker() {
    var box = document.getElementById('s-theme');
    if (!box || !THEMES) return;
    var p = THEMES.BY_ID[themeCur()];
    var sw = box.querySelector('.s-th-sw');
    while (sw.firstChild) sw.removeChild(sw.firstChild);
    sw.appendChild(themeSwatch(p));
    box.querySelector('.s-th-label').textContent = themeLabel(p);
  }

  function renderThemeList() {
    var list = document.getElementById('s-theme-list');
    if (!list) return;
    while (list.firstChild) list.removeChild(list.firstChild);
    THEMES.GROUPS.forEach(function (gname, gi) {
      list.appendChild(textEl('div', 's-tl-group', gname));
      THEMES.PRESETS.filter(function (p) { return p.g === gi; }).forEach(function (p) {
        var it = textEl('div', 's-tl-item' + (p.id === themeHl ? ' hl' : '') + (p.id === themeBefore ? ' cur' : ''), '');
        it.setAttribute('data-id', String(p.id));
        it.appendChild(themeSwatch(p));
        it.appendChild(textEl('span', '', themeLabel(p)));
        it.addEventListener('mousedown', function (e) { e.preventDefault(); });
        it.addEventListener('click', function () { themeHl = p.id; setTheme(p.id, 'none'); closeThemeList(true); });
        list.appendChild(it);
      });
    });
  }
  function keepThemeHlInView() {
    var list = document.getElementById('s-theme-list');
    var it = list && list.querySelector('.hl');
    if (!it) return;
    if (it.offsetTop < list.scrollTop + 4) {  // the first of a group: show its heading too
      var prevEl = it.previousElementSibling;
      list.scrollTop = (prevEl && prevEl.classList.contains('s-tl-group') ? prevEl.offsetTop : it.offsetTop) - 4;
    } else if (it.offsetTop + it.offsetHeight > list.scrollTop + list.clientHeight - 4) {
      list.scrollTop = it.offsetTop + it.offsetHeight - list.clientHeight + 4;
    }
  }
  function openThemeList() {
    var list = document.getElementById('s-theme-list');
    if (!list || !THEMES) return;
    if (themeSaveTimer) flushThemeSave();
    themeListOpen = true;
    themeBefore = themeCur();
    themeHl = themeBefore;
    list.hidden = false;
    document.getElementById('s-theme').classList.add('open');
    renderThemeList();
    var it = list.querySelector('.hl');  // the current one in the middle
    if (it) list.scrollTop = it.offsetTop - list.clientHeight / 2 + it.offsetHeight / 2;
  }
  function closeThemeList(keep) {
    if (!themeListOpen) return;
    themeListOpen = false;
    var list = document.getElementById('s-theme-list');
    if (list) list.hidden = true;
    var box = document.getElementById('s-theme');
    if (box) box.classList.remove('open');
    if (keep) setTheme(themeCur(), 'now'); else setTheme(themeBefore, 'none');
  }
  function themeListTo(id) { themeHl = id; setTheme(id, 'none'); renderThemeList(); keepThemeHlInView(); }
  function themeListMove(dir) {  // up / down / the wheel: one preset, live, stops at the ends
    var ids = THEMES.order(), at = ids.indexOf(themeHl) + dir;
    if (at < 0 || at >= ids.length) return;
    themeListTo(ids[at]);
  }
  function themeListGroup(dir) {  // the first preset of the previous / next group (inside a group, back to its first)
    var g = THEMES.BY_ID[themeHl].g;
    var firstOf = function (gi) { var p = THEMES.PRESETS.filter(function (q) { return q.g === gi; })[0]; return p ? p.id : null; };
    var target;
    if (dir < 0) target = firstOf(g) !== themeHl ? firstOf(g) : (g > 0 ? firstOf(g - 1) : null);
    else target = g < THEMES.GROUPS.length - 1 ? firstOf(g + 1) : null;
    if (target !== null) themeListTo(target);
  }
  function themeListEnd(last) { var ids = THEMES.order(); themeListTo(last ? ids[ids.length - 1] : ids[0]); }
  function themeListLetter(ch) {  // the next preset whose name starts with that letter
    var ids = THEMES.order(), at = ids.indexOf(themeHl);
    for (var i = 1; i <= ids.length; i++) {
      var p = THEMES.BY_ID[ids[(at + i) % ids.length]];
      if (p.name.charAt(0).toLowerCase() === ch) { themeListTo(p.id); return; }
    }
  }
  // One action while the list is open (pad or keys). The list is one column: Left / Right do nothing.
  function themeListAction(action) {
    if (action === 'up') themeListMove(-1);
    else if (action === 'down') themeListMove(1);
    else if (action === 'tabPrev' || action === 'pageUp') themeListGroup(-1);
    else if (action === 'tabNext' || action === 'pageDown') themeListGroup(1);
    else if (action === 'home' || action === 'end') themeListEnd(action === 'end');
    else if (action === 'accept') closeThemeList(true);
    else if (action === 'cancel' || action === 'settings') closeThemeList(false);
  }
  // A click outside the open list keeps what it shows (and saves it).
  document.addEventListener('mousedown', function (e) {
    if (!themeListOpen) return;
    var t = e.target;
    if (t.closest && (t.closest('.s-theme-list') || t.closest('.s-theme'))) return;
    closeThemeList(true);
  }, true);

  gearButton.addEventListener('mousedown', function (event) { event.preventDefault(); });
  gearButton.addEventListener('click', function () {
    showSettings(!settingsOpen);
    if (!settingsOpen) search.focus();
  });

  // ======== 1.1.0 gamepad ========
  // The plugin reads the pad itself (so this works with every Prisma UI version) and calls qsoPad(action) with one of:
  // up, down, left, right, pageUp, pageDown, tabPrev, tabNext, accept, cancel, pin, hide, map, settings, scroll:<px>.
  // The pad's Journal button (close) is handled by the plugin. Pad hints show from the first pad action (or when the
  // pad opened the overlay) until the keyboard or the mouse is used again.
  // LB / RB (rc7): walk the tab column in its on-screen order, top to bottom (Pinned, Nearby, Main, Side, Misc, Completed,
  // Hidden, Notifications, System, General Stats), wrapping at the ends. The ring lands on the tab. A view tab (Pinned,
  // Nearby, Hidden, Notifications) also shows its view; Main / Side / Misc / Completed show the combined list (their
  // on / off state is not changed; A toggles it); System and General Stats are only ringed (A opens the game's menu).
  var padMode = false;
  var padRow = 0;  // Settings page: the focused row and the control in it
  var padCol = 0;
  // 1.1.0 pad focus. Zones: the quest list ('list': the gold row, and a gold frame round the list), the tab column
  // ('tabs'), the two buttons above the list ('top': Sort above the tab column, Untrack all above the list), the search
  // box above them ('search') and the details pane ('detail': Pin, Hide, Show on map as one row, then the notes and
  // the objectives' map buttons). Every arrow goes to what sits that way on screen; a move with nothing there does
  // nothing and the ring stays. A presses the ringed control (the search box: the cursor goes in for typing); B brings
  // the focus back to the list, and B on the list closes. X / Y / R3 / LB / RB / Back work from every zone.
  var padZone = 'list';
  var padAt = 0;
  // 1.1.1: the arrow keys move the same ring through the same zones (keyNav), but the hints stay the keyboard ones.
  // The mouse ends it, like it ends pad mode; typing (back into the search box) ends it too.
  var keyNav = false;
  function ringOn() { return padMode || keyNav; }
  var lastTop = 0;  // the top button the search box was reached from (down goes back to it)

  // a_later (rc9): rebuild the details pane later, through a_later(redo), so a mouse click that ended pad mode still
  // lands on the details button under it (rebuilding at mousedown removed that button before the click).
  function setPadMode(on, a_later) {
    padMode = !!on;
    keyNav = false;  // 1.1.1: switching device starts the ring again from the list
    padZone = 'list';
    panel.classList.toggle('pad', padMode);
    paintPadFocus();
    if (!panel.hidden && !settingsOpen) {  // the details' button hints follow the device
      if (a_later) a_later(function () { if (!padMode && !panel.hidden && !settingsOpen) renderDetail(tokens()); });
      else renderDetail(tokens());
    }
  }

  // The Settings page's controls, one array per row (a row's buttons sit side by side; up/down change rows).
  function padRows() {
    var rows = [];
    var rowOf = [];
    Array.prototype.forEach.call(settingsEl.querySelectorAll('button, .s-theme'), function (b) {
      if (!b.classList.contains('s-theme') && b.closest && b.closest('.s-theme')) return;  // 1.2.0: the picker is one stop
      var owner = b.closest ? (b.closest('.s-row') || b.parentNode) : b.parentNode;
      // 1.5.0: the box-position picture is 3 rows of 2 on screen (top, middle, bottom), so it is 3 ring rows.
      var spot = b.closest && b.closest('.s-screen') ? /\bp([0-5])\b/.exec(b.className) : null;
      if (spot) owner = 'screen-row-' + Math.floor(Number(spot[1]) / 2);
      var at = rowOf.indexOf(owner);
      if (at < 0) { rowOf.push(owner); rows.push([b]); } else rows[at].push(b);
    });
    return rows;
  }

  function shown(el) { return !!el && !el.hidden && el.offsetParent !== null; }

  function zoneItems(zone) {
    var els = [];
    if (zone === 'tabs') els = document.querySelectorAll('#tabs button');
    else if (zone === 'top') els = [sortButton, untrackButton];
    else if (zone === 'search') els = [search];
    else if (zone === 'gear') els = [gearButton];  // 1.5.0 R2 (B9): above the search box
    else if (zone === 'detail') els = detail.querySelectorAll('button');
    return Array.prototype.filter.call(els, shown);
  }

  // Keeps a ringed control inside its scrolling box (manual, like the list selection).
  function keepInView(el, box) {
    if (!box) return;
    var r = el.getBoundingClientRect();
    var b = box.getBoundingClientRect();
    if (r.top < b.top) box.scrollTop -= b.top - r.top + 8;
    else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom + 8;
  }

  function paintPadFocus() {
    Array.prototype.forEach.call(document.querySelectorAll('.pad-focus'), function (el) { el.classList.remove('pad-focus'); });
    scroll.classList.toggle('pad-list', ringOn() && !settingsOpen && padZone === 'list');
    if (!ringOn()) return;
    if (settingsOpen) {
      var rows = padRows();
      if (!rows.length) return;
      padRow = Math.max(0, Math.min(rows.length - 1, padRow));
      padCol = Math.max(0, Math.min(rows[padRow].length - 1, padCol));
      var el = rows[padRow][padCol];
      el.classList.add('pad-focus');
      keepInView(el, settingsPage && settingsPage.contains(el) ? settingsPage : null);
      return;
    }
    if (padZone === 'list') return;  // the gold frame and the gold row are the list's focus
    var items = zoneItems(padZone);
    if (!items.length) { padZone = 'list'; scroll.classList.add('pad-list'); return; }
    padAt = Math.max(0, Math.min(items.length - 1, padAt));
    items[padAt].classList.add('pad-focus');
    keepInView(items[padAt], padZone === 'tabs' ? document.getElementById('tabs') : padZone === 'detail' ? detail : null);
    if (padZone === 'detail' && padAt === 0) detail.scrollTop = 0;  // the first button: show the pane's top too
  }

  // a_at: the control to ring (-1: the lit tab for the column, else the first).
  function enterZone(zone, a_at) {
    var items = zoneItems(zone);
    if (!items.length) return false;
    padZone = zone;
    padAt = a_at === undefined || a_at < 0 ? 0 : a_at;
    if (zone === 'tabs' && (a_at === undefined || a_at < 0)) {  // the lit tab: the single view's, else the first combined tab
      var lit = single ? document.querySelector('#tabs [data-view="' + single + '"]') : document.querySelector('#tabs [data-filter]');
      var i = items.indexOf(lit);
      if (i >= 0) padAt = i;
    }
    paintPadFocus();
    return true;
  }

  // Focus back in the list: the gold frame, and a gold row (the first quest if none is selected yet).
  function enterList() {
    padZone = 'list';
    if (single !== 'history' && selIndex() < 0 && visible.length) select(0);
    paintPadFocus();
  }

  // The details pane: Pin, Hide and Show on map are one row (left / right), even when the pane is narrow enough to wrap
  // Show on map onto its own line. Below them, top to bottom, the notes and letters, then the objectives' map
  // buttons (up / down). Returns the index of the target in items, -1 for none, or -2 for "back to the list".
  function isActionButton(el) {
    return el.getAttribute('data-pin') !== null || el.getAttribute('data-hide') !== null || el.classList.contains('d-mapbutton');
  }

  function detailTarget(items, from, dir) {
    var actions = items.filter(isActionButton);
    var rest = items.filter(function (el) { return !isActionButton(el); });
    var el = items[from];
    var k = actions.indexOf(el);
    if (k >= 0) {
      if (dir === 'left') return k > 0 ? items.indexOf(actions[k - 1]) : -2;
      if (dir === 'right') return k < actions.length - 1 ? items.indexOf(actions[k + 1]) : -1;
      if (dir === 'down') return rest.length ? items.indexOf(rest[0]) : -1;
      return -1;  // up: nothing above the row
    }
    var j = rest.indexOf(el);
    if (dir === 'left') return -2;
    if (dir === 'right') return -1;
    if (dir === 'down') return j < rest.length - 1 ? items.indexOf(rest[j + 1]) : -1;
    if (j > 0) return items.indexOf(rest[j - 1]);
    return actions.length ? items.indexOf(actions[0]) : -1;  // up from the first note: back to Pin
  }

  // One pad action while a zone other than the list has the ring. Returns false to let the list handle it
  // (the shortcuts, LB / RB, Back, the right stick).
  function padZoneAction(action) {
    var items = zoneItems(padZone);
    if (!items.length) { enterList(); return false; }
    padAt = Math.max(0, Math.min(items.length - 1, padAt));
    if (action === 'cancel') { enterList(); return true; }
    var move = action === 'up' || action === 'down' || action === 'left' || action === 'right';
    if (padZone === 'gear') {                                        // 1.5.0 R2 (B9): Settings, top right
      if (action === 'down') { padZone = 'search'; padAt = 0; }
      else if (action === 'accept') { padAction('settings'); return true; }
      else if (!move) return false;
    } else if (padZone === 'search') {                               // full width, above Sort and Untrack all
      if (action === 'down') { padZone = 'top'; padAt = lastTop; }   // back to the button it came from
      else if (action === 'up') { padZone = 'gear'; padAt = 0; }     // 1.5.0 R2 (B9): up to the Settings button
      else if (action === 'accept') { keyNav = false; enterList(); search.focus(); return true; }  // type; nothing opens
      else if (!move) return false;
    } else if (padZone === 'top') {                                  // Sort (over the tabs) | Untrack all (over the list)
      if (action === 'down') { if (padAt === 0) enterZone('tabs', 0); else enterList(); return true; }
      if (action === 'up') { lastTop = padAt; padZone = 'search'; padAt = 0; }
      else if (action === 'left' && padAt > 0) padAt -= 1;
      else if (action === 'right' && padAt < items.length - 1) padAt += 1;
      else if (action === 'accept') return pressRinged();
      else if (!move) return false;
    } else if (padZone === 'tabs') {                                 // the column, top to bottom
      if (action === 'right') { enterList(); return true; }          // the list sits to its right
      if (action === 'up') { if (padAt === 0) { padZone = 'top'; padAt = 0; } else padAt -= 1; }
      else if (action === 'down') { if (padAt < items.length - 1) padAt += 1; }
      else if (action === 'pageUp') padAt = 0;
      else if (action === 'pageDown') padAt = items.length - 1;
      else if (action === 'accept') return pressRinged();
      else if (!move) return false;
    } else if (padZone === 'detail') {
      if (move) {
        var to = detailTarget(items, padAt, action);
        if (to >= 0) padAt = to;
        else if (to === -2) { enterList(); return true; }            // the list sits to its left
      } else if (action === 'pageUp') padAt = 0;
      else if (action === 'pageDown') padAt = items.length - 1;
      else if (action === 'accept') return pressRinged();
      else return false;
    } else return false;
    paintPadFocus();
    return true;
  }

  // A on the ringed control: click it, then keep the ring where it was (the page may have re-rendered).
  function pressRinged() {
    paintPadFocus();
    var el = document.querySelector('.pad-focus');
    var zone = padZone;
    var at = padAt;
    if (el) el.click();
    if (panel.hidden) return true;  // the control closed the overlay (show on map, a game-menu entry)
    if (zone === 'tabs' && single !== 'history' && selIndex() < 0 && visible.length) select(0);
    padZone = zone;
    padAt = at;
    paintPadFocus();
    return true;
  }

  function padSettings(action) {
    if (themeListOpen) { themeListAction(action); return; }  // 1.2.0: the open preset list takes every move
    if (action === 'cancel' || action === 'settings') { showSettings(false); paintPadFocus(); return; }
    // 1.5.0: LB / RB switch the Settings tab from anywhere; the ring goes to the tab row.
    if (action === 'tabPrev' || action === 'tabNext') { setSettingsTab(settingsTab + (action === 'tabPrev' ? -1 : 1)); return; }
    var rows = padRows();
    if (!rows.length) return;
    paintPadFocus();
    var ringedEl = settingsEl.querySelector('.pad-focus');
    var onPicker = !!ringedEl && ringedEl.classList.contains('s-theme');
    var onTabs = !!ringedEl && ringedEl.classList.contains('s-tab');
    if (onTabs && (action === 'left' || action === 'right')) {  // 1.5.0: the tab row: Left / Right show the next tab
      var to = settingsTab + (action === 'left' ? -1 : 1);
      if (to >= 0 && to < SETTINGS_TABS.length) setSettingsTab(to);  // stops at the ends, as it looks
      return;
    }
    if (action === 'up') { padRow -= 1; }
    else if (action === 'down') { padRow += 1; if (onTabs) padCol = 0; }
    else if (action === 'left') { if (onPicker) setTheme(themeStep(-1), 'later'); else padCol -= 1; }
    else if (action === 'right') { if (onPicker) setTheme(themeStep(1), 'later'); else padCol += 1; }
    else if (action === 'pageUp' || action === 'home') { padRow = 0; padCol = settingsTab; }
    else if (action === 'pageDown' || action === 'end') { padRow = rows.length - 1; padCol = 0; }
    else if (action === 'accept') {
      if (onPicker) openThemeList();
      else if (ringedEl) ringedEl.click();  // the page re-renders; the focus stays on the same row and column
    } else if (action.indexOf('scroll:') === 0) { if (settingsPage) settingsPage.scrollTop += Number(action.slice(7)) || 0; }
    if (padRow <= 0 && action === 'up') { padRow = 0; padCol = settingsTab; }  // up into the tab row: the selected tab
    paintPadFocus();
  }

  // Where LB / RB stand now: the ringed tab, else the lit view's tab, else the first combined tab (Main).
  function tabPos(items) {
    if (padZone === 'tabs' && items[padAt]) return padAt;
    var lit = single ? document.querySelector('#tabs [data-view="' + single + '"]') : document.querySelector('#tabs [data-filter]');
    var at = items.indexOf(lit);
    return at < 0 ? 0 : at;
  }

  function padTab(dir) {
    var items = zoneItems('tabs');
    if (!items.length) return;
    var el = items[(tabPos(items) + dir + items.length) % items.length];
    var view = el.getAttribute('data-view');
    var target = el.getAttribute('data-filter') !== null ? '' : view;  // null: a game-menu entry, the view stays
    if (target !== null && target !== single) {
      single = target;
      nearbyWanted = single === 'nearby';
      if (single === 'history') { history = null; send('history'); }
      selKey = '';
      render(true);
      if (single !== 'history' && visible.length) select(0);
    }
    var at = zoneItems('tabs').indexOf(el);  // the column can change while rendering (Nearby shows or hides)
    enterZone('tabs', at < 0 ? 0 : at);
  }

  window.qsoPad = function (raw) {
    if (panel.hidden) return;
    if (!padMode) setPadMode(true);
    padAction(String(raw || ''));
  };

  // One ring action, from the pad (qsoPad) or the arrow keys / Enter (1.1.1).
  function padAction(action) {
    if (document.activeElement === search) search.blur();
    if (settingsOpen) { padSettings(action); return; }
    if (action.indexOf('scroll:') === 0) { detail.scrollTop += Number(action.slice(7)) || 0; return; }
    if (action === 'tabPrev' || action === 'tabNext') { padTab(action === 'tabPrev' ? -1 : 1); return; }
    if (padZone !== 'list' && padZoneAction(action)) return;
    var hist = single === 'history';
    var at = selIndex();
    var quest = at >= 0 ? visible[at] : focusedQuest();
    switch (action) {
      case 'up':  // above the list: Untrack all
        if (hist) { if (scroll.scrollTop <= 0) enterZone('top', 1); else scroll.scrollTop -= 60; }
        else if (at <= 0) enterZone('top', 1);
        else select(at - 1);
        break;
      case 'down': if (hist) scroll.scrollTop += 60; else if (visible.length) select(at + 1); break;
      case 'left': enterZone('tabs'); break;
      case 'right': if (!hist) enterZone('detail'); break;
      case 'pageUp': if (hist) scroll.scrollTop -= scroll.clientHeight; else if (visible.length) select(Math.max(0, at - PAGE)); break;
      case 'pageDown': if (hist) scroll.scrollTop += scroll.clientHeight; else if (visible.length) select(at < 0 ? 0 : at + PAGE); break;
      case 'accept': if (!hist && visible.length) { if (at >= 0) toggleTrack(visible[at]); else select(0); } break;
      case 'pin': if (!hist) togglePin(quest); break;
      case 'hide': if (!hist) toggleHide(quest); break;
      case 'map': if (!hist) showOnMap(quest); break;
      case 'settings': padRow = 0; padCol = settingsTab; showSettings(true); if (settingsPage) settingsPage.scrollTop = 0; paintPadFocus(); break;
      case 'cancel': send('close'); break;
      default: break;
    }
    paintPadFocus();
  }

  // 1.1.0: General Stats / System at the bottom of the tab column: the plugin closes the overlay and opens the game's
  // own journal (its pause menu) on that tab. Shown for the keyboard too.
  Array.prototype.forEach.call(document.querySelectorAll('#tabs [data-game]'), function (b) {
    b.addEventListener('mousedown', function (event) { event.preventDefault(); });
    b.addEventListener('click', function () { send('gamemenu:' + b.getAttribute('data-game')); });
  });

  // The keyboard or the mouse takes over again: key hints.
  document.addEventListener('keydown', function () { if (padMode) setPadMode(false); }, true);
  document.addEventListener('mousedown', function () {
    if (keyNav) { keyNav = false; padZone = 'list'; paintPadFocus(); }  // 1.1.1
    if (padMode) setPadMode(false, function (redo) {  // after this press's click: wait for its mouseup, then one tick
      var up = function () { document.removeEventListener('mouseup', up, true); setTimeout(redo, 0); };
      document.addEventListener('mouseup', up, true);
    });
  }, true);
  document.addEventListener('wheel', function () {
    if (keyNav) { keyNav = false; padZone = 'list'; paintPadFocus(); }  // 1.1.1
    if (padMode) setPadMode(false, function (redo) { setTimeout(redo, 0); });
  }, true);
})();
